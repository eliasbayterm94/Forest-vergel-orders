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
    // Con sus kg: una línea de despacho SIN kg_dried_shipped deja el
    // café en bodega para siempre, porque el ledger no tiene qué
    // restar. Es una forma de dato que produce inventario fantasma.
    shipment_lots: [{ shipment_id: 'sh1', production_lot_id: 'l-desp',
      kg_dried_shipped: 180, kg_dried_merma: 0, lot_partial_id: null }],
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

test('un bache en proceso sin materia SÍ cuenta sus kg, pero no su valor', async () => {
  // Los kg son un hecho fisico; lo que no se puede saber sin materia
  // registrada es la plata. Dejarlos fuera hacia que la pantalla
  // dijera 131 kg en proceso cuando en planta habia toneladas.
  setFake(fixture({ lot_input_sources: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.en_proceso.count, 1, 'el bache cuenta');
  assert.equal(r.body.en_proceso.kg, 600, 'y sus kg también');
  assert.equal(r.body.en_proceso.total_cop, 0, 'pero no suma plata');
  assert.equal(r.body.en_proceso.kg_sin_valorar, 600, 'y se dice cuántos kg son');
  assert.equal(r.body.uncostable_in_process.length, 1, 'se sigue nombrando');
  assert.ok(r.body.alerts.some((a) => a.kind === 'uncostable_in_process'));
});

test('un terminado sin costo cerrado SÍ cuenta sus kg, pero no su valor', async () => {
  // El cafe esta en bodega aunque todavia no se sepa cuanto costo.
  setFake(fixture({ lot_cost_snapshots: [] }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.total_cop, 0, 'sin valor');
  assert.equal(r.body.terminado.kg, 200, 'pero con kg');
  assert.equal(r.body.terminado.kg_sin_valorar, 200);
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
  // Sin tarifa no hay con que estimar T1/T2, pero los kg siguen ahi.
  assert.equal(r.body.en_proceso.count, 1);
  assert.equal(r.body.en_proceso.total_cop, 0, 'no se inventa la estimación');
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

// ── Lo que queda, no lo que se produjo ──────────────────────────
//
// Un fixture MINIMO: solo baches, para que nada mas sume al
// terminado y las cifras se lean directo.
function soloBaches(extra) {
  setFake(createFakeSupabase({
    suppliers: [], costing_parameters: [], cherry_receptions: [], lot_byproducts: [],
    lot_input_sources: [], lot_cost_snapshots: [], shipment_lots: [], shipments: [],
    lot_partials: [], lot_blend_components: [], ...extra,
  }));
  return inv(getAs('admin')).then(parseRes);
}

//
// Un bache que produjo 3.148 kg, mando 2.000 a una mezcla y
// despacho 1.000 en un parcial, tiene 148 kg en bodega. Contar lo
// PRODUCIDO inflaba el inventario y su valor — y el conteo fisico
// de fin de año lo destapó: 60.898 kg reportados contra 23.497
// reales.

test('descuenta lo que se fue a una MEZCLA', async () => {
  const r = await soloBaches({
    production_lots: [{ id: 'l1', bache_code: '26-700', lot_kind: 'main', is_blend: false,
      status: 'Ready', kg_dried_output: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'l1',
      total_cost_cop: 10000000, kg_dried_output: 1000, voided_at: null }],
    lot_blend_components: [{ id: 'b1', source_lot_id: 'l1', kg_dried_used: 600 }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.terminado.kg, 400, 'quedan 400, no 1.000');
  // El costo se prorratea: se fue el 60% del cafe, se fue el 60% del costo.
  assert.equal(r.body.terminado.total_cop, 4000000);
});

test('descuenta lo despachado en PARCIALES', async () => {
  const r = await soloBaches({
    production_lots: [{ id: 'l1', bache_code: '26-700', lot_kind: 'main', is_blend: false,
      status: 'Ready', kg_dried_output: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'l1',
      total_cost_cop: 10000000, kg_dried_output: 1000, voided_at: null }],
    lot_partials: [{ id: 'p1', production_lot_id: 'l1', kg_dried: 300,
      shipment_lots: [{ shipment_id: 'sh1', kg_dried_shipped: 300,
        shipments: { status: 'confirmed' } }] }],
    shipments: [{ id: 'sh1', shipment_code: 'DSP-1', status: 'confirmed' }],
  });
  assert.equal(r.body.terminado.kg, 700);
  assert.equal(r.body.terminado.total_cop, 7000000);
});

test('lo APARTADO en un borrador sigue siendo inventario', async () => {
  // Fisicamente esta en bodega: no se puede volver a prometer, pero
  // es plata que sigue ahi.
  const r = await soloBaches({
    production_lots: [{ id: 'l1', bache_code: '26-700', lot_kind: 'main', is_blend: false,
      status: 'Ready', kg_dried_output: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'l1',
      total_cost_cop: 10000000, kg_dried_output: 1000, voided_at: null }],
    shipment_lots: [{ shipment_id: 'sh1', production_lot_id: 'l1',
      kg_dried_shipped: 400, lot_partial_id: null,
      shipments: { status: 'draft' } }],
    shipments: [{ id: 'sh1', shipment_code: 'DSP-1', status: 'draft' }],
  });
  assert.equal(r.body.terminado.kg, 1000, 'el borrador no saca nada');
});

test('un bache VACIADO por completo no suma nada', async () => {
  const r = await soloBaches({
    production_lots: [{ id: 'l1', bache_code: '26-700', lot_kind: 'main', is_blend: false,
      status: 'Ready', kg_dried_output: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'l1',
      total_cost_cop: 10000000, kg_dried_output: 1000, voided_at: null }],
    lot_blend_components: [{ id: 'b1', source_lot_id: 'l1', kg_dried_used: 1000 }],
  });
  assert.equal(r.body.terminado.kg, 0);
  assert.equal(r.body.terminado.total_cop, 0, 'su costo se fue con el café');
});

test('sin salidas, el bache entero sigue siendo inventario', async () => {
  const r = await soloBaches({
    production_lots: [{ id: 'l1', bache_code: '26-700', lot_kind: 'main', is_blend: false,
      status: 'Ready', kg_dried_output: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'l1',
      total_cost_cop: 10000000, kg_dried_output: 1000, voided_at: null }],
  });
  assert.equal(r.body.terminado.kg, 1000);
  assert.equal(r.body.terminado.total_cop, 10000000);
});

test('el café COMPRADO se valora: no cae en "sin materia"', async () => {
  // listAllDraws no pedia purchase_cost_per_kg, asi que
  // entryCostPerKg lanzaba para toda materia comprada y el catch lo
  // reportaba como "sin materia registrada" — que es otra cosa.
  // Resultado: todo el cafe comprado valia CERO en el inventario.
  setFake(fixture());
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.status, 200);
  assert.equal(r.body.uncostable_in_process.length, 0, 'el bache comprado SÍ se valora');
  // 600 kg a 4.000 = 2.400.000 de compra, mas T1.
  assert.ok(r.body.en_proceso.frozen_cop >= 2400000,
    `la compra debe estar ahi, no en cero: ${r.body.en_proceso.frozen_cop}`);
});

test('cuando de verdad no se puede valorar, dice POR QUÉ', async () => {
  // "Sin materia registrada" dicho de todos escondia que el problema
  // era otro, y nos mando a buscar al lado equivocado.
  setFake(fixture({ lot_input_sources: [] }));
  const r = parseRes(await inv(getAs('admin')));
  const al = r.body.alerts.find((a) => a.kind === 'uncostable_in_process');
  assert.match(al.message, /sin materia registrada/);
  assert.equal(r.body.uncostable_in_process[0].motivo, 'sin materia registrada');
});

test('un bache despachado A MEDIAS cuenta en bodega Y en costo de ventas', async () => {
  // El bug que escondía trece toneladas: "despachado" era un sí/no,
  // así que un bache con 40 de 100 kg despachados mandaba sus 60 kg
  // restantes enteros al balde de despachado.
  setFake(fixture({
    production_lots: [
      { id: 'l-med', bache_code: '26-400', status: 'Ready', lot_kind: 'main',
        is_blend: false, kg_dried_output: 100 },
    ],
    lot_cost_snapshots: [
      { id: 's9', production_lot_id: 'l-med', voided_at: null,
        total_cost_cop: 1000000, kg_dried_output: 100 },
    ],
    shipment_lots: [{ shipment_id: 'sh1', production_lot_id: 'l-med',
      kg_dried_shipped: 40, kg_dried_merma: 0, lot_partial_id: null }],
    shipments: [{ id: 'sh1', shipment_code: 'DSP-1', status: 'confirmed' }],
  }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.kg, 60, 'los 60 siguen en bodega');
  assert.equal(r.body.despachado.kg, 40, 'y los 40 salieron');
  // El costo se parte igual que los kg.
  assert.equal(r.body.terminado.total_cop, 600000);
  assert.equal(r.body.despachado.total_cop, 400000);
});

test('una línea de despacho SIN kg deja el café en bodega, no lo borra', async () => {
  // Es una forma de dato que existe: un vínculo de despacho sin
  // kg_dried_shipped. El ledger no tiene qué restar, así que el café
  // se queda — y es mejor que se vea en bodega a que desaparezca.
  setFake(fixture({
    production_lots: [
      { id: 'l-x', bache_code: '26-500', status: 'Delivered', lot_kind: 'main',
        is_blend: false, kg_dried_output: 100 },
    ],
    lot_cost_snapshots: [],
    shipment_lots: [{ shipment_id: 'sh1', production_lot_id: 'l-x', lot_partial_id: null }],
    shipments: [{ id: 'sh1', shipment_code: 'DSP-1', status: 'confirmed' }],
  }));
  const r = parseRes(await inv(getAs('admin')));
  assert.equal(r.body.terminado.kg, 100, 'sigue contado en bodega');
  assert.equal(r.body.despachado.kg, 0, 'y nada como despachado');
});
