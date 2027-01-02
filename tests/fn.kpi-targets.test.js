'use strict';

// Las metas mensuales: lo que define CONTRA QUÉ se mide todo lo
// demás. Una meta mal guardada no se nota: el tablero sigue pintando
// porcentajes, solo que contra el número equivocado.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const save = loadHandler('kpi-targets-save');
const list = loadHandler('kpi-targets-list');

function db(extra = {}) {
  return createFakeSupabase({ monthly_kpi_targets: [], ...extra });
}
async function post(seed, body, role = 'admin') {
  setFake(seed);
  return parseRes(await save(postEvent(body, { role })));
}
async function get(seed, query = {}, role = 'admin') {
  setFake(seed);
  return parseRes(await list({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers,
    queryStringParameters: query,
  }));
}

// ── Quién puede ─────────────────────────────────────────────────

test('solo admin guarda metas; todos pueden verlas', async () => {
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 1 }] }, 'finca')).status, 403);
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 1 }] }, 'forest')).status, 403);
  assert.equal((await get(db(), {}, 'finca')).status, 200);
});

// ── Lo que NO se puede perder por descuido ──────────────────────

test('un mes sin valores se SALTA, no borra lo ya cargado', async () => {
  const seed = db();
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 110000, rotation_days: 40 }] });
  // ahora se manda el mes 1 sin nada, y el mes 2 con algo
  await post(seed, { year: 2027, targets: [{ month: 1 }, { month: 2, kg_cherry_equivalent: 120000 }] });
  const r = await get(seed, { year: '2027' });
  const m1 = r.body.targets.find((t) => t.month === 1);
  assert.equal(Number(m1.kg_cherry_equivalent), 110000, 'el mes 1 sigue ahí');
  assert.equal(Number(m1.rotation_days), 40);
});

test('para BORRAR una meta hay que mandar null explícito', async () => {
  const seed = db();
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 110000 }] });
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: null }] });
  const r = await get(seed, { year: '2027' });
  assert.equal(r.body.targets.find((t) => t.month === 1).kg_cherry_equivalent, null);
});

test('un dedazo AVISA, no se ignora en silencio', async () => {
  // Antes "300.00O" (con letra O) se saltaba sin decir nada y el
  // usuario creía haber guardado una meta que nunca entró.
  const r = await post(db(), { year: 2027, targets: [{ month: 3, kg_cherry_equivalent: '300.00O' }] });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'NOT_A_NUMBER');
  assert.match(r.body.error, /mes 3/, 'dice cuál mes');
});

// ── Validación ──────────────────────────────────────────────────

test('kg negativos y días en cero se rechazan', async () => {
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: -5 }] })).status, 400);
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 1, rotation_days: 0 }] })).status, 400);
});

test('un mes fuera de 1 a 12 se rechaza', async () => {
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 13, kg_cherry_equivalent: 1 }] })).status, 400);
  assert.equal((await post(db(), { year: 2027, targets: [{ month: 0, kg_cherry_equivalent: 1 }] })).status, 400);
});

// ── La producción cargada a mano ────────────────────────────────

test('la producción a mano EXIGE un motivo', async () => {
  // Va a sustentar una conversación de desempeño: sin motivo nadie
  // sabe quién la puso ni de dónde salió.
  const sin = await post(db(), { year: 2027, targets: [{ month: 1, kg_manual_override: 82681 }] });
  assert.equal(sin.status, 400);
  assert.equal(sin.body.code, 'REASON_REQUIRED');

  const corto = await post(db(), {
    year: 2027, targets: [{ month: 1, kg_manual_override: 82681, manual_reason: 'porque' }] });
  assert.equal(corto.status, 400, 'menos de 10 caracteres no sirve');

  const ok = await post(db(), {
    year: 2027, targets: [{ month: 1, kg_manual_override: 82681,
                            manual_reason: 'Producción real del mes, el sistema no la tiene' }] });
  assert.equal(ok.status, 200);
});

test('quitar la cifra a mano quita tambien su motivo', async () => {
  // Un motivo huérfano dice que hay una cifra a mano donde ya no la
  // hay: el tablero mostraría "cargado a mano" sobre un calculado.
  const seed = db();
  await post(seed, { year: 2027, targets: [{ month: 1, kg_manual_override: 82681,
    manual_reason: 'Producción real del mes de enero' }] });
  await post(seed, { year: 2027, targets: [{ month: 1, kg_manual_override: null }] });
  const r = await get(seed, { year: '2027' });
  const m1 = r.body.targets.find((t) => t.month === 1);
  assert.equal(m1.kg_manual_override, null);
  assert.equal(m1.manual_reason, null, 'el motivo se va con la cifra');
});

test('el listado devuelve la produccion a mano, no solo la meta', async () => {
  const seed = db();
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 110000,
    rotation_days: 40, kg_manual_override: 82681, manual_reason: 'Producción real de enero' }] });
  const r = await get(seed, { year: '2027' });
  const m1 = r.body.targets.find((t) => t.month === 1);
  assert.equal(Number(m1.kg_cherry_equivalent), 110000);
  assert.equal(Number(m1.kg_manual_override), 82681);
  assert.match(m1.manual_reason, /enero/);
});

test('guardar los doce meses de una', async () => {
  const seed = db();
  const targets = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1, kg_cherry_equivalent: 100000 + i, rotation_days: 30 }));
  const r = await post(seed, { year: 2027, targets });
  assert.equal(r.status, 200);
  assert.equal(r.body.saved.length, 12);
  assert.equal((await get(seed, { year: '2027' })).body.targets.length, 12);
});

test('guardar dos veces el mismo mes ACTUALIZA, no duplica', async () => {
  const seed = db();
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 100 }] });
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 200 }] });
  const r = await get(seed, { year: '2027' });
  assert.equal(r.body.targets.length, 1);
  assert.equal(Number(r.body.targets[0].kg_cherry_equivalent), 200);
});

test('el listado filtra por año', async () => {
  const seed = db();
  await post(seed, { year: 2026, targets: [{ month: 1, kg_cherry_equivalent: 1 }] });
  await post(seed, { year: 2027, targets: [{ month: 1, kg_cherry_equivalent: 2 }] });
  assert.equal((await get(seed, { year: '2027' })).body.targets.length, 1);
  assert.equal((await get(seed, {})).body.targets.length, 2);
});
