'use strict';

// Encontrar el pedido al que va un bache.
//
// Lo que estas pruebas protegen: que buscar encuentre lo que debe, y que
// no se pueda armar una selección que el trigger de la base vaya a
// rechazar por mezclar referencias en un mismo bache.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const MOD = pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'order-picker.js')).href;

const ORDERS = [
  { id: 'o1', order_code: 'FV-0042', reference_id: 'ref-bourbon',
    reference_name: 'Bourbon Rosado', client_name: 'Nordic Approach' },
  { id: 'o2', order_code: 'FV-0051', reference_id: 'ref-caturra',
    reference_name: 'Caturra Lote 3', client_name: 'Tim Wendelboe' },
  { id: 'o3', order_code: 'FV-0055', reference_id: 'ref-bourbon',
    reference_name: 'Bourbon Rosado', client_name: 'Café del Sur' },
];

test('buscar: por código, referencia y cliente', async () => {
  const { filterOrders } = await import(MOD);
  assert.deepEqual(filterOrders(ORDERS, '0051').map((o) => o.id), ['o2']);
  assert.deepEqual(filterOrders(ORDERS, 'bourbon').map((o) => o.id), ['o1', 'o3']);
  assert.deepEqual(filterOrders(ORDERS, 'wendelboe').map((o) => o.id), ['o2']);
});

test('buscar: sin acentos ni mayúsculas', async () => {
  const { filterOrders } = await import(MOD);
  // "Café del Sur" se tiene que encontrar escribiendo "cafe".
  assert.deepEqual(filterOrders(ORDERS, 'cafe').map((o) => o.id), ['o3']);
  assert.deepEqual(filterOrders(ORDERS, 'CAFÉ DEL SUR').map((o) => o.id), ['o3']);
});

test('buscar: varias palabras exigen todas, en cualquier campo', async () => {
  const { filterOrders } = await import(MOD);
  // "bourbon" está en la referencia, "sur" en el cliente.
  assert.deepEqual(filterOrders(ORDERS, 'bourbon sur').map((o) => o.id), ['o3']);
  assert.deepEqual(filterOrders(ORDERS, 'bourbon caturra'), []);
});

test('buscar: un término de una letra encuentra mucho, y está bien', async () => {
  const { filterOrders } = await import(MOD);
  // Es búsqueda por subcadena: "b" aparece en Bourbon y en Wendelboe.
  // Queda documentado para que nadie lo lea como un bug: con una letra
  // no hay cómo adivinar el campo, y la lista se sigue acotando al
  // escribir más.
  const r = filterOrders(ORDERS, 'b').map((o) => o.id);
  assert.deepEqual(r, ['o1', 'o2', 'o3']);
  assert.deepEqual(filterOrders(ORDERS, 'bo').map((o) => o.id), ['o1', 'o2', 'o3']);
  assert.deepEqual(filterOrders(ORDERS, 'bou').map((o) => o.id), ['o1', 'o3']);
});

test('buscar: vacío devuelve todo y no muta el original', async () => {
  const { filterOrders } = await import(MOD);
  for (const q of ['', '   ', null, undefined]) {
    assert.equal(filterOrders(ORDERS, q).length, 3, `query ${String(q)}`);
  }
  const out = filterOrders(ORDERS, '');
  out.push({ id: 'x' });
  assert.equal(ORDERS.length, 3, 'la lista original no se toca');
});

test('buscar: un pedido sin cliente o sin referencia no revienta', async () => {
  const { filterOrders } = await import(MOD);
  const flacos = [{ id: 'o9', order_code: 'FV-0099' }];
  assert.deepEqual(filterOrders(flacos, '0099').map((o) => o.id), ['o9']);
  assert.deepEqual(filterOrders(flacos, 'bourbon'), []);
});

test('referencia efectiva: la del bache manda si ya tiene', async () => {
  const { effectiveReferenceId } = await import(MOD);
  assert.equal(effectiveReferenceId({
    lotReferenceId: 'ref-caturra', orders: ORDERS,
    allocations: new Map([['o1', 100]]),
  }), 'ref-caturra');
});

test('referencia efectiva: la primera fila con kg especializa el bache', async () => {
  const { effectiveReferenceId } = await import(MOD);
  // Sin referencia y sin nada escrito: el bache sigue libre.
  assert.equal(effectiveReferenceId({
    orders: ORDERS, allocations: new Map([['o1', 0], ['o2', '']]),
  }), null);
  // Al escribir kg en el de Caturra, el bache queda en Caturra.
  assert.equal(effectiveReferenceId({
    orders: ORDERS, allocations: new Map([['o1', 0], ['o2', 500]]),
  }), 'ref-caturra');
});

test('referencia efectiva: sin asignaciones no inventa nada', async () => {
  const { effectiveReferenceId } = await import(MOD);
  assert.equal(effectiveReferenceId({ orders: ORDERS }), null);
  assert.equal(effectiveReferenceId({ orders: ORDERS, allocations: new Map() }), null);
});

test('asignable: libre mientras el bache no tenga referencia', async () => {
  const { orderAssignability } = await import(MOD);
  for (const o of ORDERS) {
    assert.equal(orderAssignability(o, { effectiveRefId: null }).assignable, true);
  }
});

test('asignable: con el bache especializado, las otras referencias se bloquean CON motivo', async () => {
  const { orderAssignability } = await import(MOD);
  const ctx = { effectiveRefId: 'ref-caturra', effectiveRefName: 'Caturra Lote 3' };

  const ok = orderAssignability(ORDERS[1], ctx);
  assert.equal(ok.assignable, true);
  assert.equal(ok.reason, null);

  const no = orderAssignability(ORDERS[0], ctx);
  assert.equal(no.assignable, false);
  // El motivo, no solo el bloqueo: sin él la pregunta es por qué no sale.
  assert.equal(no.reason, 'Este bache ya es Caturra Lote 3');
});

test('asignable: sin nombre de referencia el motivo sigue siendo legible', async () => {
  const { orderAssignability } = await import(MOD);
  const no = orderAssignability(ORDERS[0], { effectiveRefId: 'ref-caturra' });
  assert.equal(no.assignable, false);
  assert.match(no.reason, /otra referencia/);
});
