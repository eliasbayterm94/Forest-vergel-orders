'use strict';

// Editar una recepción. Lo que estas pruebas protegen:
//
//  - Que la finca NO pueda tocar una recepción ya consumida: el costo
//    de ese bache se calculó con esos números.
//  - Que un admin sí pueda, y que se le diga qué queda afectado.
//  - Que una recepción de POOL cuente como consumida si el pool tuvo
//    consumos desde que ella llegó — los consumos apuntan al pool, no
//    a la recepción, así que mirar reception_id no alcanza.
//  - Que se valide el RESULTADO de mezclar los campos, no el parche:
//    la cadena de pesaje y "el propio no va a un pool" son cruzadas.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const LOT = 'cccccccc-0000-0000-0000-000000000001';
const SUP_MZ = 'sup-mz-0000';
const SUP_OWN = 'sup-own-0000';
const REC = 'rec-0001';

const update = loadHandler('cherry-receptions-update');
const asFinca = (b) => postEvent(b, { role: 'finca' });
const asAdmin = (b) => postEvent(b, { role: 'admin' });

function fixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [
      { id: SUP_MZ, name: 'Manzanares', kind: 'third_party', active: true },
      { id: SUP_OWN, name: 'El Vergel', kind: 'own', active: true },
    ],
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'InFermentation' }],
    cherry_receptions: [{
      id: REC, reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
      entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
      amount_paid_cop: 3900000, pool_key: null, notes: null,
      kg_scale_gross: null, sacks_count: null, tare_per_sack_kg: null,
      cherry_to_pulped_ratio: null, brix_pct: null, ph: null,
    }],
    lot_byproducts: [
      { id: 'b1', source_reception_id: REC, kg: 100, measurement: 'weighed',
        measured_stage: 'cereza', kind: 'floaters', separated_on: '2026-12-10' },
    ],
    lot_input_sources: [],
    lot_cost_snapshots: [],
    ...extra,
  });
}

test('editar: la finca corrige kg y precio de una recepción sin consumir', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await update(asFinca({
    id: REC, fields: { kg_gross: 1200, price_per_kg: 4000 },
  })));
  assert.equal(r.status, 200);
  assert.equal(Number(r.body.reception.kg_gross), 1200);
  assert.equal(Number(r.body.reception.price_per_kg), 4000);
  assert.equal(r.body.consumed, false);
  assert.equal(r.body.warning, null);
});

test('editar: la finca NO puede tocar una recepción ya consumida', async () => {
  setFake(fixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: REC, pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-11T10:00:00Z' },
    ],
  }));
  const r = parseRes(await update(asFinca({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'RECEPTION_CONSUMED');
  assert.match(r.body.error, /400 kg en 1 bache/);
  assert.match(r.body.error, /26-300/);
  assert.match(r.body.error, /Pídele a un admin/);
});

test('editar: un admin sí puede, y se le dice qué queda afectado', async () => {
  setFake(fixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: REC, pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-11T10:00:00Z' },
    ],
  }));
  const r = parseRes(await update(asAdmin({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 200);
  assert.equal(r.body.consumed, true);
  // El precio del consumo quedó congelado: no se recalcula.
  assert.match(r.body.warning, /CONGELADO/);
  assert.match(r.body.warning, /26-300/);
});

test('editar: avisa aparte si el bache ya tiene el costo cerrado', async () => {
  setFake(fixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: REC, pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-11T10:00:00Z' },
    ],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: LOT, voided_at: null }],
  }));
  const r = parseRes(await update(asAdmin({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 200);
  assert.match(r.body.warning, /costo cerrado/);
  assert.match(r.body.warning, /deshacer la salida en seco/);
});

test('editar: un snapshot ANULADO no cuenta como costo cerrado', async () => {
  setFake(fixture({
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: REC, pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-11T10:00:00Z' },
    ],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: LOT, voided_at: '2026-12-20T00:00:00Z' }],
  }));
  const r = parseRes(await update(asAdmin({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.body.warning, /costo cerrado/);
});

test('editar: una recepción de POOL cuenta como consumida por el pool', async () => {
  // Los consumos apuntan al pool, no a la recepción: mirar reception_id
  // diría "sin consumir" y dejaría editar algo que ya movió promedios.
  setFake(fixture({
    cherry_receptions: [{
      id: REC, reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
      entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
      amount_paid_cop: 3900000, pool_key: 'regional', notes: null,
      kg_scale_gross: null, sacks_count: null, tare_per_sack_kg: null,
      cherry_to_pulped_ratio: null, brix_pct: null, ph: null,
    }],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', drawn_at: '2026-12-12T10:00:00Z' },
    ],
  }));
  const r = parseRes(await update(asFinca({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'RECEPTION_CONSUMED');
});

test('editar: un consumo del pool ANTERIOR a la recepción no la bloquea', async () => {
  // Esa recepción todavía no existía cuando se consumió: no influyó en
  // ese promedio.
  setFake(fixture({
    cherry_receptions: [{
      id: REC, reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
      entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
      amount_paid_cop: 3900000, pool_key: 'regional', notes: null,
      kg_scale_gross: null, sacks_count: null, tare_per_sack_kg: null,
      cherry_to_pulped_ratio: null, brix_pct: null, ph: null,
    }],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: null, pool_key: 'regional', kg: 300,
        entry_stage: 'cereza', cost_basis: 'purchase_pool', drawn_at: '2026-12-05T10:00:00Z' },
    ],
  }));
  const r = parseRes(await update(asFinca({ id: REC, fields: { kg_gross: 1200 } })));
  assert.equal(r.status, 200);
});

test('editar: valida el RESULTADO de mezclar, no el parche', async () => {
  // Solo se manda kg_gross, pero la fila ya tiene cadena de pesaje:
  // el resultado tiene que seguir cuadrando.
  setFake(fixture({
    cherry_receptions: [{
      id: REC, reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
      entry_stage: 'cereza', kg_gross: 5059.10, price_per_kg: 3900, discount_pct: 0.048,
      amount_paid_cop: 18783426.48, pool_key: null, notes: null,
      kg_scale_gross: 5092, sacks_count: 94, tare_per_sack_kg: 0.35,
      cherry_to_pulped_ratio: 0.544, brix_pct: 16, ph: 5.31,
    }],
    lot_byproducts: [],
  }));
  const bad = parseRes(await update(asFinca({ id: REC, fields: { kg_gross: 5092 } })));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /5059\.10/);

  // Corrigiendo la balanza junto con los kg, sí pasa.
  const good = parseRes(await update(asFinca({
    id: REC, fields: { kg_gross: 5100, kg_scale_gross: 5132.90, sacks_count: 94, tare_per_sack_kg: 0.35 },
  })));
  assert.equal(good.status, 200);
  assert.equal(Number(good.body.reception.kg_gross), 5100);
});

test('editar: no se puede poner un pool a una recepción sin precio', async () => {
  setFake(fixture({
    cherry_receptions: [{
      id: REC, reception_code: 'REC-0003', supplier_id: SUP_OWN, received_date: '2026-12-10',
      entry_stage: 'cereza', kg_gross: 500, price_per_kg: null, discount_pct: 0,
      amount_paid_cop: null, pool_key: null, notes: null,
      kg_scale_gross: null, sacks_count: null, tare_per_sack_kg: null,
      cherry_to_pulped_ratio: null, brix_pct: null, ph: null,
    }],
    lot_byproducts: [],
  }));
  const r = parseRes(await update(asFinca({ id: REC, fields: { pool_key: 'regional' } })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /propio no va a un pool/);
});

test('editar: los flotes se cambian, y kg 0 los borra', async () => {
  const fake = fixture();
  setFake(fake);
  const up = parseRes(await update(asFinca({
    id: REC, byproduct: { kg: 150, measurement: 'estimated' },
  })));
  assert.equal(up.status, 200);
  assert.equal(Number(up.body.reception.byproducts[0].kg), 150);
  assert.equal(up.body.reception.byproducts[0].measurement, 'estimated');
  assert.equal(Number(up.body.reception.kg_net), 850);

  const del = parseRes(await update(asFinca({ id: REC, byproduct: { kg: 0 } })));
  assert.equal(del.status, 200);
  assert.equal(fake._db.lot_byproducts.length, 0);
});

test('editar: los flotes no pueden ser todo lo que llegó', async () => {
  setFake(fixture());
  const r = parseRes(await update(asFinca({ id: REC, byproduct: { kg: 1000, measurement: 'weighed' } })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /no quedaría café usable/);
});

test('editar: el proveedor y el código no se pueden cambiar', async () => {
  setFake(fixture());
  assert.equal(parseRes(await update(asAdmin({
    id: REC, fields: { supplier_id: SUP_OWN },
  }))).body.code, 'SUPPLIER_IMMUTABLE');
  assert.equal(parseRes(await update(asAdmin({
    id: REC, fields: { reception_code: 'OTRO' },
  }))).body.code, 'CODE_IMMUTABLE');
});

test('editar: valida id y recepción inexistente', async () => {
  setFake(fixture());
  assert.equal(parseRes(await update(asFinca({}))).body.code, 'ID_REQUIRED');
  assert.equal(parseRes(await update(asFinca({ id: 'no-existe', fields: {} }))).status, 404);
});

test('editar: un rol de Forest no puede', async () => {
  setFake(fixture());
  const r = await update(postEvent({ id: REC, fields: { kg_gross: 1200 } }, { role: 'forest' }));
  assert.equal(parseRes(r).status, 403);
});
