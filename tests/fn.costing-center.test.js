'use strict';

// El centro de costeo: todo lo sin costo, agrupado por POR QUÉ.
//
// Lo crítico es que cada bache caiga en UNA sola causa y en la
// correcta: el panel manda a la gente a hacer algo, y mandarla a
// "registrar materia" cuando lo que falta es la tarifa le hace
// perder la mañana.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const centro = loadHandler('costing-center');
const anular = loadHandler('lot-cost-snapshot-void');

const LOT = { lot_kind: 'main', is_blend: false, processing_stage: 'cereza' };
function db(extra = {}) {
  return createFakeSupabase({
    production_lots: [], lot_cost_snapshots: [], lot_input_sources: [],
    lot_blend_components: [],
    costing_parameters: [{ id: 'p1', effective_from: '2026-01-01' }],
    ...extra,
  });
}
async function get(seed, role = 'admin') {
  setFake(seed);
  return parseRes(await centro({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: {},
  }));
}
const causa = (body, clave) => body.causas.find((c) => c.clave === clave);

// ── Quién puede ─────────────────────────────────────────────────

test('solo admin: es la foto de lo que está sin valorar', async () => {
  for (const role of ['finca', 'forest']) {
    assert.equal((await get(db(), role)).status, 403, role);
  }
  assert.equal((await get(db())).status, 200);
});

// ── Cada bache en UNA causa, la correcta ────────────────────────

test('sin materia va a la causa 1', async () => {
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-738', status: 'Drying',
      kg_input_initial: 2538, start_date: '2026-12-24' }],
  }));
  assert.equal(causa(r.body, 'sin_materia').baches, 1);
  assert.equal(causa(r.body, 'materia_corta').baches, 0, 'no cae en dos');
});

test('materia corta va a la causa 2, con cuánto falta', async () => {
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-735', status: 'Drying',
      kg_input_initial: 135, start_date: '2026-12-24' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1 }],
  }));
  const c = causa(r.body, 'materia_corta');
  assert.equal(c.baches, 1);
  assert.equal(c.lotes[0].kg_faltantes, 134);
});

test('sin tarifa a su fecha va a la causa 3, no a "sin materia"', async () => {
  // Mandar a registrar materia cuando lo que falta es la tarifa le
  // hace perder la mañana a quien lo lea.
  const r = await get(db({
    costing_parameters: [{ id: 'p1', effective_from: '2027-06-01' }],
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-100', status: 'Ready',
      kg_input_initial: 1000, ready_date: '2026-11-01' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1000 }],
  }));
  assert.equal(causa(r.body, 'sin_tarifa').baches, 1);
  assert.equal(causa(r.body, 'sin_materia').baches, 0);
});

test('con todo en orden y ya seco, va a "listos sin costo"', async () => {
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-200', status: 'Ready',
      kg_input_initial: 1000, kg_dried_output: 230, ready_date: '2026-11-01' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1000 }],
  }));
  const c = causa(r.body, 'listo_sin_costo');
  assert.equal(c.baches, 1);
  assert.equal(c.kg_seco, 230);
});

test('en proceso y con todo en orden NO es un problema: no se lista', async () => {
  // Se costea solo al salir en seco. Ponerlo en la lista seria
  // pedirle al admin que atienda algo que no tiene que atender.
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-300', status: 'Drying',
      kg_input_initial: 1000, start_date: '2026-12-01' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1000 }],
  }));
  assert.equal(r.body.total_sin_costear, 0);
});

test('un bache YA costeado no aparece', async () => {
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-400', status: 'Ready',
      kg_input_initial: 1000, ready_date: '2026-11-01' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'a', voided_at: null }],
  }));
  assert.equal(r.body.total_sin_costear, 0);
});

test('un snapshot ANULADO devuelve el bache a la lista', async () => {
  const r = await get(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '26-400', status: 'Ready',
      kg_input_initial: 1000, ready_date: '2026-11-01' }],
    lot_input_sources: [{ id: 'i1', production_lot_id: 'a', kg: 1000 }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'a', voided_at: '2027-01-01T00:00:00Z' }],
  }));
  assert.equal(causa(r.body, 'listo_sin_costo').baches, 1);
});

// ── Las mezclas ─────────────────────────────────────────────────

test('una mezcla con componente sin costear queda BLOQUEADA', async () => {
  const r = await get(db({
    production_lots: [
      { ...LOT, id: 'comp', bache_code: '26-500', status: 'Ready', kg_input_initial: 500 },
      { ...LOT, id: 'mz', blend_code: 'MZ-001', is_blend: true, status: 'Ready',
        kg_dried_output: 300, ready_date: '2026-12-01' },
    ],
    lot_blend_components: [{ id: 'bc1', blend_lot_id: 'mz', source_lot_id: 'comp' }],
  }));
  const c = causa(r.body, 'mezcla_bloqueada');
  assert.equal(c.baches, 1);
  assert.equal(c.lotes[0].componentes_sin_costear, 1);
  assert.equal(c.accion, null, 'no se ofrece acción: primero el componente');
});

test('con sus componentes costeados, la mezcla SÍ se puede costear', async () => {
  const r = await get(db({
    production_lots: [
      { ...LOT, id: 'comp', bache_code: '26-500', status: 'Ready', kg_input_initial: 500 },
      { ...LOT, id: 'mz', blend_code: 'MZ-001', is_blend: true, status: 'Ready',
        kg_dried_output: 300, ready_date: '2026-12-01' },
    ],
    lot_blend_components: [{ id: 'bc1', blend_lot_id: 'mz', source_lot_id: 'comp' }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'comp', voided_at: null }],
  }));
  assert.equal(causa(r.body, 'mezcla_bloqueada').baches, 0);
  assert.equal(causa(r.body, 'listo_sin_costo').baches, 1);
});

test('una mezcla NO cae en "sin materia": se costea desde sus componentes', async () => {
  const r = await get(db({
    production_lots: [
      { ...LOT, id: 'comp', bache_code: '26-500', status: 'Ready', kg_input_initial: 500 },
      { ...LOT, id: 'mz', blend_code: 'MZ-001', is_blend: true, status: 'Ready',
        kg_dried_output: 300, ready_date: '2026-12-01' },
    ],
    lot_blend_components: [{ id: 'bc1', blend_lot_id: 'mz', source_lot_id: 'comp' }],
    lot_cost_snapshots: [{ id: 's1', production_lot_id: 'comp', voided_at: null }],
  }));
  assert.equal(causa(r.body, 'sin_materia').baches, 0);
});

// ── Anular un costo ─────────────────────────────────────────────

async function post(seed, body, role = 'admin') {
  setFake(seed);
  return parseRes(await anular(postEvent(body, { role })));
}

test('anular EXIGE un motivo de al menos 10 caracteres', async () => {
  // Anular un costo ya reportado sin decir por qué deja a quien lo
  // lea después sin forma de entenderlo.
  const seed = db({ lot_cost_snapshots: [{ id: 's1', production_lot_id: 'a', voided_at: null }] });
  assert.equal((await post(seed, { production_lot_id: 'a' })).status, 400);
  assert.equal((await post(seed, { production_lot_id: 'a', reason: 'porque' })).status, 400);
  const r = await post(seed, { production_lot_id: 'a', reason: 'Materia corregida, hay que recostear' });
  assert.equal(r.status, 200);
  assert.ok(r.body.snapshot.voided_at, 'queda marcado');
  assert.match(r.body.snapshot.voided_reason, /recostear/);
});

test('anular NO borra: el historial sigue ahí', async () => {
  const seed = db({ lot_cost_snapshots: [
    { id: 's1', production_lot_id: 'a', total_cost_cop: 1000, voided_at: null }] });
  await post(seed, { production_lot_id: 'a', reason: 'Materia corregida hoy mismo' });
  assert.equal(seed._db.lot_cost_snapshots.length, 1, 'la fila sigue');
  assert.equal(Number(seed._db.lot_cost_snapshots[0].total_cost_cop), 1000, 'con su costo');
});

test('anular dos veces avisa en vez de hacer de nuevo', async () => {
  const seed = db({ lot_cost_snapshots: [{ id: 's1', production_lot_id: 'a', voided_at: null }] });
  await post(seed, { production_lot_id: 'a', reason: 'Materia corregida hoy mismo' });
  const r = await post(seed, { production_lot_id: 'a', reason: 'Materia corregida hoy mismo' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'NO_LIVE_SNAPSHOT');
});

test('solo admin anula', async () => {
  const seed = db({ lot_cost_snapshots: [{ id: 's1', production_lot_id: 'a', voided_at: null }] });
  assert.equal((await post(seed, { production_lot_id: 'a', reason: 'x'.repeat(15) }, 'finca')).status, 403);
});

test('un bache EXCLUIDO no aparece en el centro de costeo', async () => {
  // Un registro de prueba sin materia salía como trabajo pendiente.
  const r = await get(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '26-738', status: 'Drying', kg_input_initial: 100 },
      { ...LOT, id: 'x', bache_code: '26-9999', status: 'Ready', kg_input_initial: 200,
        excluded_at: '2027-01-02T00:00:00Z', excluded_reason: 'Registro de prueba' },
    ],
  }));
  assert.equal(r.body.total_sin_costear, 1, 'solo el real');
  assert.equal(causa(r.body, 'sin_materia').lotes[0].code, '26-738');
});
