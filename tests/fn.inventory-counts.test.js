'use strict';

// El conteo físico: un documento con estados, no una columna de
// ajuste. Finca captura, admin decide línea por línea y aprueba el
// global.
//
// Lo que estas pruebas cuidan es el control, no el CRUD: que sin
// contar no se confunda con cero, que la cifra del sistema se
// congele al cerrar y no al pesar, y que aprobar no sea un sello de
// goma sobre diferencias que nadie miró.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const lista   = loadHandler('inventory-counts-list');
const abrir   = loadHandler('inventory-count-open');
const guardar = loadHandler('inventory-count-lines-save');
const cerrar  = loadHandler('inventory-count-close');
const decidir = loadHandler('inventory-count-decide');
const aprobar = loadHandler('inventory-count-approve');

const LOT = (id, code, dried) => ({
  id, bache_code: code, lot_code: code, process_type: 'Natural',
  status: 'Ready', lot_kind: 'main', kg_dried_output: dried,
  updated_at: '2026-12-01T00:00:00Z', warehouse_location: 'Punto Final',
});

function db(extra = {}) {
  return createFakeSupabase({
    production_lots: [LOT('l1', '26-100', 130), LOT('l2', '26-200', 480)],
    inventory_counts: [], inventory_count_lines: [],
    lot_blend_components: [], shipment_lots: [], lot_partials: [],
    ...extra,
  });
}
const get = async (seed, q = {}, role = 'admin') => {
  setFake(seed);
  return parseRes(await lista({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: q,
  }));
};
const post = async (fn, seed, body, role = 'admin') => {
  setFake(seed);
  return parseRes(await fn(postEvent(body, { role })));
};

// ── Abrir ───────────────────────────────────────────────────────

test('abrir crea una línea por bache CON café, vacía', async () => {
  // Sin contar no es cero: las líneas nacen sin valor.
  const seed = db();
  const r = await post(abrir, seed, { count_date: '2026-12-28' });
  assert.equal(r.status, 201);
  assert.equal(r.body.lineas, 2);
  assert.equal(seed._db.inventory_count_lines.length, 2);
  assert.equal(seed._db.inventory_count_lines[0].kg_counted, undefined,
    'nace sin contar, no en cero');
});

test('un bache sin café en bodega NO entra al conteo', async () => {
  // Pedirle a alguien que pese un bache que ya se fue entero a una
  // mezcla es mandarlo a buscar algo que no está.
  const seed = db({
    lot_blend_components: [{ id: 'b1', source_lot_id: 'l1', kg_dried_used: 130 }],
  });
  const r = await post(abrir, seed, { count_date: '2026-12-28' });
  assert.equal(r.body.lineas, 1, 'solo el que tiene café');
});

test('no se pueden abrir dos conteos a la vez', async () => {
  // Dos conteos abiertos son dos verdades, y quien pesa no sabría en
  // cuál escribir.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const r = await post(abrir, seed, { count_date: '2026-12-29' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'COUNT_ALREADY_OPEN');
});

test('solo admin abre un conteo', async () => {
  assert.equal((await post(abrir, db(), { count_date: '2026-12-28' }, 'finca')).status, 403);
});

// ── Capturar ────────────────────────────────────────────────────

test('finca guarda lo pesado, y puede hacerlo por tandas', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  const r = await post(guardar, seed,
    { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] }, 'finca');
  assert.equal(r.status, 200);
  assert.equal(Number(seed._db.inventory_count_lines[0].kg_counted), 70);
  assert.ok(seed._db.inventory_count_lines[0].counted_at, 'queda la hora');
});

test('un peso inválido no guarda NADA de la tanda', async () => {
  // Guardar la mitad deja a quien cuenta sin saber qué quedó.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  const r = await post(guardar, seed, { count_id: l[0].count_id, lines: [
    { line_id: l[0].id, kg_counted: 70 },
    { line_id: l[1].id, kg_counted: 'setenta' },
  ]}, 'finca');
  assert.equal(r.status, 400);
  assert.equal(seed._db.inventory_count_lines[0].kg_counted, undefined, 'ni la válida');
});

test('borrar lo capturado devuelve la línea a "sin contar", no a cero', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: null }] });
  assert.equal(seed._db.inventory_count_lines[0].kg_counted, null);
});

// ── Cerrar ──────────────────────────────────────────────────────

test('cerrar congela la cifra del sistema de cada línea', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const cid = seed._db.inventory_count_lines[0].count_id;
  const r = await post(cerrar, seed, { count_id: cid });
  assert.equal(r.status, 200);
  assert.equal(r.body.congeladas, 2);
  assert.equal(Number(seed._db.inventory_count_lines[0].kg_system), 130);
  assert.equal(seed._db.inventory_counts[0].status, 'closed');
});

test('un bache que se movió durante el conteo queda marcado', async () => {
  // Esa diferencia tiene explicación y no es pérdida.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  seed._db.production_lots[0].updated_at = '2099-01-01T00:00:00Z';
  const cid = seed._db.inventory_count_lines[0].count_id;
  const r = await post(cerrar, seed, { count_id: cid });
  assert.equal(r.body.movidos_durante_el_conteo, 1);
  assert.equal(seed._db.inventory_count_lines[0].moved_during_count, true);
});

test('después de cerrar no se puede editar lo pesado', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(cerrar, seed, { count_id: l[0].count_id });
  const r = await post(guardar, seed,
    { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 999 }] }, 'finca');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'COUNT_NOT_OPEN');
});

// ── Decidir ─────────────────────────────────────────────────────

test('ajustar exige motivo; dejar así no', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(cerrar, seed, { count_id: l[0].count_id });

  const malo = await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'adjust', reason: 'corto' }] });
  assert.equal(malo.status, 400);

  const bueno = await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'keep' }] });
  assert.equal(bueno.status, 200);
});

test('no se decide sobre un conteo todavía abierto', async () => {
  // Las diferencias aún no existen: se calculan al cerrar.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  const r = await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'keep' }] });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'COUNT_STILL_OPEN');
});

test('solo admin decide', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(cerrar, seed, { count_id: l[0].count_id });
  assert.equal((await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'keep' }] }, 'finca')).status, 403);
});

// ── Aprobar ─────────────────────────────────────────────────────

test('no se aprueba con diferencias sin decidir', async () => {
  // Aprobarlas sin mirar las convierte en un dato que nadie vio.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(cerrar, seed, { count_id: l[0].count_id });

  const r = await post(aprobar, seed, { count_id: l[0].count_id });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'PENDING_DECISIONS');
  assert.match(r.body.error, /26-100/, 'dice cuál');
});

test('no se aprueba si un ajuste marcado NO se aplicó', async () => {
  // Un conteo aprobado sin que sus ajustes entraran es un acta que
  // dice una cosa y un inventario que dice otra.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(cerrar, seed, { count_id: l[0].count_id });
  await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'adjust', reason: 'Conteo físico de cierre' }] });

  const r = await post(aprobar, seed, { count_id: l[0].count_id });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'ADJUSTMENTS_NOT_APPLIED');
});

test('con el ajuste YA aplicado, aprueba y sella', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(cerrar, seed, { count_id: l[0].count_id });
  await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'adjust', reason: 'Conteo físico de cierre' }] });
  // El ajuste lo hace production-lots-adjust-dried, que ya existe.
  seed._db.production_lots[0].kg_dried_output = 70;

  const r = await post(aprobar, seed, { count_id: l[0].count_id });
  assert.equal(r.status, 200);
  assert.equal(r.body.ajustados, 1);
  assert.equal(seed._db.inventory_counts[0].status, 'approved');
  assert.ok(seed._db.inventory_counts[0].approved_at);
});

test('aprobar NO borra la diferencia: el conteo la guarda', async () => {
  // Si el ajuste hiciera desaparecer el faltante, el control no
  // serviría para nada.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(cerrar, seed, { count_id: l[0].count_id });
  await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'adjust', reason: 'Conteo físico de cierre' }] });
  seed._db.production_lots[0].kg_dried_output = 70;
  await post(aprobar, seed, { count_id: l[0].count_id });

  const linea = seed._db.inventory_count_lines[0];
  assert.equal(Number(linea.kg_system), 130, 'lo que decía el sistema sigue ahí');
  assert.equal(Number(linea.kg_counted), 70, 'y lo que se contó');
  assert.ok(linea.adjusted_at);
});

test('un conteo aprobado no se vuelve a aprobar ni a decidir', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(cerrar, seed, { count_id: l[0].count_id });
  await post(aprobar, seed, { count_id: l[0].count_id });

  assert.equal((await post(aprobar, seed, { count_id: l[0].count_id })).status, 409);
  const d = await post(decidir, seed, { count_id: l[0].count_id,
    decisions: [{ line_id: l[0].id, decision: 'keep' }] });
  assert.equal(d.body.code, 'COUNT_APPROVED');
});

// ── El listado ──────────────────────────────────────────────────

test('el resumen no cuenta lo no pesado como faltante', async () => {
  // 29 baches sin pesar no son 29 baches vacíos.
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 130 }] });

  const r = await get(seed, { id: l[0].count_id });
  assert.equal(r.body.resumen.contadas, 1);
  assert.equal(r.body.resumen.sin_contar, 1);
  assert.equal(r.body.resumen.cuadran, 1);
  assert.equal(r.body.resumen.kg_diferencia, 0, 'el no contado no suma faltante');
});

test('cerrado, el listado manda la cifra CONGELADA y no la de hoy', async () => {
  const seed = db();
  await post(abrir, seed, { count_date: '2026-12-28' });
  const l = seed._db.inventory_count_lines;
  await post(guardar, seed, { count_id: l[0].count_id, lines: [{ line_id: l[0].id, kg_counted: 70 }] });
  await post(cerrar, seed, { count_id: l[0].count_id });
  // El bache se mueve DESPUÉS de cerrar.
  seed._db.production_lots[0].kg_dried_output = 5;

  const r = await get(seed, { id: l[0].count_id });
  const fila = r.body.lines.find((f) => f.code === '26-100');
  assert.equal(fila.kg_system, 130, 'la congelada, no los 5 de hoy');
  assert.equal(fila.diferencia, -60);
});
