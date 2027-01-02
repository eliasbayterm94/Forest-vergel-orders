'use strict';

// El guardia de columnas del fake.
//
// Dos veces en dos días se coló un nombre de columna inventado hasta
// producción: `production_lots.reference_name` rompió la pantalla de
// Calidad, y `shipment_lots.kg_dried` la de Inventario. Las dos
// veces la suite estaba en verde, porque el fake devolvía undefined
// para una columna inexistente en vez de un error.
//
// PostgREST devuelve un error. Ahora el fake también.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const ESQUEMA = require('./helpers/schema.json');

const db = () => createFakeSupabase({
  shipment_lots: [{ id: 'x', production_lot_id: 'l1', kg_dried_shipped: 100 }],
  production_lots: [{ id: 'l1', bache_code: '26-700' }],
});

test('rechaza una columna que no existe, como PostgREST', async () => {
  const r = await db().from('shipment_lots').select('production_lot_id, kg_dried');
  assert.equal(r.data, null);
  assert.match(r.error.message, /shipment_lots\.kg_dried does not exist/);
  assert.equal(r.error.code, '42703');
});

test('atrapa los dos bugs que llegaron a producción', async () => {
  const a = await db().from('production_lots').select('id, bache_code, reference_name');
  assert.ok(a.error, 'el de la pantalla de Calidad');
  const b = await db().from('shipment_lots').select('production_lot_id, kg_dried');
  assert.ok(b.error, 'el de la pantalla de Inventario');
});

test('deja pasar las columnas que SÍ existen', async () => {
  const r = await db().from('shipment_lots').select('production_lot_id, kg_dried_shipped, kg_dried_merma');
  assert.equal(r.error, null);
});

test('una columna nula en la semilla pasa: existe en el esquema', async () => {
  // Validar contra lo SEMBRADO rompía 164 pruebas legítimas: una
  // fila de prueba no tiene por qué traer todas sus columnas.
  const r = await db().from('production_lots').select('id, bache_code, final_humidity, ready_date');
  assert.equal(r.error, null);
});

test('los embeds no se validan: el fake no los resuelve', async () => {
  const r = await db().from('production_lots')
    .select('id, bache_code, coffee_references ( id, name ), production_lot_varieties ( coffee_varieties ( name ) )');
  assert.equal(r.error, null);
});

test('una tabla fuera del esquema no se valida', async () => {
  // Puede ser una tabla de paso, o una que la migración aún no creó.
  const fake = createFakeSupabase({ tabla_inventada: [{ id: 1, loquesea: 2 }] });
  const r = await fake.from('tabla_inventada').select('id, cualquier_cosa');
  assert.equal(r.error, null);
});

test('el esquema cubre las tablas que de verdad se usan', async () => {
  // Si schema.json queda viejo, el guardia rechaza columnas nuevas
  // que sí existen. Regenerarlo: bash tests/helpers/schema-snapshot.sh
  for (const t of ['production_lots', 'shipment_lots', 'lot_partials', 'cherry_receptions',
                   'lot_quality_scores', 'monthly_kpi_targets', 'lot_cost_snapshots']) {
    assert.ok(Array.isArray(ESQUEMA[t]) && ESQUEMA[t].length > 0, `falta ${t}`);
  }
});
