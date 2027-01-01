'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, forbid, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { validarFila, parcialesDe, guardarFila, hoyISO } = require('./_lib/qualityScores');

/**
 * POST /lot-quality-save  (finca, forest, admin)
 *
 * Body: { production_lot_id, lot_partial_id?, source, score, cupped_on?, notes? }
 *
 * Finca y Forest cargan cada uno el suyo; el de Forest es el que
 * cuenta para el KPI. Por eso el guardia de rol vive en el SERVIDOR:
 * esconder el campo en la pantalla no impide que alguien llame al
 * endpoint, y acá el dato decide un indicador de desempeño.
 *
 * La regla la pone _lib/qualityScores, compartida con el guardado
 * masivo: con la validación escrita dos veces, la primera corrección
 * deja una de las dos aceptando lo que la otra rechaza.
 */
exports.handler = requireAuth(['finca', 'forest', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const role = session && session.role;
  const v = validarFila(body, { role, hoy: hoyISO() });
  if (!v.ok) {
    return v.code === 'WRONG_SOURCE_FOR_ROLE'
      ? forbid(v.error, v.code)
      : badReq(v.error, v.code);
  }

  const actor = (session && (session.username || session.role)) || null;
  try {
    const sb = getSupabase();

    if (v.row.lot_partial_id) {
      const mapa = await parcialesDe(sb, [v.row.lot_partial_id]);
      if (!mapa.has(v.row.lot_partial_id)) return badReq('El parcial no existe', 'PARTIAL_NOT_FOUND');
      if (mapa.get(v.row.lot_partial_id) !== v.row.production_lot_id) {
        return badReq('Ese parcial es de otro bache', 'PARTIAL_WRONG_LOT');
      }
    }

    const r = await guardarFila(sb, v.row, actor);
    if (r.table_missing) return ok({ table_missing: true });
    return ok({ score: r.score });
  } catch (e) {
    return serverErr(e);
  }
});
