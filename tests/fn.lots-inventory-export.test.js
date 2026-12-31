'use strict';

// Exportar los baches en proceso y en bodega, para conciliar contra un
// conteo físico.
//
// Lo que estas pruebas cuidan: que un bache despachado NO entre al
// inventario, y que los kg de un parcial no se sumen dos veces. Las dos
// cosas mueven el total de un cierre de año, y ninguna falla con ruido:
// un despachado contado como inventario simplemente infla la cifra.

const { test } = require('node:test');
const assert = require('node:assert');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const fn = loadHandler('lots-inventory-export');

const LOT = {
  id: 'L1', bache_code: '26-476', lot_code: '26-476', status: 'Ready',
  processing_stage: null, process_type: 'Honey', kg_input_initial: 1000,
  kg_cherry_input: 1000, kg_despulpado_input: null, kg_dried_output: 200,
  kg_green_actual: 120, kg_green_expected: 130, factor_rendimiento: 1.67,
  final_humidity: 11, start_date: '2026-11-01', drying_start_date: '2026-11-03',
  resting_start_date: null, ready_date: '2026-11-20', delivered_date: null,
  is_blend: false, blend_code: null, sub_bache_number: null,
  reference_id: 'R1', notes: '',
};

function db(extra = {}) {
  return {
    production_lots: [LOT],
    shipment_lots: [],
    production_lot_varieties: [
      { production_lot_id: 'L1', coffee_varieties: { name: 'Papayo' } },
    ],
    coffee_references: [{ id: 'R1', name: 'Papayo Honey' }],
    lot_partials: [],
    ...extra,
  };
}

async function callAs(role, seed, query = {}) {
  setFake(createFakeSupabase(seed));
  return parseRes(await fn({
    httpMethod: 'GET',
    headers: postEvent(null, { role }).headers,
    queryStringParameters: query,
  }));
}
const call = (seed, query = {}) => callAs('admin', seed, query);

test('un bache en bodega sale con sus kg y su etapa', async () => {
  const r = await call(db());
  assert.equal(r.status, 200);
  const b = r.body.lots.find((x) => x.bache === '26-476');
  assert.equal(b.etapa, 'en bodega');
  assert.equal(b.tipo, 'bache');
  assert.equal(b.kg_seco, 200);
  assert.equal(b.kg_verde, 120);
  assert.equal(b.variedad, 'Papayo');
  assert.equal(b.referencia, 'Papayo Honey');
  assert.equal(r.body.counts.en_bodega.baches, 1);
  assert.equal(r.body.counts.en_bodega.kg_seco, 200);
});

test('un bache despachado NO entra al export por defecto', async () => {
  const r = await call(db({
    shipment_lots: [{ shipment_id: 'S1', production_lot_id: 'L1',
      kg_dried_shipped: 200, num_sacos: 6,
      shipments: { shipment_code: 'DSP-2026-0001',
        shipment_date: '2026-12-10', status: 'confirmed' } }],
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.lots.length, 0,
    'un bache que ya salio no es inventario de cierre');
  assert.equal(r.body.counts.en_bodega.baches, 0);
});

test('con include_shipped sí sale, marcado y con su despacho', async () => {
  const r = await call(db({
    shipment_lots: [{ shipment_id: 'S1', production_lot_id: 'L1',
      kg_dried_shipped: 200, num_sacos: 6,
      shipments: { shipment_code: 'DSP-2026-0001',
        shipment_date: '2026-12-10', status: 'confirmed' } }],
  }), { include_shipped: 'true' });
  const b = r.body.lots[0];
  assert.equal(b.etapa, 'despachado');
  assert.equal(b.despacho, 'DSP-2026-0001');
  assert.equal(b.fecha_despacho, '2026-12-10');
  assert.equal(b.sacos_despachados, '6');
  assert.equal(r.body.counts.despachado.baches, 1);
  assert.equal(r.body.counts.en_bodega.baches, 0,
    'un despachado no puede contarse tambien como en bodega');
});

test('los parciales salen como filas aparte y NO se suman al total', async () => {
  const r = await call(db({
    lot_partials: [
      { production_lot_id: 'L1', parcial_letter: 'B', kg_dried: 80,
        kg_green_yield: 48, factor_rendimiento: 1.67,
        completed_at: '2026-11-19T10:00:00Z', rejected_at: null, notes: '' },
      { production_lot_id: 'L1', parcial_letter: 'A', kg_dried: 120,
        kg_green_yield: 72, factor_rendimiento: 1.67,
        completed_at: '2026-11-18T10:00:00Z', rejected_at: null, notes: '' },
    ],
  }));
  const codes = r.body.lots.map((x) => x.bache);
  assert.deepEqual(codes, ['26-476', '26-476A', '26-476B'],
    'ordenados por letra, despues del padre');

  const pa = r.body.lots.find((x) => x.bache === '26-476A');
  assert.equal(pa.tipo, 'parcial');
  assert.equal(pa.parcial, 'A');
  assert.equal(pa.kg_seco, 120);
  assert.equal(pa.salio_seco, '2026-11-18');

  // 120 + 80 = 200, los mismos kg del padre. Si el conteo los sumara,
  // el inventario saldria al doble.
  assert.equal(r.body.counts.en_bodega.baches, 1);
  assert.equal(r.body.counts.en_bodega.kg_seco, 200);
});

test('un parcial rechazado no sale', async () => {
  const r = await call(db({
    lot_partials: [{ production_lot_id: 'L1', parcial_letter: 'A', kg_dried: 120,
      kg_green_yield: 72, factor_rendimiento: 1.67,
      completed_at: '2026-11-18T10:00:00Z',
      rejected_at: '2026-11-19T10:00:00Z', notes: 'se mojó' }],
  }));
  assert.deepEqual(r.body.lots.map((x) => x.bache), ['26-476']);
});

test('un bache en proceso sale con etapa en proceso y sin kg secos', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'L2', bache_code: '26-700',
      status: 'Drying', kg_dried_output: null, kg_green_actual: null,
      ready_date: null }],
    production_lot_varieties: [],
  }));
  const b = r.body.lots[0];
  assert.equal(b.etapa, 'en proceso');
  assert.equal(b.estado, 'Drying');
  assert.equal(b.kg_seco, null, 'todavia no ha salido en seco');
  assert.equal(b.kg_entrada, 1000);
  assert.equal(r.body.counts.en_proceso.baches, 1);
  assert.equal(r.body.counts.en_proceso.kg_seco, 0);
});

test('un despacho sin confirmar no cuenta como despachado', async () => {
  const r = await call(db({
    shipment_lots: [{ shipment_id: 'S1', production_lot_id: 'L1',
      kg_dried_shipped: 200, num_sacos: 6,
      shipments: { shipment_code: 'DSP-2026-0001',
        shipment_date: '2026-12-10', status: 'draft' } }],
  }));
  assert.equal(r.body.lots.length, 1);
  assert.equal(r.body.lots[0].etapa, 'en bodega',
    'un despacho en borrador no saca el cafe de la bodega');
});

test('la finca no puede bajar el inventario', async () => {
  const r = await callAs('finca', db());
  assert.equal(r.status, 403);
});

test('sin baches devuelve listas vacías, no revienta', async () => {
  const r = await call({ production_lots: [] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.lots, []);
  assert.equal(r.body.counts.en_bodega.baches, 0);
});
