'use strict';

// Corregir el pool de una recepción, llevándose los consumos.
//
// Por qué no es un campo más del formulario de editar: un consumo de
// pool apunta al POOL, no a la recepción. Si la recepción se va y los
// consumos se quedan, el pool nuevo reporta un saldo que no descuenta
// lo ya consumido, y esos kg quedan apuntando a un pool que puede no
// aparecer en ningún listado — los pools se derivan de las recepciones.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const change = loadHandler('reception-pool-change');
const asFinca = (b) => postEvent(b, { role: 'finca' });

const SUP = 'sup-mz';
const LOT_A = 'lot-a';
const LOT_B = 'lot-b';

// Una recepción sola en "regional", con un consumo de 300 kg.
function soloFixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [{ id: SUP, name: 'Manzanares', kind: 'third_party', active: true }],
    production_lots: [
      { id: LOT_A, bache_code: '26-344', status: 'InFermentation' },
      { id: LOT_B, bache_code: '26-351', status: 'Drying' },
    ],
    cherry_receptions: [
      { id: 'rec-mala', reception_code: 'REC-0001', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: 'regional' },
      // Otra, ya en el pool correcto: 500 kg a 4.300 = 2.150.000
      { id: 'rec-ok', reception_code: 'REC-0002', supplier_id: SUP, received_date: '2026-12-02',
        entry_stage: 'cereza', kg_gross: 500, price_per_kg: 4300, discount_pct: 0,
        amount_paid_cop: 2150000, pool_key: 'borbon-rosado' },
    ],
    lot_byproducts: [],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT_A, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-03T10:00:00Z' },
    ],
    lot_cost_snapshots: [],
    ...extra,
  });
}

test('pool: sola en el pool, el preview mueve todos sus consumos', async () => {
  setFake(soloFixture());
  const r = parseRes(await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' })));
  assert.equal(r.status, 200);
  assert.equal(r.body.preview, true);
  assert.equal(r.body.only_reception_in_pool, true);
  assert.equal(r.body.draws.length, 1);
  assert.equal(r.body.draws[0].lot_code, '26-344');
  assert.equal(r.body.draws[0].kg, 300);
  // El precio nuevo sale del replay del pool correcto, no del viejo.
  assert.notEqual(r.body.draws[0].new_cost_per_kg, 3900);
  assert.ok(r.body.draws[0].new_cost_per_kg > 0);
});

test('pool: el preview NO escribe nada', async () => {
  const fake = soloFixture();
  setFake(fake);
  await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' }));
  assert.equal(fake._db.cherry_receptions[0].pool_key, 'regional', 'la recepción no se tocó');
  assert.equal(fake._db.lot_input_sources[0].pool_key, 'regional', 'el consumo tampoco');
});

test('pool: con confirm, mueve recepción y consumos y recalcula el precio', async () => {
  const fake = soloFixture();
  setFake(fake);
  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', confirm: true,
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.reception.pool_key, 'borbon-rosado');
  assert.equal(r.body.reception.previous_pool_key, 'regional');
  assert.equal(r.body.moved_kg, 300);

  // Y quedó escrito en la base.
  assert.equal(fake._db.cherry_receptions.find((x) => x.id === 'rec-mala').pool_key, 'borbon-rosado');
  const draw = fake._db.lot_input_sources.find((x) => x.id === 'd1');
  assert.equal(draw.pool_key, 'borbon-rosado');

  // El precio: promedio del pool correcto con las dos recepciones
  // dentro. 1000 kg a 3.900.000 + 500 kg a 2.150.000 = 1500 kg y
  // 6.050.000 -> 4.033,3333 COP/kg.
  assert.equal(Number(draw.purchase_cost_per_kg), 4033.3333);
});

test('pool: con varias recepciones no adivina, pide elegir', async () => {
  setFake(soloFixture({
    cherry_receptions: [
      { id: 'rec-mala', reception_code: 'REC-0001', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: 'regional' },
      // Otra legítima en el mismo pool viejo.
      { id: 'rec-otra', reception_code: 'REC-0003', supplier_id: SUP, received_date: '2026-12-02',
        entry_stage: 'cereza', kg_gross: 800, price_per_kg: 3700, discount_pct: 0,
        amount_paid_cop: 2960000, pool_key: 'regional' },
      { id: 'rec-ok', reception_code: 'REC-0002', supplier_id: SUP, received_date: '2026-12-02',
        entry_stage: 'cereza', kg_gross: 500, price_per_kg: 4300, discount_pct: 0,
        amount_paid_cop: 2150000, pool_key: 'borbon-rosado' },
    ],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT_A, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-03T10:00:00Z' },
      { id: 'd2', production_lot_id: LOT_B, reception_id: null, pool_key: 'regional', kg: 150,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-04T10:00:00Z' },
    ],
  }));
  const r = parseRes(await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' })));
  assert.equal(r.status, 200);
  assert.equal(r.body.needs_selection, true);
  assert.equal(r.body.other_receptions_in_pool, 1);
  assert.equal(r.body.draws.length, 2);
  assert.match(r.body.message, /no se puede saber cuáles consumos salieron/);
});

test('pool: con draw_ids mueve exactamente los marcados', async () => {
  const fake = soloFixture({
    cherry_receptions: [
      { id: 'rec-mala', reception_code: 'REC-0001', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: 'regional' },
      { id: 'rec-otra', reception_code: 'REC-0003', supplier_id: SUP, received_date: '2026-12-02',
        entry_stage: 'cereza', kg_gross: 800, price_per_kg: 3700, discount_pct: 0,
        amount_paid_cop: 2960000, pool_key: 'regional' },
    ],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT_A, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-03T10:00:00Z' },
      { id: 'd2', production_lot_id: LOT_B, reception_id: null, pool_key: 'regional', kg: 150,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-04T10:00:00Z' },
    ],
  });
  setFake(fake);
  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', draw_ids: ['d1'], confirm: true,
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.moved_kg, 300);
  assert.equal(fake._db.lot_input_sources.find((x) => x.id === 'd1').pool_key, 'borbon-rosado');
  assert.equal(fake._db.lot_input_sources.find((x) => x.id === 'd2').pool_key, 'regional',
    'el que no se marcó se queda');
});

test('pool: un consumo de otro pool no se puede colar en draw_ids', async () => {
  setFake(soloFixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT_A, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3900,
        drawn_at: '2026-12-03T10:00:00Z' },
      { id: 'ajeno', production_lot_id: LOT_B, reception_id: null, pool_key: 'otro-pool', kg: 100,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', purchase_cost_per_kg: 3000,
        drawn_at: '2026-12-04T10:00:00Z' },
    ],
  }));
  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', draw_ids: ['ajeno'], confirm: true,
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'DRAW_NOT_IN_POOL');
});

test('pool: avisa de los baches con el costo ya cerrado', async () => {
  setFake(soloFixture({
    lot_cost_snapshots: [{ id: 's1', production_lot_id: LOT_A, voided_at: null }],
  }));
  const prev = parseRes(await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' })));
  assert.deepEqual(prev.body.frozen_lots, ['26-344']);

  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', confirm: true,
  })));
  // El snapshot es inmutable: no toma el precio nuevo.
  assert.match(r.body.warning, /26-344/);
  assert.match(r.body.warning, /deshacer la salida en seco/);
});

test('pool: un snapshot anulado no cuenta como costo cerrado', async () => {
  setFake(soloFixture({
    lot_cost_snapshots: [{ id: 's1', production_lot_id: LOT_A, voided_at: '2026-12-10T00:00:00Z' }],
  }));
  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', confirm: true,
  })));
  assert.equal(r.body.warning, null);
});

test('pool: una recepción sin consumos se mueve sola, sin drama', async () => {
  const fake = soloFixture({ lot_input_sources: [] });
  setFake(fake);
  const r = parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'borbon-rosado', confirm: true,
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.moved_kg, 0);
  assert.equal(fake._db.cherry_receptions.find((x) => x.id === 'rec-mala').pool_key, 'borbon-rosado');
});

test('pool: validaciones de entrada', async () => {
  setFake(soloFixture());
  assert.equal(parseRes(await change(asFinca({}))).body.code, 'ID_REQUIRED');
  assert.equal(parseRes(await change(asFinca({ id: 'rec-mala' }))).body.code, 'NEW_POOL_REQUIRED');
  assert.equal(parseRes(await change(asFinca({ id: 'no-existe', new_pool_key: 'x' }))).status, 404);
  assert.equal(parseRes(await change(asFinca({
    id: 'rec-mala', new_pool_key: 'regional',
  }))).body.code, 'SAME_POOL');
  assert.equal(parseRes(await change(asFinca({
    id: 'rec-ok', new_pool_key: 'regional', draw_ids: 'no-es-lista',
  }))).body.code, 'INVALID_DRAW_IDS');
});

test('pool: una recepción que no está en ningún pool se rechaza', async () => {
  setFake(soloFixture({
    cherry_receptions: [
      { id: 'rec-mala', reception_code: 'REC-0001', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: null },
    ],
  }));
  const r = parseRes(await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'RECEPTION_NOT_POOLED');
});

test('pool: el café propio no va a un pool', async () => {
  setFake(soloFixture({
    cherry_receptions: [
      { id: 'rec-mala', reception_code: 'REC-0009', supplier_id: SUP, received_date: '2026-12-01',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: null, discount_pct: 0,
        amount_paid_cop: null, pool_key: 'regional' },
    ],
  }));
  const r = parseRes(await change(asFinca({ id: 'rec-mala', new_pool_key: 'borbon-rosado' })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'OWN_HAS_NO_POOL');
});
