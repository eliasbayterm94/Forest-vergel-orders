'use strict';

// Crear una mezcla desde varios baches.
//
// Lo crítico es el guardia de disponibilidad: sin él se puede armar
// una mezcla con café que ya no está, y la mezcla nace con kg que no
// existen en bodega.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const fn = loadHandler('lot-blend-create');

const PADRE = {
  status: 'Ready', lot_kind: 'main', is_blend: false,
  process_type: 'Natural', kg_dried_output: 1000,
};
function db(extra = {}) {
  return createFakeSupabase({
    production_lots: [
      { ...PADRE, id: 'a', bache_code: '26-701' },
      { ...PADRE, id: 'b', bache_code: '26-702' },
    ],
    lot_blend_components: [],
    shipment_lots: [],
    shipments: [],
    lot_partials: [],
    ...extra,
  });
}
async function crear(seed, componentes, role = 'finca') {
  setFake(seed);
  return parseRes(await fn(postEvent({ components: componentes }, { role })));
}
const MITAD = [
  { source_lot_id: 'a', kg_dried_used: 500 },
  { source_lot_id: 'b', kg_dried_used: 500 },
];

test('con saldo suficiente, el guardia deja pasar', async () => {
  const r = await crear(db(), MITAD);
  assert.notEqual(r.status, 409, `no debía chocar: ${JSON.stringify(r.body)}`);
});

test('un bache DESPACHADO ENTERO ya no se puede mezclar', async () => {
  // Antes el guardia solo miraba mezclas y parciales: un bache que
  // ya salió completo pasaba, y la mezcla nacía con café que no
  // está en bodega.
  const r = await crear(db({
    shipment_lots: [{ id: 'sl1', production_lot_id: 'a', lot_partial_id: null,
      kg_dried_shipped: 1000, shipments: { status: 'confirmed' } }],
  }), MITAD);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'INSUFFICIENT_KG');
  assert.match(r.body.error, /26-701/, 'dice cuál bache');
});

test('un despacho en BORRADOR no bloquea: el café sigue ahí', async () => {
  // Aparta inventario para planear, pero no lo saca de la finca.
  const r = await crear(db({
    shipment_lots: [{ id: 'sl1', production_lot_id: 'a', lot_partial_id: null,
      kg_dried_shipped: 400, shipments: { status: 'draft' } }],
  }), MITAD);
  assert.notEqual(r.status, 409, 'con 1.000 kg y 400 apartados, 500 caben');
});

test('descuenta lo que ya se fue a OTRA mezcla', async () => {
  const r = await crear(db({
    lot_blend_components: [{ id: 'c1', source_lot_id: 'a', kg_dried_used: 800 }],
  }), MITAD);
  assert.equal(r.status, 409, 'quedan 200, se piden 500');
});

test('descuenta lo despachado por PARCIALES', async () => {
  const r = await crear(db({
    lot_partials: [{ id: 'p1', production_lot_id: 'a', kg_dried: 700,
      shipment_lots: [{ kg_dried_shipped: 700, shipment_id: 'sh1',
        shipments: { status: 'confirmed' } }] }],
  }), MITAD);
  assert.equal(r.status, 409, 'quedan 300, se piden 500');
});

test('la merma del despacho también salió del bache', async () => {
  // Se fue con el camión aunque no llegara al cliente.
  const r = await crear(db({
    shipment_lots: [{ id: 'sl1', production_lot_id: 'a', lot_partial_id: null,
      kg_dried_shipped: 550, kg_dried_merma: 50, shipments: { status: 'confirmed' } }],
  }), MITAD);
  assert.equal(r.status, 409, '1.000 − 600 = 400, se piden 500');
});

test('el mensaje dice cuánto hay, no solo que no alcanza', async () => {
  const r = await crear(db({
    lot_blend_components: [{ id: 'c1', source_lot_id: 'a', kg_dried_used: 900 }],
  }), MITAD);
  assert.match(r.body.error, /disponible 100/);
});
