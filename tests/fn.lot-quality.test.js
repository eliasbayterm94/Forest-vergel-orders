'use strict';

// Los puntajes de catación: listar, guardar uno, guardar una tabla.
//
// Este dato decide un KPI de desempeño, así que lo crítico es QUIÉN
// puede escribirlo y que el masivo no acepte lo que el individual
// rechaza. El guardia de rol vive en el SERVIDOR: esconder el campo
// en la pantalla no impide que alguien llame al endpoint.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const uno = loadHandler('lot-quality-save');
const masivo = loadHandler('lot-quality-bulk-save');
const lista = loadHandler('lot-quality-list');

const HOY = new Date().toISOString().slice(0, 10);
const LOT = {
  status: 'Ready', is_blend: false, lot_kind: 'main', process_type: 'Natural',
  processing_stage: 'cereza', kg_dried_output: 280, final_humidity: 11,
  ready_date: '2026-11-18',
  // production_lots guarda reference_ID; el nombre viene embebido
  // desde coffee_references. El fake no resuelve embeds, asi que la
  // fila se siembra ya embebida, como la devuelve PostgREST.
  reference_id: 'r1', coffee_references: { id: 'r1', name: 'Caturra' },
};

function db(extra = {}) {
  return createFakeSupabase({
    production_lots: [
      { ...LOT, id: 'l1', bache_code: '26-701' },
      { ...LOT, id: 'l2', bache_code: '26-702' },
    ],
    lot_quality_scores: [],
    lot_partials: [],
    ...extra,
  });
}
async function post(fn, seed, body, role = 'forest') {
  setFake(seed);
  return parseRes(await fn(postEvent(body, { role })));
}
async function get(seed, query = {}, role = 'forest') {
  setFake(seed);
  return parseRes(await lista({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers,
    queryStringParameters: query,
  }));
}

// ── Quién puede escribir ────────────────────────────────────────

test('finca NO puede cargar el puntaje de forest, ni al revés', async () => {
  // El de Forest es el que cuenta para el KPI: si finca pudiera
  // escribirlo, el indicador lo calificaría el calificado.
  const a = await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: 87 }, 'finca');
  assert.equal(a.status, 403);
  assert.equal(a.body.code, 'WRONG_SOURCE_FOR_ROLE');

  const b = await post(uno, db(), { production_lot_id: 'l1', source: 'finca', score: 87 }, 'forest');
  assert.equal(b.status, 403);
});

test('cada quien carga el suyo, y admin puede con los dos', async () => {
  assert.equal((await post(uno, db(), { production_lot_id: 'l1', source: 'finca', score: 86 }, 'finca')).status, 200);
  assert.equal((await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: 87 }, 'forest')).status, 200);
  assert.equal((await post(uno, db(), { production_lot_id: 'l1', source: 'finca', score: 86 }, 'admin')).status, 200);
  assert.equal((await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: 87 }, 'admin')).status, 200);
});

test('el masivo aplica el MISMO guardia de rol que el individual', async () => {
  // Con la regla escrita dos veces, la primera correccion deja una
  // de las dos aceptando lo que la otra rechaza.
  const r = await post(masivo, db(), {
    scores: [{ production_lot_id: 'l1', source: 'forest', score: 87 }],
  }, 'finca');
  assert.equal(r.status, 400);
  assert.equal(r.body.errores[0].code, 'WRONG_SOURCE_FOR_ROLE');
});

// ── Validación ──────────────────────────────────────────────────

test('un puntaje fuera de 0 a 100 se rechaza', async () => {
  for (const s of [-1, 101, 'ochenta']) {
    const r = await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: s });
    assert.equal(r.status, 400, `score ${s}`);
  }
});

test('una celda VACIA no vale cero: se rechaza', async () => {
  // Number(null) y Number('') son CERO, y cero es un puntaje valido.
  // Sin guardia, lo que el catador dejo en blanco se guarda como 0
  // puntos — cafe pesimo, no "sin catar". En una tabla de carga
  // masiva las celdas en blanco son la norma.
  for (const s of [null, undefined, '']) {
    const r = await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: s });
    assert.equal(r.status, 400, `score ${JSON.stringify(s)}`);
    assert.equal(r.body.code, 'SCORE_REQUIRED');
  }
  // pero un CERO de verdad, escrito a proposito, si entra
  const ok0 = await post(uno, db(), { production_lot_id: 'l1', source: 'forest', score: 0 });
  assert.equal(ok0.status, 200);
  assert.equal(Number(ok0.body.score.score), 0);
});

test('el masivo tampoco deja pasar celdas vacias', async () => {
  const seed = db();
  const r = await post(masivo, seed, {
    scores: [
      { production_lot_id: 'l1', source: 'forest', score: 87 },
      { production_lot_id: 'l2', source: 'forest', score: '' },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.errores[0].code, 'SCORE_REQUIRED');
  assert.equal(seed._db.lot_quality_scores.length, 0);
});

test('una catación con fecha FUTURA se rechaza', async () => {
  // Nadie cata mañana: es un dedazo, y la fecha sustenta el KPI del
  // trimestre — una de enero metida en diciembre mueve dos cierres.
  const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const r = await post(uno, db(), {
    production_lot_id: 'l1', source: 'forest', score: 87, cupped_on: manana,
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'FUTURE_DATE');
});

test('guardar dos veces el mismo bache ACTUALIZA, no duplica', async () => {
  const seed = db();
  await post(uno, seed, { production_lot_id: 'l1', source: 'forest', score: 86 });
  const r = await post(uno, seed, { production_lot_id: 'l1', source: 'forest', score: 88 });
  assert.equal(r.status, 200);
  assert.equal(Number(r.body.score.score), 88);
  assert.equal(seed._db.lot_quality_scores.length, 1, 'una sola fila');
});

// ── El masivo ───────────────────────────────────────────────────

test('el masivo guarda varias de una', async () => {
  const seed = db();
  const r = await post(masivo, seed, {
    scores: [
      { production_lot_id: 'l1', source: 'forest', score: 87.5 },
      { production_lot_id: 'l2', source: 'forest', score: 86 },
    ],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.guardados, 2);
  assert.equal(r.body.creados, 2);
  assert.equal(seed._db.lot_quality_scores.length, 2);
});

test('si UNA fila esta mal, NO se guarda NINGUNA', async () => {
  // Con 40 filas y un dedazo en la tercera, guardar las dos primeras
  // y frenar deja al usuario sin saber que quedo: tendria que
  // revisar fila por fila.
  const seed = db();
  const r = await post(masivo, seed, {
    scores: [
      { production_lot_id: 'l1', source: 'forest', score: 87 },
      { production_lot_id: 'l2', source: 'forest', score: 999 },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'VALIDATION_FAILED');
  assert.equal(r.body.errores.length, 1);
  assert.equal(r.body.errores[0].indice, 1, 'dice CUAL fila');
  assert.equal(seed._db.lot_quality_scores.length, 0, 'nada se guardo');
});

test('dos filas para el mismo bache y fuente se rechazan', async () => {
  // Se pisarian entre si y el usuario no sabria cual quedo.
  const r = await post(masivo, db(), {
    scores: [
      { production_lot_id: 'l1', source: 'forest', score: 87 },
      { production_lot_id: 'l1', source: 'forest', score: 88 },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.errores[0].code, 'DUPLICATE_ROW');
});

test('el mismo bache con fuentes distintas SI va junto', async () => {
  const seed = db();
  const r = await post(masivo, seed, {
    scores: [
      { production_lot_id: 'l1', source: 'finca', score: 86 },
      { production_lot_id: 'l1', source: 'forest', score: 87 },
    ],
  }, 'admin');
  assert.equal(r.status, 200);
  assert.equal(r.body.guardados, 2);
});

test('una lista vacia o enorme se rechaza', async () => {
  assert.equal((await post(masivo, db(), { scores: [] })).status, 400);
  assert.equal((await post(masivo, db(), { scores: 'no' })).status, 400);
  const muchas = Array.from({ length: 201 }, (_, i) => ({
    production_lot_id: `x${i}`, source: 'forest', score: 87 }));
  const r = await post(masivo, db(), { scores: muchas });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'TOO_MANY');
});

test('el masivo ACTUALIZA los que ya tenian puntaje', async () => {
  const seed = db();
  await post(uno, seed, { production_lot_id: 'l1', source: 'forest', score: 80 });
  const r = await post(masivo, seed, {
    scores: [
      { production_lot_id: 'l1', source: 'forest', score: 88 },
      { production_lot_id: 'l2', source: 'forest', score: 86 },
    ],
  });
  assert.equal(r.body.creados, 1);
  assert.equal(r.body.actualizados, 1);
  assert.equal(seed._db.lot_quality_scores.length, 2);
});

// ── El listado ──────────────────────────────────────────────────

test('el listado trae los baches con los dos puntajes', async () => {
  const seed = db();
  await post(uno, seed, { production_lot_id: 'l1', source: 'forest', score: 87.5 });
  const r = await get(seed);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  const f = r.body.baches.find((b) => b.bache_code === '26-701');
  assert.equal(f.forest.score, 87.5);
  assert.equal(f.finca, null, 'lo que no hay es null, no cero');
  assert.equal(r.body.sin_forest, 1);
});

test('pending deja solo lo que le falta a QUIEN pregunta', async () => {
  const seed = db();
  await post(uno, seed, { production_lot_id: 'l1', source: 'forest', score: 87 });
  // forest ya cargo l1: le falta l2
  const f = await get(seed, { pending: '1' }, 'forest');
  assert.deepEqual(f.body.baches.map((b) => b.bache_code), ['26-702']);
  // finca no cargo ninguno: le faltan los dos
  const v = await get(seed, { pending: '1' }, 'finca');
  assert.equal(v.body.baches.length, 2);
});

test('el listado se puede buscar por codigo o referencia', async () => {
  const seed = db();
  assert.equal((await get(seed, { q: '701' })).body.total, 1);
  assert.equal((await get(seed, { q: 'caturra' })).body.total, 2, 'busca tambien por referencia');
  assert.equal((await get(seed, { q: 'nada' })).body.total, 0);
});

test('un rango de fechas al reves se rechaza', async () => {
  const r = await get(db(), { from: '2026-12-01', to: '2026-01-01' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'INVALID_RANGE');
});

test('el listado reporta los KG que faltan por catar, no solo cuantos', async () => {
  // "12 baches sin catar" no dice si son 200 kg o 20 toneladas.
  const r = await get(db());
  assert.equal(r.body.kg_sin_forest, 560);
});

// ── Variedad, origen y estado ───────────────────────────────────

test('trae las variedades del bache, que pueden ser varias', async () => {
  const seed = db({
    production_lots: [{ ...LOT, id: 'l1', bache_code: '26-701',
      production_lot_varieties: [
        { coffee_varieties: { id: 'v1', name: 'Caturra' } },
        { coffee_varieties: { id: 'v2', name: 'Gesha' } },
      ] }],
  });
  const r = await get(seed);
  assert.deepEqual(r.body.baches[0].varieties, ['Caturra', 'Gesha']);
});

test('un bache sin variedades devuelve lista vacía, no null', async () => {
  // Una lista vacía se recorre; un null revienta el .join() del
  // cliente en la primera fila sin variedad.
  const r = await get(db());
  assert.deepEqual(r.body.baches[0].varieties, []);
});

test('el origen sale de la materia: propio, proveedor o pool', async () => {
  const seed = db({
    production_lots: [
      { ...LOT, id: 'l1', bache_code: '26-701' },
      { ...LOT, id: 'l2', bache_code: '26-702' },
    ],
    lot_input_sources: [
      { id: 'i1', production_lot_id: 'l1', cost_basis: 'own' },
      { id: 'i2', production_lot_id: 'l2', cost_basis: 'purchase_identified', reception_id: 'r1' },
    ],
    cherry_receptions: [{ id: 'r1', suppliers: { id: 's1', name: 'Manzanares' } }],
  });
  const r = await get(seed);
  const por = Object.fromEntries(r.body.baches.map((b) => [b.bache_code, b.origen]));
  assert.deepEqual(por['26-701'], ['Propio']);
  assert.deepEqual(por['26-702'], ['Manzanares']);
});

test('un bache MIXTO lista todos sus orígenes, no solo el primero', async () => {
  // Decir solo el primero seria afirmar algo falso del resto del
  // cafe de ese bache.
  const seed = db({
    production_lots: [{ ...LOT, id: 'l1', bache_code: '26-701' }],
    lot_input_sources: [
      { id: 'i1', production_lot_id: 'l1', cost_basis: 'own' },
      { id: 'i2', production_lot_id: 'l1', cost_basis: 'purchase_pool', pool_key: 'regional' },
    ],
  });
  const r = await get(seed);
  assert.deepEqual(r.body.baches[0].origen, ['Pool regional', 'Propio']);
});

test('dice si el bache ya salió de bodega', async () => {
  const seed = db({
    production_lots: [
      { ...LOT, id: 'l1', bache_code: '26-701' },
      { ...LOT, id: 'l2', bache_code: '26-702' },
    ],
    shipment_lots: [
      { id: 'sl1', production_lot_id: 'l2', shipments: { status: 'confirmed' } },
    ],
  });
  const r = await get(seed);
  const por = Object.fromEntries(r.body.baches.map((b) => [b.bache_code, b.despachado]));
  assert.equal(por['26-701'], false, 'sigue en bodega');
  assert.equal(por['26-702'], true, 'ya salió');
});

test('un envío sin confirmar NO cuenta como despachado', async () => {
  const seed = db({
    production_lots: [{ ...LOT, id: 'l1', bache_code: '26-701' }],
    shipment_lots: [{ id: 'sl1', production_lot_id: 'l1', shipments: { status: 'draft' } }],
  });
  const r = await get(seed);
  assert.equal(r.body.baches[0].despachado, false);
});
