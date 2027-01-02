'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, conflict, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /inventory-count-lines-save   (finca, admin)
 * Body: { count_id, lines: [{ line_id, kg_counted }] }
 *
 * Guarda lo pesado. Se puede llamar muchas veces: el conteo de una
 * bodega toma horas o días, y perder lo capturado porque alguien
 * cerró la pestaña sería inaceptable.
 *
 * kg_counted null BORRA lo capturado y vuelve la línea a "sin
 * contar", que no es lo mismo que cero.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const countId = body && body.count_id;
  const lines = Array.isArray(body && body.lines) ? body.lines : [];
  if (!countId) return badReq('count_id requerido', 'COUNT_REQUIRED');
  if (lines.length === 0) return badReq('Nada que guardar', 'LINES_REQUIRED');

  const actor = (session && (session.username || session.role)) || null;
  try {
    const sb = getSupabase();

    const { data: count, error: ce } = await sb
      .from('inventory_counts').select('id, status').eq('id', countId).maybeSingle();
    if (ce) throw new Error(ce.message);
    if (!count) return notFound('Ese conteo no existe');
    // Un conteo cerrado ya tiene sus diferencias calculadas: dejar
    // editar lo pesado despues las volveria mentira.
    if (count.status !== 'open') {
      return conflict('Ese conteo ya está cerrado: no se puede editar lo pesado.',
        'COUNT_NOT_OPEN');
    }

    const errores = [];
    const patches = [];
    for (const l of lines) {
      if (!l || !l.line_id) { errores.push('Falta line_id'); continue; }
      const crudo = l.kg_counted;
      if (crudo === null || crudo === undefined || crudo === '') {
        patches.push({ id: l.line_id, kg_counted: null, counted_by: null, counted_at: null });
        continue;
      }
      const kg = Number(crudo);
      if (!Number.isFinite(kg) || kg < 0) {
        errores.push(`"${crudo}" no es un peso válido`);
        continue;
      }
      patches.push({
        id: l.line_id,
        kg_counted: Math.round(kg * 100) / 100,
        counted_by: actor,
        counted_at: new Date().toISOString(),
      });
    }
    // Todo o nada: guardar la mitad de una tanda deja a quien cuenta
    // sin saber qué quedó.
    if (errores.length > 0) {
      return badReq(`No se guardó nada. ${errores.join('; ')}`, 'INVALID_WEIGHT');
    }

    let guardadas = 0;
    for (const p of patches) {
      const { id, ...campos } = p;
      const { error } = await sb.from('inventory_count_lines')
        .update(campos).eq('id', id).eq('count_id', countId);
      if (error) throw new Error(error.message);
      guardadas += 1;
    }
    return ok({ guardadas });
  } catch (e) {
    return serverErr(e);
  }
});
