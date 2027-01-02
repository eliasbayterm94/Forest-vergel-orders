'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, notFound, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/**
 * POST /lot-cost-snapshot-void  (admin)
 *
 * Body: { production_lot_id, reason }
 *
 * Un snapshot de costo es INMUTABLE: no se corrige, se anula y se
 * vuelve a costear. Eso es a proposito — el costo de un bache
 * sustenta el cierre mensual y el valor del inventario, y dejarlo
 * editable significaria que una cifra ya reportada puede cambiar sin
 * que quede rastro.
 *
 * Anular NO borra: marca voided_at y deja el motivo, asi que el
 * historial sigue ahi.
 *
 * Hasta ahora esto solo se podia hacer por SQL. Un admin que
 * necesita recostear un bache no deberia necesitar acceso a la base.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const lotId = body && body.production_lot_id;
  if (!lotId) return badReq('production_lot_id requerido', 'LOT_REQUIRED');

  // El motivo no es opcional: anular un costo ya reportado sin decir
  // por que deja a quien lo lea despues sin forma de entenderlo.
  const motivo = String((body && body.reason) || '').trim();
  if (motivo.length < 10) {
    return badReq('El motivo debe tener al menos 10 caracteres', 'REASON_REQUIRED');
  }

  const actor = (session && (session.username || session.role)) || null;
  try {
    const sb = getSupabase();

    const { data: snap, error } = await sb
      .from('lot_cost_snapshots')
      .select('id, production_lot_id, total_cost_cop, voided_at')
      .eq('production_lot_id', lotId)
      .is('voided_at', null)
      .maybeSingle();
    if (error) {
      if (isMissingTable(error)) return ok({ table_missing: true });
      throw new Error(error.message);
    }
    if (!snap) {
      return conflict('Ese bache no tiene un costo vigente que anular', 'NO_LIVE_SNAPSHOT');
    }

    const { data: saved, error: ue } = await sb
      .from('lot_cost_snapshots')
      .update({
        voided_at: new Date().toISOString(),
        voided_reason: motivo,
        voided_by: actor,
      })
      .eq('id', snap.id)
      .select('id, production_lot_id, total_cost_cop, voided_at, voided_reason')
      .single();
    if (ue) throw new Error(ue.message);

    return ok({ snapshot: saved });
  } catch (e) {
    return serverErr(e);
  }
});
