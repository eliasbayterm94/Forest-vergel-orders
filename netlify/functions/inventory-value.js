'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const {
  listReceptions, listAllDraws, listPoolKeys, getPoolState,
  getParamsInForce, isMissingTable,
} = require('./_lib/costingData');
const { computeYard } = require('./_lib/yard');
const { computeLotCost } = require('./_lib/lotCosting');
const { computeInventoryValue } = require('./_lib/inventoryValue');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');

/**
 * GET /inventory-value  (admin)
 *
 * Cuánta plata hay metida en café y dónde está parada: sin procesar →
 * en proceso → terminado → despachado.
 *
 * Solo admin a propósito: es la foto financiera del inventario, no un
 * dato de operación.
 *
 * Lo que está EN PROCESO se valora con la MISMA función que costea un
 * bache al salir en seco (computeLotCost), pasándole 0 kg secos. Así el
 * precio de compra sale congelado — se fija al consumir la materia — y
 * T1 y T2 salen de la tarifa vigente hoy, que es una estimación porque
 * esas tarifas se resuelven recién en la salida en seco. Las dos cifras
 * viajan separadas; usar una segunda fórmula para estimar sería la
 * forma de que las dos pantallas no cuadren.
 *
 * Sin doble conteo: un bache cuenta en "en proceso" solo mientras NO
 * tenga costo cerrado. Lo que ya consumió salió del patio, porque el
 * disponible del patio descuenta los consumos.
 */
const IN_PROCESS = new Set(['InFermentation', 'Drying', 'Resting']);

exports.handler = requireAuth(['admin'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const sb = getSupabase();

  try {
    // ── El patio ─────────────────────────────────────────────────────
    const { receptions, table_missing } = await listReceptions(sb, {});
    if (table_missing) {
      return ok({ table_missing: true, ...computeInventoryValue({}) });
    }
    const { draws } = await listAllDraws(sb);

    const pools = [];
    for (const key of await listPoolKeys(sb)) {
      const st = await getPoolState(sb, key);
      delete st.timeline;
      pools.push(st);
    }
    const yard = computeYard({ receptions, draws, pools, now: Date.now() });

    // ── Los baches ───────────────────────────────────────────────────
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, blend_code, status, lot_kind, is_blend, kg_input_initial, kg_dried_output')
      .neq('status', 'Cancelled');
    if (lotErr) return serverErr('Failed to load lots', lotErr.message);
    const allLots = lots || [];
    const codeOf = (l) => l.bache_code || l.blend_code || l.lot_code || l.id;

    // Los que ya tienen el costo CERRADO. Un snapshot anulado no cuenta:
    // ese bache vuelve a estar sin costear.
    const { data: snaps } = await sb
      .from('lot_cost_snapshots')
      .select('production_lot_id, total_cost_cop, kg_dried_output')
      .is('voided_at', null);
    const snapOf = new Map((snaps || []).map((s) => [s.production_lot_id, s]));

    // Qué baches ya salieron de verdad. Un despacho en BORRADOR aparta
    // inventario pero el café sigue en la finca, así que no cuenta.
    const shipped = new Set();
    const shipCodeOf = new Map();
    const { data: sl } = await sb.from('shipment_lots').select('shipment_id, production_lot_id');
    const shipIds = [...new Set((sl || []).map((x) => x.shipment_id))];
    if (shipIds.length > 0) {
      const { data: ships } = await sb
        .from('shipments').select('id, shipment_code, status').in('id', shipIds);
      const byId = new Map((ships || []).map((x) => [x.id, x]));
      for (const row of sl || []) {
        const sh = byId.get(row.shipment_id);
        if (sh && (sh.status || 'confirmed') === 'confirmed') {
          shipped.add(row.production_lot_id);
          shipCodeOf.set(row.production_lot_id, sh.shipment_code);
        }
      }
    }

    // ── La materia de cada bache, para valorar lo que está en proceso ─
    const sourcesOf = new Map();
    for (const d of draws) {
      if (!d.production_lot_id) continue;
      if (!sourcesOf.has(d.production_lot_id)) sourcesOf.set(d.production_lot_id, []);
      sourcesOf.get(d.production_lot_id).push(d);
    }

    let params = null;
    try { params = await getParamsInForce(sb, new Date().toISOString().slice(0, 10)); }
    catch { params = null; }

    const inProcess = [];
    const closed = [];
    const unclosed = [];

    for (const l of allLots) {
      const snap = snapOf.get(l.id);
      const code = codeOf(l);

      if (snap) {
        closed.push({
          code,
          kg: Number(snap.kg_dried_output || l.kg_dried_output || 0),
          total_cop: Number(snap.total_cost_cop || 0),
          shipped: shipped.has(l.id) || l.status === 'Delivered',
          shipment_code: shipCodeOf.get(l.id) || null,
        });
        continue;
      }

      if (IN_PROCESS.has(l.status)) {
        const srcs = sourcesOf.get(l.id) || [];
        // Sin materia registrada no hay con qué valorarlo, y sin tarifa
        // tampoco se puede estimar T1/T2. Se nombra en vez de contarlo
        // en cero.
        if (srcs.length === 0 || !params) {
          inProcess.push({ code, status: l.status, kg: Number(l.kg_input_initial || 0), uncostable: true });
          continue;
        }
        try {
          const c = computeLotCost({ sources: srcs, kgDriedOutput: 0, params });
          inProcess.push({
            code, status: l.status,
            kg: Number(c.kg_input_net_total || 0),
            // El precio de compra se congeló al consumir la materia.
            frozen_cop: Number(c.purchase_cost_cop || 0),
            // T1 y T2 se resuelven al salir en seco: esto es estimación.
            estimated_cop: Number(c.t1_cost_cop || 0) + Number(c.t2_cost_cop || 0),
          });
        } catch (e) {
          inProcess.push({ code, status: l.status, kg: Number(l.kg_input_initial || 0), uncostable: true });
        }
        continue;
      }

      // Terminado o despachado pero sin costo cerrado: suele faltar la
      // tarifa o la materia. No suma, pero se nombra.
      if (l.status === 'Ready' || l.status === 'Delivered') {
        unclosed.push({ code, kg: Number(l.kg_dried_output || 0) });
      }
    }

    const value = computeInventoryValue({
      yardIdentified: yard.identified,
      yardOwn: yard.own,
      yardPools: yard.pools,
      inProcess, closed, unclosed,
    });

    return ok({
      table_missing: false,
      tariff: params
        ? { effective_from: params.effective_from,
            t1_per_kg_net: Number(params.t1_per_kg_net),
            t2_per_kg_own_net: Number(params.t2_per_kg_own_net) }
        : null,
      ...value,
    });
  } catch (e) {
    return serverErr('Failed to compute inventory value', e.message);
  }
});
