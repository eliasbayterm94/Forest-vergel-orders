'use strict';

// El reporte de costo por bache, con dónde está el bache AHORA.
//
// Los costos de los despachados siempre se vieron: el reporte nunca
// filtró por estado. Lo que no se podía era distinguir un bache en
// bodega de uno ya entregado.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const report = loadHandler('lot-costs-report');
const getAs = (role, query = {}) => ({
  httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: query,
});

const SNAP = (lot, extra = {}) => ({
  id: `s-${lot}`, production_lot_id: lot, snapshot_date: '2026-12-01', voided_at: null,
  kg_input_net_total: 1000, kg_input_net_own: 0, kg_input_net_purchased: 1000,
  kg_dried_output: 200, purchase_cost_cop: 3800000, t2_cost_cop: 0, t1_cost_cop: 630000,
  total_cost_cop: 4430000, cost_per_kg_dried: 22150, real_factor_dried_per_input: 0.2,
  source_kind: 'computed', ...extra,
});

function fixture(extra = {}) {
  return createFakeSupabase({
    lot_cost_snapshots: [SNAP('l-proc'), SNAP('l-term'), SNAP('l-desp'), SNAP('l-draft')],
    production_lots: [
      { id: 'l-proc', bache_code: '26-100', process_type: 'Natural', processing_stage: 'cereza',
        status: 'Drying', lot_kind: 'main', is_blend: false },
      { id: 'l-term', bache_code: '26-200', process_type: 'Natural', processing_stage: 'cereza',
        status: 'Ready', lot_kind: 'main', is_blend: false },
      { id: 'l-desp', bache_code: '26-300', process_type: 'Natural', processing_stage: 'cereza',
        status: 'Delivered', lot_kind: 'main', is_blend: false },
      // Ready pero con un despacho en BORRADOR: aparta inventario, no despacha.
      { id: 'l-draft', bache_code: '26-400', process_type: 'Natural', processing_stage: 'cereza',
        status: 'Ready', lot_kind: 'main', is_blend: false },
    ],
    shipment_lots: [
      { shipment_id: 'sh1', production_lot_id: 'l-desp' },
      { shipment_id: 'sh2', production_lot_id: 'l-draft' },
    ],
    shipments: [
      { id: 'sh1', shipment_code: 'DSP-2026-0012', shipment_date: '2026-12-20', status: 'confirmed' },
      { id: 'sh2', shipment_code: 'DSP-2026-0013', shipment_date: '2026-12-22', status: 'draft' },
    ],
    lot_order_assignments: [
      { production_lot_id: 'l-desp', demand_order_id: 'o1', kg_green_allocated: 200 },
    ],
    demand_orders: [
      { id: 'o1', order_code: 'FV-0051', client_name: 'Tim Wendelboe' },
    ],
    ...extra,
  });
}

test('reporte: cada bache dice en qué etapa está', async () => {
  setFake(fixture());
  const r = parseRes(await report(getAs('forest')));
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.body.lots.map((l) => [l.code, l]));
  assert.equal(by['26-100'].stage, 'en_proceso');
  assert.equal(by['26-200'].stage, 'terminado');
  assert.equal(by['26-300'].stage, 'despachado');
});

test('reporte: un despacho en BORRADOR no es un despacho', async () => {
  // Aparta inventario, pero el café sigue en la finca.
  setFake(fixture());
  const r = parseRes(await report(getAs('forest')));
  const draft = r.body.lots.find((l) => l.code === '26-400');
  assert.equal(draft.stage, 'terminado');
  assert.equal(draft.shipment_status, 'draft');
  assert.equal(draft.shipment_code, 'DSP-2026-0013');
});

test('reporte: el despachado trae su despacho y su pedido', async () => {
  setFake(fixture());
  const r = parseRes(await report(getAs('forest')));
  const d = r.body.lots.find((l) => l.code === '26-300');
  assert.equal(d.shipment_code, 'DSP-2026-0012');
  assert.equal(d.shipment_date, '2026-12-20');
  assert.equal(d.orders.length, 1);
  assert.equal(d.orders[0].order_code, 'FV-0051');
  assert.equal(d.orders[0].client_name, 'Tim Wendelboe');
});

test('reporte: se filtra por etapa, y los conteos no se mueven', async () => {
  setFake(fixture());
  const r = parseRes(await report(getAs('forest', { stage: 'despachado' })));
  assert.equal(r.body.lots.length, 1);
  assert.equal(r.body.lots[0].code, '26-300');
  // Los conteos son del total, no del filtro: si no, el selector
  // mostraría ceros en cuanto filtras.
  assert.deepEqual(r.body.counts, { en_proceso: 1, terminado: 2, despachado: 1 });
});

test('reporte: una etapa inventada no filtra nada', async () => {
  setFake(fixture());
  const r = parseRes(await report(getAs('forest', { stage: 'inventada' })));
  assert.equal(r.body.lots.length, 4);
});

test('reporte: un bache sin despacho ni pedido no revienta', async () => {
  setFake(fixture({ shipment_lots: [], shipments: [], lot_order_assignments: [], demand_orders: [] }));
  const r = parseRes(await report(getAs('forest')));
  assert.equal(r.status, 200);
  for (const l of r.body.lots) {
    assert.equal(l.shipment_code, null);
    assert.deepEqual(l.orders, []);
  }
});

test('reporte: sin las tablas de costeo devuelve vacío', async () => {
  setFake(createFakeSupabase({ production_lots: [] }));
  const r = parseRes(await report(getAs('forest')));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.lots, []);
});
