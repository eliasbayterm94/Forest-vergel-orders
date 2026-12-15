'use strict';

// El valor del inventario, armado desde la base.
//
// Lo crítico acá es que no haya doble conteo entre etapas y que un
// bache en proceso se valore con la MISMA función que lo costea al
// salir en seco.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const inv = loadHandler('inventory-value');
const getAs = (role) => ({
  httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: {},
});

const SUP = 'sup-mz';

function fixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [{ id: SUP, name: 'Manzanares', kind: 'third_party', active: true }],
    costing_parameters: [
      { id: 'p1', effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    ],
    cherry_receptions: [
      // 1000 kg a 4000 = 4.000.000; se consumieron 600 -> quedan 400
      { id: 'rec1', reception_code: 'REC-0001', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 4000, discount_pct: 0,
        amount_paid_cop: 4000000, pool_key: null },
    ],
    lot_byproducts: [],
    lot_input_sources: [
      { id: 'd1', production_lot_id: 'l-proc', reception_id: 'rec1', pool_key: null, kg: 600,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', purchase_cost_per_kg: 4000,
        drawn_at: '2026-12-02T10:00:00Z' },
    ],
    production_lots: [
      { id: 'l-proc', bache_code: '26-100', status: 'Drying', lot_kind: 'main', is_blend: false,
        kg_input_initial: 600 },
      { id: 'l-term', bache_code: '26-200', status: 'Ready', lot_kind: 'main', is_blend: false,
        kg_dried_output: 200 },
      { id: 'l-desp', bache_code: '26-300', status: 'Delivered', lot_kind: 'main', is_blend: false,
        kg_dried_output: 180 },
    ],
    lot_cost_snapshots: [
      { id: 's2', production_lot_id: 'l-term', voided_at: null, total_cost_cop: 4430000, kg_dried_output: 200 },
      { id: 's3', production_lot_id: 'l-desp', voided_at: null, total_cost_cop: 3900000, kg_dried_output: 180 },
    ],
    shipment_lots: [{ shipment_id: 'sh1', production_lot_id: 'l-desp' }],
    shipments: [{ id: 'sh1', shipment_code: 'DSP-0012', status: 'confirmed' }],
    ...extra,
  });
}

test('inventario: las cuatro etapas, sin doble conteo', async () => {
  setFake(fixture());
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.status, 200);

  // Patio: quedan 400 kg de los 1000, a 4.000/kg.
  assert.equal(r.body.sin_procesar.kg, 400);
  assert.equal(r.body.sin_procesar.total_cop, 1600000);

  // En proceso: 600 kg consumidos. Compra congelada 2.400.000,
  // T1 estimado 600 x 630 = 378.000.
  assert.equal(r.body.en_proceso.frozen_cop, 2400000);
  assert.equal(r.body.en_proceso.estimated_cop, 378000);
  assert.equal(r.body.en_proceso.total_cop, 2778000);

  assert.equal(r.body.terminado.total_cop, 4430000);
  assert.equal(r.body.despachado.total_cop, 3900000);

  // Los 1000 kg recibidos están una sola vez: 400 en patio y 600 en
  // proceso. El disponible del patio ya descuenta lo consumido.
  assert.equal(r.body.sin_procesar.kg + r.body.en_proceso.kg, 1000);

  // Lo despachado NO suma al inventario.
  assert.equal(r.body.totals.inventory_cop, 1600000 + 2778000 + 4430000);
  assert.equal(r.body.totals.cost_of_sales_cop, 3900000);
});

test('inventario: usa la tarifa vigente y lo dice', async () => {
  setFake(fixture());
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.tariff.t1_per_kg_net, 630);
  assert.equal(r.body.tariff.t2_per_kg_own_net, 6000);
  assert.ok(r.body.alerts.some((a) => a.kind === 'estimated_share'));
});

test('inventario: un bache PROPIO en proceso no queda en cero', async () => {
  setFake(fixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: 'l-proc', reception_id: null, pool_key: null, kg: 1000,
        entry_stage: 'cereza', cost_basis: 'own', purchase_cost_per_kg: null,
        drawn_at: '2026-12-02T10:00:00Z' },
    ],
  }));
  const r = parseRes(await inv(getAs('admin')));
  // Sin precio de compra, pero T2 + T1 lo valoran: 6.000.000 + 630.000.
  assert.equal(r.body.en_proceso.frozen_cop, 0);
  assert.equal(r.body.en_proceso.estimated_cop, 6630000);
  assert.ok(r.body.en_proceso.total_cop > 0, 'no puede quedar en cero');
});

test('inventario: un despacho en BORRADOR no saca el café de la casa', async () => {
  setFake(fixture({
    production_lots: [
      { id: 'l-term', bache_code: '26-200', status: 'Ready', lot_kind: 'main', is_blend: false,
        kg_dried_output: 200 },
    ],
    lot_cost_snapshots: [
      { id: 's2', production_lot_id: 'l-term', voided_at: null, total_cost_cop: 4430000, kg_dried_output: 200 },
    ],
    shipment_lots: [{ shipment_id: 'sh2', production_lot_id: 'l-term' }],
    shipments: [{ id: 'sh2', shipment_code: 'DSP-0013', status: 'draft' }],
  }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.total_cop, 4430000, 'sigue siendo inventario');
  assert.equal(r.body.despachado.total_cop, 0);
});

test('inventario: un bache en proceso sin materia se nombra, no se cuenta', async () => {
  setFake(fixture({ lot_input_sources: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.en_proceso.count, 0);
  assert.equal(r.body.uncostable_in_process.length, 1);
  assert.ok(r.body.alerts.some((a) => a.kind === 'uncostable_in_process'));
});

test('inventario: un terminado sin costo cerrado se nombra y no suma', async () => {
  setFake(fixture({ lot_cost_snapshots: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.total_cop, 0);
  assert.equal(r.body.despachado.total_cop, 0);
  assert.equal(r.body.finished_uncosted.length, 2);
  assert.ok(r.body.alerts.some((a) => a.kind === 'finished_uncosted'));
});

test('inventario: un snapshot ANULADO deja el bache sin costear', async () => {
  setFake(fixture({
    lot_cost_snapshots: [
      { id: 's2', production_lot_id: 'l-term', voided_at: '2026-12-10T00:00:00Z',
        total_cost_cop: 4430000, kg_dried_output: 200 },
      { id: 's3', production_lot_id: 'l-desp', voided_at: null, total_cost_cop: 3900000, kg_dried_output: 180 },
    ],
  }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.total_cop, 0);
  assert.ok(r.body.finished_uncosted.some((l) => l.code === '26-200'));
});

test('inventario: sin tarifa no se inventa la estimación', async () => {
  setFake(fixture({ costing_parameters: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.tariff, null);
  assert.equal(r.body.en_proceso.count, 0);
  assert.equal(r.body.uncostable_in_process.length, 1);
});

test('inventario: solo admin', async () => {
  setFake(fixture());
  for (const role of ['forest', 'finca']) {
    const res = await inv({ httpMethod: 'GET', headers: postEvent(null, { role }).headers,
                            queryStringParameters: {} });
    assert.equal(parseRes(res).status, 403, role);
  }
});

test('inventario: sin las tablas de costeo devuelve ceros', async () => {
  setFake(createFakeSupabase({ production_lots: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.status, 200);
  assert.equal(r.body.totals.inventory_cop, 0);
});
