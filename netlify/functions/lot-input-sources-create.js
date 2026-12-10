'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { resolveInputSource } = require('./_lib/inputSource');
const { created, badReq, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /lot-input-sources-create  (finca, admin)
 * Body: { production_lot_id, cost_basis, kg, entry_stage,
 *         reception_id?, pool_key?, notes? }
 *
 * Records where a lot's material came from, and FREEZES the purchase
 * price at this moment — the price is a fact, unlike T1/T2, which are
 * tariffs resolved later at dry exit.
 *
 * Deliberately a separate endpoint rather than a change to
 * production-lots-create: today's lot creation keeps working exactly as
 * it does, with zero risk to the operation. A lot whose source was not
 * recorded simply cannot be costed, and shows up in the
 * "lots without an input source" report instead of failing silently.
 *
 * cost_basis decides what is needed:
 *   purchase_identified — reception_id; price from that reception
 *   purchase_pool       — pool_key; price = the pool's weighted average now
 *   own                 — nothing; T2 applies at dry exit
 *   byproduct           — nothing; zero cost by policy
 *
 * A pool without enough balance does NOT block the draw: ops decided
 * it goes through with an alert, because blocking a batch over an
 * un-keyed invoice is how people stop using the system. The response
 * carries `warning` for the UI to show.
 */
const BASES = new Set(['purchase_identified', 'purchase_pool', 'own', 'byproduct']);
const STAGES = new Set(['cereza', 'despulpado', 'seco']);

exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const lotId = body && body.production_lot_id;
  if (!lotId) return badReq('production_lot_id requerido', 'LOT_ID_REQUIRED');

  const cost_basis = body && body.cost_basis;
  if (!BASES.has(cost_basis)) {
    return badReq(`cost_basis debe ser uno de: ${[...BASES].join(', ')}`, 'INVALID_BASIS');
  }

  const kg = Number(body && body.kg);
  if (!Number.isFinite(kg) || kg <= 0) return badReq('kg debe ser > 0', 'INVALID_KG');

  const entry_stage = body && body.entry_stage;
  if (!STAGES.has(entry_stage)) return badReq('entry_stage inválido', 'INVALID_STAGE');

  const sb = getSupabase();

  const { data: lot, error: lotErr } = await sb
    .from('production_lots').select('id, bache_code, lot_code, status').eq('id', lotId).maybeSingle();
  if (lotErr) return serverErr('Lookup failed', lotErr.message);
  if (!lot) return notFound('Bache no encontrado');

  // El precio congelado y las alertas los resuelve un lib compartido,
  // porque el envío múltiple desde "Cereza por procesar" usa el mismo
  // cálculo y tenerlo en dos lugares es como terminan costeando
  // distinto.
  const resolved = await resolveInputSource(sb, {
    cost_basis, reception_id: body.reception_id, pool_key: body.pool_key, kg,
  });
  if (!resolved.ok) {
    return resolved.status === 500
      ? serverErr('No se pudo resolver la fuente de materia', resolved.message)
      : badReq(resolved.message, resolved.code);
  }
  const { reception_id, pool_key, purchase_cost_per_kg } = resolved.fields;
  const warning = resolved.warning;

  const { data, error } = await sb
    .from('lot_input_sources')
    .insert({
      production_lot_id: lotId,
      reception_id, pool_key, kg, entry_stage, cost_basis,
      purchase_cost_per_kg,
      notes: body.notes ? String(body.notes).trim().slice(0, 500) || null : null,
      created_by: (session && (session.username || session.role)) || null,
    })
    .select('*').single();
  if (error) return serverErr('No se pudo registrar la fuente de materia', error.message);

  return created({ input_source: data, warning });
});
