'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, conflict, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /inventory-count-decide   (admin)
 * Body: { count_id, decisions: [{ line_id, decision, reason? }] }
 *   decision: 'adjust' | 'keep' | 'recount' | null
 *
 * Admin marca qué hacer con cada diferencia. NO aplica nada: eso lo
 * hace aprobar. Separarlo deja revisar 93 líneas en varias sesiones
 * sin que media revisión toque el inventario.
 *
 * 'adjust' exige motivo: ajustar el inventario sin decir por qué
 * deja a quien lo lea después sin forma de entenderlo.
 */
const VALIDAS = ['adjust', 'keep', 'recount'];

exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const countId = body && body.count_id;
  const decisions = Array.isArray(body && body.decisions) ? body.decisions : [];
  if (!countId) return badReq('count_id requerido', 'COUNT_REQUIRED');
  if (decisions.length === 0) return badReq('Nada que decidir', 'DECISIONS_REQUIRED');

  const actor = (session && (session.username || session.role)) || null;
  try {
    const sb = getSupabase();

    const { data: count, error: ce } = await sb
      .from('inventory_counts').select('id, status').eq('id', countId).maybeSingle();
    if (ce) throw new Error(ce.message);
    if (!count) return notFound('Ese conteo no existe');
    if (count.status === 'open') {
      return conflict('Ese conteo sigue abierto: las diferencias aún no están calculadas.',
        'COUNT_STILL_OPEN');
    }
    if (count.status === 'approved') {
      return conflict('Ese conteo ya fue aprobado: no se puede cambiar una decisión.',
        'COUNT_APPROVED');
    }

    const errores = [];
    const patches = [];
    for (const d of decisions) {
      if (!d || !d.line_id) { errores.push('Falta line_id'); continue; }
      const dec = d.decision || null;
      if (dec !== null && !VALIDAS.includes(dec)) {
        errores.push(`"${dec}" no es una decisión válida`);
        continue;
      }
      const motivo = String((d && d.reason) || '').trim();
      if (dec === 'adjust' && motivo.length < 10) {
        errores.push(`Ajustar exige un motivo de al menos 10 caracteres`);
        continue;
      }
      patches.push({
        id: d.line_id,
        decision: dec,
        decision_reason: dec ? (motivo || null) : null,
        decided_by: dec ? actor : null,
        decided_at: dec ? new Date().toISOString() : null,
      });
    }
    if (errores.length > 0) {
      return badReq(`No se guardó nada. ${[...new Set(errores)].join('; ')}`, 'INVALID_DECISION');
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
