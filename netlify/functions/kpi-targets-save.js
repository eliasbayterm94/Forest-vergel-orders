'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/**
 * POST /kpi-targets-save  (admin)
 *
 * Metas mensuales de planta. Body:
 *   { year, targets: [{ month, kg_cherry_equivalent, rotation_days,
 *                       kg_manual_override, manual_reason }] }
 *
 * Un mes sin valores se SALTA, no se borra: dejar un campo vacío por
 * descuido no puede ser la forma de perder una meta ya cargada. Para
 * quitarla se manda null explícito.
 *
 * `kg_manual_override` reemplaza la producción calculada desde los
 * baches cuando el sistema no la tiene completa. Exige un motivo de
 * al menos 10 caracteres — la base también lo exige, pero acá el
 * mensaje dice cuál mes y por qué, en vez de un error de constraint.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    return badReq('year inválido', 'INVALID_YEAR');
  }
  const rows = Array.isArray(body.targets) ? body.targets : [];
  if (rows.length === 0) return badReq('targets requerido', 'TARGETS_REQUIRED');

  const actor = (session && (session.username || session.role)) || null;
  const upserts = [];
  for (const r of rows) {
    const month = Number(r.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return badReq(`mes inválido: ${r.month}`, 'INVALID_MONTH');
    }
    let kg, dias, real;
    try {
      kg = parseOrSkip(r.kg_cherry_equivalent, 'meta en kg', month);
      dias = parseOrSkip(r.rotation_days, 'días de rotación', month);
      real = parseOrSkip(r.kg_manual_override, 'producción real', month);
    } catch (e) {
      return badReq(e.message, 'NOT_A_NUMBER');
    }
    const motivo = r.manual_reason === undefined ? undefined
      : (r.manual_reason === null || String(r.manual_reason).trim() === ''
          ? null : String(r.manual_reason).trim());

    if (kg === undefined && dias === undefined && real === undefined && motivo === undefined) {
      continue;   // nada que cambiar
    }
    if (kg !== undefined && kg !== null && kg < 0) {
      return badReq(`kg negativos en el mes ${month}`, 'NEGATIVE_KG');
    }
    if (dias !== undefined && dias !== null && dias <= 0) {
      return badReq(`días inválidos en el mes ${month}`, 'INVALID_DAYS');
    }
    if (real !== undefined && real !== null && real < 0) {
      return badReq(`producción real negativa en el mes ${month}`, 'NEGATIVE_KG');
    }
    // Una cifra que reemplaza lo que el sistema calculó tiene que
    // decir de dónde salió: va a sustentar una conversación de
    // desempeño, y sin motivo nadie sabe quién la puso ni por qué.
    if (real !== undefined && real !== null) {
      const m = motivo === undefined ? null : motivo;
      if (!m || m.length < 10) {
        return badReq(
          `La producción cargada a mano del mes ${month} necesita un motivo de al menos 10 caracteres.`,
          'REASON_REQUIRED');
      }
    }

    const row = { year, month, updated_by: actor, updated_at: new Date().toISOString() };
    if (kg !== undefined) row.kg_cherry_equivalent = kg;
    if (dias !== undefined) row.rotation_days = dias;
    if (real !== undefined) {
      row.kg_manual_override = real;
      // Quitar la cifra quita su motivo: un motivo huérfano dice que
      // hay una cifra a mano donde ya no la hay.
      row.manual_reason = real === null ? null : (motivo === undefined ? null : motivo);
    } else if (motivo !== undefined) {
      row.manual_reason = motivo;
    }
    upserts.push(row);
  }
  if (upserts.length === 0) return badReq('Nada que guardar', 'NOTHING_TO_DO');

  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from('monthly_kpi_targets')
      .upsert(upserts, { onConflict: 'year,month' })
      .select('year, month, kg_cherry_equivalent, rotation_days, '
        + 'kg_manual_override, manual_reason');
    if (error) {
      if (isMissingTable(error)) return ok({ table_missing: true, saved: [] });
      throw new Error(error.message);
    }
    return ok({ saved: data || [], year });
  } catch (e) {
    return serverErr(e);
  }
});

/**
 * undefined = no lo mandaron (se salta). null = borrar.
 *
 * Un valor que no es numero LANZA, no se salta: antes un dedazo como
 * "300.00O" se ignoraba en silencio y el usuario creia haber
 * guardado una meta que nunca entro.
 */
function parseOrSkip(v, campo, mes) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) {
    throw new Error(`"${v}" no es un número válido en ${campo} del mes ${mes}.`);
  }
  return n;
}
