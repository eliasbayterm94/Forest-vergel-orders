'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { isMissingTable } = require('./_lib/costingData');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');

/**
 * GET /lot-costs-report  (admin, forest)
 *   ?from=YYYY-MM-DD &to=YYYY-MM-DD &include_voided=true &stage=despachado
 *
 * Cost per kg of dried coffee by lot, with the lot's process and
 * origin attached, plus the real factor against each snapshot.
 *
 * Origin is derived from the snapshot's own kg split (own vs.
 * purchased) rather than re-reading the sources, so what the report
 * shows is exactly what was frozen.
 *
 * Each row also carries where the lot is NOW — still in the plant,
 * finished and waiting, or already shipped — plus the shipment it left
 * on and the order it went to. A costed lot does not disappear when it
 * ships; without this there was no way to tell a lot sitting in the
 * warehouse from one already delivered.
 *
 * `stage` filters on that: en_proceso | terminado | despachado.
 */
exports.handler = requireAuth(['admin', 'forest'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  const sb = getSupabase();

  let query = sb.from('lot_cost_snapshots').select('*').order('snapshot_date', { ascending: false });
  if (q.include_voided !== 'true') query = query.is('voided_at', null);
  if (q.from) query = query.gte('snapshot_date', q.from);
  if (q.to)   query = query.lte('snapshot_date', q.to);

  const { data: snaps, error } = await query;
  if (error) {
    if (isMissingTable(error)) return ok({ lots: [], table_missing: true });
    return serverErr('Failed to load snapshots', error.message);
  }
  const rows = snaps || [];
  if (rows.length === 0) return ok({ lots: [], table_missing: false });

  const { data: lots, error: lotErr } = await sb
    .from('production_lots')
    .select('id, bache_code, lot_code, blend_code, process_type, processing_stage, lot_kind, is_blend, ready_date, factor_rendimiento, status')
    .is('excluded_at', null)
    .in('id', [...new Set(rows.map((r) => r.production_lot_id))]);
  if (lotErr) return serverErr('Failed to load lots', lotErr.message);
  const lotById = new Map((lots || []).map((l) => [l.id, l]));
  const lotIds = [...lotById.keys()];

  // El despacho por el que salió. shipment_lots es único por bache, así
  // que es a lo sumo uno. Un despacho en borrador aparta inventario pero
  // todavía no despacha, así que se distingue.
  const shipOf = new Map();
  if (lotIds.length > 0) {
    const { data: sl } = await sb
      .from('shipment_lots').select('shipment_id, production_lot_id').in('production_lot_id', lotIds);
    const shipIds = [...new Set((sl || []).map((x) => x.shipment_id))];
    if (shipIds.length > 0) {
      const { data: ships } = await sb
        .from('shipments').select('id, shipment_code, shipment_date, status').in('id', shipIds);
      const byId = new Map((ships || []).map((x) => [x.id, x]));
      for (const row of sl || []) {
        const sh = byId.get(row.shipment_id);
        if (sh) {
          shipOf.set(row.production_lot_id, {
            shipment_code: sh.shipment_code,
            shipment_date: sh.shipment_date,
            shipment_status: sh.status || 'confirmed',
          });
        }
      }
    }
  }

  // A qué pedido(s) quedó asignado, para saber a quién se le fue.
  const ordersOf = new Map();
  if (lotIds.length > 0) {
    const { data: asg } = await sb
      .from('lot_order_assignments')
      .select('production_lot_id, demand_order_id, kg_green_allocated')
      .in('production_lot_id', lotIds);
    const orderIds = [...new Set((asg || []).map((a) => a.demand_order_id).filter(Boolean))];
    if (orderIds.length > 0) {
      const { data: ords } = await sb
        .from('demand_orders').select('id, order_code, client_name').in('id', orderIds);
      const byId = new Map((ords || []).map((o) => [o.id, o]));
      for (const a of asg || []) {
        const o = byId.get(a.demand_order_id);
        if (!o) continue;
        if (!ordersOf.has(a.production_lot_id)) ordersOf.set(a.production_lot_id, []);
        ordersOf.get(a.production_lot_id).push({
          order_code: o.order_code, client_name: o.client_name || null,
          kg_green_allocated: Number(a.kg_green_allocated || 0),
        });
      }
    }
  }

  const out = rows.map((s) => {
    const l = lotById.get(s.production_lot_id) || {};
    const own = Number(s.kg_input_net_own || 0);
    const bought = Number(s.kg_input_net_purchased || 0);
    const origin = s.source_kind === 'inherited_blend' ? 'mezcla'
      : own > 0 && bought > 0 ? 'mixto'
      : own > 0 ? 'propio'
      : bought > 0 ? 'comprado'
      : 'subproducto';
    const ship = shipOf.get(s.production_lot_id) || null;
    // Dónde está el bache AHORA. Un despacho en borrador no es un
    // despacho: aparta inventario pero el café sigue en la finca.
    const shipped = !!(ship && ship.shipment_status === 'confirmed');
    const stage = shipped ? 'despachado'
      : l.status === 'Delivered' ? 'despachado'
      : l.status === 'Ready' ? 'terminado'
      : 'en_proceso';
    return {
      snapshot_id: s.id,
      lot_id: s.production_lot_id,
      status: l.status || null,
      stage,
      shipment_code: ship ? ship.shipment_code : null,
      shipment_date: ship ? ship.shipment_date : null,
      shipment_status: ship ? ship.shipment_status : null,
      orders: ordersOf.get(s.production_lot_id) || [],
      code: l.bache_code || l.blend_code || l.lot_code || null,
      process_type: l.process_type || null,
      entry_stage: l.processing_stage || null,
      lot_kind: l.lot_kind || 'main',
      origin,
      source_kind: s.source_kind,
      snapshot_date: s.snapshot_date,
      kg_input_net_total: Number(s.kg_input_net_total || 0),
      kg_dried_output: Number(s.kg_dried_output || 0),
      real_factor: s.real_factor_dried_per_input == null ? null : Number(s.real_factor_dried_per_input),
      // The Colombian factor, carried along so the two are never confused.
      factor_rendimiento: l.factor_rendimiento == null ? null : Number(l.factor_rendimiento),
      purchase_cost_cop: Number(s.purchase_cost_cop || 0),
      t2_cost_cop: Number(s.t2_cost_cop || 0),
      t1_cost_cop: Number(s.t1_cost_cop || 0),
      total_cost_cop: Number(s.total_cost_cop || 0),
      cost_per_kg_dried: s.cost_per_kg_dried == null ? null : Number(s.cost_per_kg_dried),
      voided_at: s.voided_at || null,
    };
  });

  const STAGES = new Set(['en_proceso', 'terminado', 'despachado']);
  const filtered = STAGES.has(q.stage) ? out.filter((x) => x.stage === q.stage) : out;

  return ok({
    lots: filtered,
    table_missing: false,
    // Para que la pantalla pueda pintar el filtro sin recontar.
    counts: {
      en_proceso: out.filter((x) => x.stage === 'en_proceso').length,
      terminado:  out.filter((x) => x.stage === 'terminado').length,
      despachado: out.filter((x) => x.stage === 'despachado').length,
    },
  });
});
