'use strict';

// Cuánto verde cabe en una asignación.
//
// El bug que esto corrige: con 668,57 kg pendientes la pantalla mostraba
// "669 kg", el operario escribía 669 y la base lo rechazaba porque el
// trigger compara sin tolerancia. El número que se muestra tiene que ser
// el que se puede escribir.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const MOD = pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'allocation.js')).href;

test('asignación: el tope es el menor de los dos límites', async () => {
  const { roomForAllocation } = await import(MOD);
  // Manda el pendiente del pedido.
  assert.equal(roomForAllocation({ orderRemaining: 500, lotRemaining: 900 }), 500);
  // Manda el verde del bache.
  assert.equal(roomForAllocation({ orderRemaining: 900, lotRemaining: 500 }), 500);
});

test('asignación: nunca se pasa por centavos de kg', async () => {
  const { roomForAllocation } = await import(MOD);
  // El caso real: 2.274 kg de cereza / 3.40 = 668.8235...
  const r = roomForAllocation({ orderRemaining: 10000, lotRemaining: 2274 / 3.4 });
  assert.equal(r, 668.82);
  // Lo que importa: el valor devuelto NO excede el límite real.
  assert.ok(r <= 2274 / 3.4, `${r} no puede pasar de ${2274 / 3.4}`);
});

test('asignación: no devuelve flotantes sucios', async () => {
  const { roomForAllocation } = await import(MOD);
  // String(900 - 231.43) da 668.5699999999999, que el input rechaza.
  const r = roomForAllocation({ orderRemaining: 10000, lotRemaining: 900, otherAllocations: 231.43 });
  assert.equal(r, 668.57);
  assert.equal(String(r), '668.57', 'tiene que poder ir directo al input');
});

test('asignación: descuenta lo ya escrito en las otras filas', async () => {
  const { roomForAllocation } = await import(MOD);
  assert.equal(roomForAllocation({
    orderRemaining: 1000, lotRemaining: 900, otherAllocations: 300,
  }), 600);
  // Si las otras filas ya se comieron todo, no queda nada.
  assert.equal(roomForAllocation({
    orderRemaining: 1000, lotRemaining: 900, otherAllocations: 900,
  }), 0);
  // Y si se pasaron, tampoco sale negativo.
  assert.equal(roomForAllocation({
    orderRemaining: 1000, lotRemaining: 900, otherAllocations: 1200,
  }), 0);
});

test('asignación: un pedido ya cubierto da 0, no un negativo', async () => {
  const { roomForAllocation } = await import(MOD);
  assert.equal(roomForAllocation({ orderRemaining: 0, lotRemaining: 900 }), 0);
  assert.equal(roomForAllocation({ orderRemaining: -50, lotRemaining: 900 }), 0);
});

test('asignación: valores inválidos dan 0, no NaN', async () => {
  const { roomForAllocation } = await import(MOD);
  for (const bad of [null, undefined, '', NaN, 'abc']) {
    assert.equal(roomForAllocation({ orderRemaining: bad, lotRemaining: 900 }), 0,
      `orderRemaining ${String(bad)}`);
    assert.equal(roomForAllocation({ orderRemaining: 900, lotRemaining: bad }), 0,
      `lotRemaining ${String(bad)}`);
  }
});

test('asignación: la suma de las otras filas ignora basura', async () => {
  const { sumOtherInputs } = await import(MOD);
  const inputs = new Map([
    ['a', { value: '100.5' }],
    ['b', { value: '' }],
    ['c', { value: 'abc' }],
    ['d', { value: '-5' }],
    ['e', { value: '200.25' }],
  ]);
  assert.equal(sumOtherInputs(inputs, 'z'), 300.75);
  assert.equal(sumOtherInputs(inputs, 'a'), 200.25);
});
