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
const {
  driedLedger, sumShippedFromPartials, sumHeldFromPartials, round2,
} = require('./_lib/lotInventory');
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

    // ── Qué SALIÓ de cada bache ──────────────────────────────────────
    // Un bache que produjo 3.148 kg, mando 2.000 a una mezcla y
    // despacho 1.000 en un parcial, tiene 148 kg en bodega — no 3.148.
    // Contar lo PRODUCIDO inflaba el inventario y su valor.
    const blended = new Map();
    {
      const { data, error } = await sb
        .from('lot_blend_components')
        .select('source_lot_id, kg_dried_used');
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        blended.set(r.source_lot_id,
          (blended.get(r.source_lot_id) || 0) + Number(r.kg_dried_used || 0));
      }
    }

    // Despachos de bache ENTERO, y lo apartado en borradores.
    // La columna es kg_dried_shipped, no kg_dried: esa no existe en
    // shipment_lots y PostgREST devuelve un error, no una columna
    // vacia. La merma tambien salio del bache.
    const shipWholeKg = new Map();
    const heldWholeKg = new Map();
    {
      const { data, error } = await sb
        .from('shipment_lots')
        .select('production_lot_id, kg_dried_shipped, kg_dried_merma, shipments(status)')
        .is('lot_partial_id', null);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        const sh = r.shipments || {};
        const kg = Number(r.kg_dried_shipped || 0) + Number(r.kg_dried_merma || 0);
        const bucket = sh.status === 'draft' ? heldWholeKg : shipWholeKg;
        bucket.set(r.production_lot_id, (bucket.get(r.production_lot_id) || 0) + kg);
      }
    }

    // Los parciales, con su vinculo de despacho: sin el embed,
    // sumShippedFromPartials no ve nada y un despacho hecho por
    // parciales no se resta.
    const partials = new Map();
    {
      const { data, error } = await sb
        .from('lot_partials')
        .select('production_lot_id, kg_dried, '
          + 'shipment_lots(kg_dried_shipped, shipment_id, shipments(status))');
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        const prev = partials.get(r.production_lot_id) || [];
        prev.push(r);
        partials.set(r.production_lot_id, prev);
      }
    }

    /** Los kg que de verdad siguen en bodega. */
    function enBodega(l) {
      const ps = partials.get(l.id) || [];
      const dl = driedLedger({
        kgDriedOutput: Number(l.kg_dried_output || 0),
        blendedKg: blended.get(l.id) || 0,
        shippedPartialsKg: sumShippedFromPartials(ps),
        shippedWholeKg: shipWholeKg.get(l.id) || 0,
        heldKg: sumHeldFromPartials(ps) + (heldWholeKg.get(l.id) || 0),
      });
      // Lo APARTADO en un borrador sigue fisicamente en bodega: es
      // inventario, aunque no se pueda volver a prometer.
      return {
        queda: round2(Math.max(0, dl.total - dl.out)),
        producido: round2(dl.total),
        mezclado: round2(dl.blended),
        despachado: round2(dl.shipped),
        apartado: round2(dl.held),
      };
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
        const producido = Number(snap.kg_dried_output || l.kg_dried_output || 0);
        const bal = enBodega(l);
        const queda = bal.queda;
        const costo = Number(snap.total_cost_cop || 0);
        // El costo se prorratea con los kg: si salio el 60% del cafe,
        // salio el 60% del costo. Dejarlo entero contaria como
        // inventario plata que ya se fue con el despacho.
        const parte = producido > 0 ? queda / producido : 0;
        // Y la parte que YA salió, que es costo de ventas. Un bache
        // despachado a medias tiene las dos: café en bodega y café
        // vendido. Mandarlo entero a un solo balde pierde uno de los
        // dos lados.
        const parteOut = producido > 0 ? bal.despachado / producido : 0;
        closed.push({
          code,
          kg: queda,
          kg_producido: producido,
          // A donde se fue lo que ya no esta: un bache en cero no
          // desaparecio, paso a una mezcla o salio en un despacho.
          kg_mezclado: bal.mezclado,
          kg_despachado: bal.despachado,
          kg_apartado: bal.apartado,
          total_cop: round2(costo * parte),
          costo_despachado_cop: round2(costo * parteOut),
          costo_total_bache: costo,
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
          inProcess.push({
            code, status: l.status, kg: Number(l.kg_input_initial || 0), uncostable: true,
            motivo: srcs.length === 0 ? 'sin materia registrada' : 'sin tarifa vigente',
          });
          continue;
        }
        try {
          const c = computeLotCost({ sources: srcs, kgDriedOutput: 0, params });
          inProcess.push({
            code, status: l.status,
            // Los KG son los que el bache dice que entraron: eso es
            // lo que hay fisicamente en la planta. La materia
            // declarada puede ser menor (quedo corta al registrarla)
            // y eso se dice aparte, pero no cambia cuanto cafe hay.
            kg: Number(l.kg_input_initial || 0),
            // Lo que el costo SI alcanza a cubrir.
            kg_valorado: Number(c.kg_input_net_total || 0),
            // El precio de compra se congeló al consumir la materia.
            frozen_cop: Number(c.purchase_cost_cop || 0),
            // T1 y T2 se resuelven al salir en seco: esto es estimación.
            estimated_cop: Number(c.t1_cost_cop || 0) + Number(c.t2_cost_cop || 0),
          });
        } catch (e) {
          // El motivo REAL, no "sin materia": durante meses un
          // purchase_cost_per_kg que no se leia tiraba por aca y se
          // reportaba como si al bache le faltara el origen.
          inProcess.push({
            code, status: l.status, kg: Number(l.kg_input_initial || 0), uncostable: true,
            motivo: e.message,
          });
        }
        continue;
      }

      // Terminado o despachado pero sin costo cerrado: suele faltar la
      // tarifa o la materia. No suma, pero se nombra.
      if (l.status === 'Ready' || l.status === 'Delivered') {
        const bal = enBodega(l);
        unclosed.push({
          code,
          kg: bal.queda,
          kg_mezclado: bal.mezclado,
          kg_despachado: bal.despachado,
          shipped: shipped.has(l.id) || l.status === 'Delivered',
        });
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
