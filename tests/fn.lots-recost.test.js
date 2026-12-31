'use strict';

// Recostear baches que salieron en seco y perdieron su costo.
//
// Nace de un caso real: 36 baches quedaron con la materia en 1-9 kg
// porque el formulario guardaba solo el primer digito tecleado. Al
// corregir los kg hubo que anular sus snapshots — son inmutables — y
// sin esta ruta recostearlos exigia deshacer la salida en seco de
// cada uno.
//
// Lo critico: usar la MATERIA DECLARADA. El costeo retroactivo cobra
// todo como comprado a un precio digitado; estos son propios y se
// costean con T2. Confundirlos deja el costo mal otra vez.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const fn = loadHandler('lots-recost');
const LOT = {
  id: 'L1', bache_code: '26-635', status: 'Ready', kg_dried_output: 203,
  ready_date: '2026-12-04', is_blend: false, lot_kind: 'main',
  kg_input_initial: 630, lot_code: 'L635',
};

function fixture(extra = {}) {
  return createFakeSupabase({
    costing_parameters: [{ id: 'p1', effective_from: '2026-01-01',
      t1_per_kg_net: 252, t2_per_kg_own_net: 4428 }],
    production_lots: [LOT],
    lot_input_sources: [{ id: 's1', production_lot_id: 'L1', kg: 630,
      cost_basis: 'own', reception_id: null, pool_key: null,
      entry_stage: 'cereza', purchase_cost_per_kg: null }],
    lot_cost_snapshots: [],
    ...extra,
  });
}
async function call(body, seed, role = 'admin') {
  setFake(seed);
  return parseRes(await fn(postEvent(body, { role })));
}

test('el preview no escribe nada y avisa cuánta materia hay', async () => {
  const f = fixture();
  const r = await call({ bache_codes: ['26-635'] }, f);
  assert.equal(r.status, 200);
  assert.equal(r.body.preview, true);
  assert.equal(r.body.plan.length, 1);
  assert.equal(r.body.plan[0].kg_materia_declarada, 630);
  assert.equal(r.body.plan[0].sin_materia, false);
  assert.equal(f._db.lot_cost_snapshots.length, 0, 'sin confirm no escribe');
});

test('con confirm congela el costo usando la materia declarada', async () => {
  const f = fixture();
  const r = await call({ bache_codes: ['26-635'], confirm: true }, f);
  assert.equal(r.status, 200);
  assert.equal(r.body.done.length, 1, JSON.stringify(r.body.failed));
  const snap = f._db.lot_cost_snapshots[0];
  // 630 kg propios: T2 4.428 + T1 252 = 4.680 por kg de entrada
  assert.equal(Number(snap.t2_cost_cop), 630 * 4428);
  assert.equal(Number(snap.t1_cost_cop), 630 * 252);
  assert.equal(Number(snap.purchase_cost_cop), 0, 'es propio, no comprado');
  assert.equal(Number(snap.total_cost_cop), 630 * 4680);
});

test('la materia PROPIA cobra T2; la COMPRADA cobra su precio', async () => {
  // La distincion que el costeo retroactivo no hace.
  const f = fixture({
    lot_input_sources: [{ id: 's1', production_lot_id: 'L1', kg: 630,
      cost_basis: 'purchase_identified', reception_id: 'rec1', pool_key: null,
      entry_stage: 'cereza', purchase_cost_per_kg: 3900 }],
  });
  const r = await call({ bache_codes: ['26-635'], confirm: true }, f);
  assert.equal(r.body.done.length, 1, JSON.stringify(r.body.failed));
  const snap = f._db.lot_cost_snapshots[0];
  assert.equal(Number(snap.purchase_cost_cop), 630 * 3900);
  assert.equal(Number(snap.t2_cost_cop), 0, 'comprada no paga T2');
  assert.equal(Number(snap.t1_cost_cop), 630 * 252);
});

test('un bache que YA tiene costo vivo no se recostea', async () => {
  const f = fixture({
    lot_cost_snapshots: [{ id: 'c1', production_lot_id: 'L1',
      snapshot_date: '2026-12-04', kg_input_net_total: 6, kg_dried_output: 203,
      purchase_cost_cop: 0, t2_cost_cop: 26568, t1_cost_cop: 1512,
      t1_per_kg_net: 252, t2_per_kg_own_net: 4428, voided_at: null }],
  });
  const r = await call({ bache_codes: ['26-635'], confirm: true }, f);
  assert.equal(r.body.done.length, 0);
  assert.equal(r.body.failed.length, 1);
  assert.match(r.body.failed[0].por_que, /congelado|already/i);
  assert.equal(f._db.lot_cost_snapshots.length, 1, 'no duplica');
});

test('un bache ANULADO sí se puede recostear', async () => {
  const f = fixture({
    lot_cost_snapshots: [{ id: 'c1', production_lot_id: 'L1',
      snapshot_date: '2026-12-04', kg_input_net_total: 6, kg_dried_output: 203,
      purchase_cost_cop: 0, t2_cost_cop: 26568, t1_cost_cop: 1512,
      t1_per_kg_net: 252, t2_per_kg_own_net: 4428,
      voided_at: '2026-12-31T10:00:00Z', voided_reason: 'kg mal' }],
  });
  const r = await call({ bache_codes: ['26-635'], confirm: true }, f);
  assert.equal(r.body.done.length, 1, JSON.stringify(r.body.failed));
  assert.equal(f._db.lot_cost_snapshots.length, 2, 'el anulado se conserva');
  const vivo = f._db.lot_cost_snapshots.find((s) => !s.voided_at);
  assert.equal(Number(vivo.total_cost_cop), 630 * 4680);
});

test('un bache en proceso se salta, con el motivo', async () => {
  const f = fixture({
    production_lots: [{ ...LOT, status: 'Drying', kg_dried_output: null }],
  });
  const r = await call({ bache_codes: ['26-635'] }, f);
  assert.equal(r.body.plan.length, 0);
  assert.equal(r.body.skipped.length, 1);
  assert.match(r.body.skipped[0].por_que, /Drying/);
});

test('un bache SIN materia se marca en el preview', async () => {
  // Recostear sin materia da un costo de solo T1: justo el problema
  // que veniamos arrastrando. Se avisa antes de escribir.
  const f = fixture({ lot_input_sources: [] });
  const r = await call({ bache_codes: ['26-635'] }, f);
  assert.equal(r.body.plan[0].kg_materia_declarada, 0);
  assert.equal(r.body.plan[0].sin_materia, true);
});

test('un código que no existe se reporta, no revienta', async () => {
  const r = await call({ bache_codes: ['26-635', '26-NOEXISTE'] }, fixture());
  assert.equal(r.body.plan.length, 1);
  assert.deepEqual(r.body.skipped, [{ bache: '26-NOEXISTE', por_que: 'no existe' }]);
});

test('solo admin', async () => {
  const r = await call({ bache_codes: ['26-635'] }, fixture(), 'finca');
  assert.equal(r.status, 403);
});

test('sin códigos no hace nada', async () => {
  const r = await call({ bache_codes: [] }, fixture());
  assert.equal(r.status, 400);
});
