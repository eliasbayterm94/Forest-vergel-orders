'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { computeMonthAbsorbed } = require('./_lib/monthlyClosure');
const { ok, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /monthly-mandates-save  (admin)
 * Body: { months: [{ year, month, actual_mandate_cop }] }
 *
 * Carga el mandato real de varios meses de una. Existe para no tener
 * que dar doce vueltas por el cierre mensual cuando se sube un año de
 * historia.
 *
 * Por cada mes se RECALCULA el lado absorbido desde los snapshots, con
 * la misma función que usa el cierre de un mes: el mandato lo digita el
 * operario, pero lo absorbido no se toma nunca de la pantalla.
 *
 * Un mes con el monto en blanco se SALTA, no se borra: dejar un campo
 * vacío por descuido no puede ser la forma de perder un mandato ya
 * cargado. Para borrarlo se manda explícitamente null.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const months = (body && Array.isArray(body.months)) ? body.months : null;
  if (!months || months.length === 0) return badReq('months requerido', 'NO_MONTHS');
  if (months.length > 60) return badReq('Demasiados meses en una carga (máx 60)', 'TOO_MANY_MONTHS');

  // Validar TODO antes de escribir nada: una carga a medias dejaría
  // unos meses cuadrados y otros no, que es peor que ninguno.
  const parsed = [];
  for (const m of months) {
    const year = Number(m && m.year);
    const month = Number(m && m.month);
    if (!Number.isInteger(year) || year < 2020 || year > 2100) {
      return badReq(`year inválido: ${m && m.year}`, 'INVALID_YEAR');
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return badReq(`month inválido: ${m && m.month}`, 'INVALID_MONTH');
    }
    const raw = m.actual_mandate_cop;
    // Cadena vacía o undefined = no lo tocaron. null = bórralo.
    if (raw === '' || raw === undefined) continue;
    let value = null;
    if (raw !== null) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        return badReq(`El mandato de ${year}-${month} debe ser un número >= 0`, 'INVALID_MANDATE');
      }
      value = Math.round(n * 100) / 100;
    }
    parsed.push({ year, month, value });
  }
  if (parsed.length === 0) {
    return badReq('No hay ningún mandato para guardar.', 'NOTHING_TO_SAVE');
  }

  const dup = parsed.map((p) => `${p.year}-${p.month}`)
    .find((k, i, arr) => arr.indexOf(k) !== i);
  if (dup) return badReq(`El mes ${dup} viene repetido`, 'DUPLICATE_MONTH');

  const sb = getSupabase();
  const actor = (session && (session.username || session.role)) || null;
  const saved = [];

  for (const p of parsed) {
    const abs = await computeMonthAbsorbed(sb, p.year, p.month);
    if (!abs.ok) return serverErr(`No se pudo recalcular ${p.year}-${p.month}`, abs.message);

    const payload = {
      year: p.year, month: p.month,
      ...abs.totals,
      actual_mandate_cop: p.value,
      closed_at: new Date().toISOString(),
      closed_by: actor,
    };

    const { data: existing, error: lookErr } = await sb
      .from('monthly_cost_closures').select('id').eq('year', p.year).eq('month', p.month).maybeSingle();
    if (lookErr) return serverErr('Lookup failed', lookErr.message);

    const q = existing
      ? sb.from('monthly_cost_closures').update(payload).eq('id', existing.id)
      : sb.from('monthly_cost_closures').insert(payload);
    const { data, error } = await q.select('*').single();
    if (error) {
      return serverErr(
        `Se guardaron ${saved.length} mes(es) y falló ${p.year}-${p.month}. Revisa antes de reintentar.`,
        error.message,
      );
    }
    saved.push(data);
  }

  return ok({
    saved: saved.length,
    closures: saved,
    // Para que la pantalla muestre de una el desfase de lo que acaba de
    // cargar, sin tener que recargar.
    total_mandate_cop: Math.round(saved.reduce((t, c) => t + Number(c.actual_mandate_cop || 0), 0) * 100) / 100,
    total_absorbed_cop: Math.round(saved.reduce((t, c) => t + Number(c.absorbed_total_cop || 0), 0) * 100) / 100,
  });
});
