'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, forbid, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/**
 * POST /lot-quality-save  (finca, forest, admin)
 *
 * Body: { production_lot_id, lot_partial_id?, source, score, cupped_on?, notes? }
 *
 * Finca y Forest cargan cada uno el suyo; el de Forest es el que
 * cuenta para el KPI. Por eso el guardia de rol vive en el SERVIDOR:
 * esconder el campo en la pantalla no impide que alguien llame al
 * endpoint, y acá el dato decide un indicador de desempeño.
 */
exports.handler = requireAuth(['finca', 'forest', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const lotId = body.production_lot_id;
  if (!lotId) return badReq('production_lot_id requerido', 'LOT_REQUIRED');

  const source = String(body.source || '').toLowerCase();
  if (source !== 'finca' && source !== 'forest') {
    return badReq('source debe ser finca o forest', 'INVALID_SOURCE');
  }

  // Cada quien carga el suyo. Admin puede con los dos.
  const role = session && session.role;
  if (role !== 'admin' && role !== source) {
    return forbid(
      `El perfil ${role} no puede cargar el puntaje de ${source}.`,
      'WRONG_SOURCE_FOR_ROLE');
  }

  const score = Number(body.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    return badReq('score debe estar entre 0 y 100', 'INVALID_SCORE');
  }
  const cuppedOn = body.cupped_on || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cuppedOn)) {
    return badReq('cupped_on debe ser YYYY-MM-DD', 'INVALID_DATE');
  }

  const actor = (session && (session.username || session.role)) || null;
  try {
    const sb = getSupabase();

    // El parcial, si lo mandan, tiene que ser DE ESE bache. Un
    // puntaje colgado del parcial equivocado ensucia dos lotes.
    const partialId = body.lot_partial_id || null;
    if (partialId) {
      const { data: p, error: pe } = await sb
        .from('lot_partials').select('id, production_lot_id')
        .eq('id', partialId).maybeSingle();
      if (pe) throw new Error(pe.message);
      if (!p) return badReq('El parcial no existe', 'PARTIAL_NOT_FOUND');
      if (p.production_lot_id !== lotId) {
        return badReq('Ese parcial es de otro bache', 'PARTIAL_WRONG_LOT');
      }
    }

    const row = {
      production_lot_id: lotId,
      lot_partial_id: partialId,
      source,
      score,
      cupped_on: cuppedOn,
      notes: body.notes || null,
      updated_by: actor,
      updated_at: new Date().toISOString(),
    };
    // Los índices únicos son parciales (uno para el bache entero y
    // otro para los parciales, porque NULL no es igual a NULL), así
    // que onConflict no sirve: se mira primero y se decide.
    let lookup = sb.from('lot_quality_scores')
      .select('id').eq('production_lot_id', lotId).eq('source', source);
    lookup = partialId
      ? lookup.eq('lot_partial_id', partialId)
      : lookup.is('lot_partial_id', null);
    const existing = await lookup.maybeSingle();
    if (existing.error) {
      if (isMissingTable(existing.error)) return ok({ table_missing: true });
      throw new Error(existing.error.message);
    }

    let saved;
    if (existing.data) {
      const { data, error } = await sb.from('lot_quality_scores')
        .update(row).eq('id', existing.data.id).select('*').single();
      if (error) throw new Error(error.message);
      saved = data;
    } else {
      row.created_by = actor;
      const { data, error } = await sb.from('lot_quality_scores')
        .insert(row).select('*').single();
      if (error) {
        if (isMissingTable(error)) return ok({ table_missing: true });
        throw new Error(error.message);
      }
      saved = data;
    }
    return ok({ score: saved });
  } catch (e) {
    return serverErr(e);
  }
});
