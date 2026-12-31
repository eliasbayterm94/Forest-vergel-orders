'use strict';

// El escape del CSV.
//
// Importa porque un valor con coma o salto de línea parte la fila y
// corre todas las columnas de ahí en adelante, sin que nada falle: el
// archivo abre bien y los datos quedan movidos.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { csvEscape, csvText } = require('../public/js/ui/csv.js');

test('un valor con coma se encierra en comillas', () => {
  assert.equal(csvEscape('Geisha, Papayo'), '"Geisha, Papayo"');
});

test('una comilla dentro del valor se duplica', () => {
  assert.equal(csvEscape('lote "A"'), '"lote ""A"""');
});

test('un salto de línea no parte la fila', () => {
  assert.equal(csvEscape('nota\ncon salto'), '"nota\ncon salto"');
});

test('el punto y coma también se escapa', () => {
  // Excel en español usa ; como separador segun la configuracion
  // regional, asi que un ; suelto puede partir la fila igual que una coma.
  assert.equal(csvEscape('a;b'), '"a;b"');
});

test('null y undefined salen vacíos, no como el texto "null"', () => {
  assert.equal(csvEscape(null), '');
  assert.equal(csvEscape(undefined), '');
});

test('el cero sale como 0, no vacío', () => {
  // Un 0 es un dato: "se conto cero". Vacio es "no hay dato".
  assert.equal(csvEscape(0), '0');
});

test('csvText arma encabezado y filas', () => {
  const out = csvText(['bache', 'kg'], [['26-476', 200], ['26-477', 180]]);
  assert.equal(out, 'bache,kg\n26-476,200\n26-477,180');
});

test('una nota con coma no corre las columnas', () => {
  const out = csvText(['bache', 'notas', 'kg'],
    [['26-635', 'Menos 4 kilos, saldo 199 kg', 203]]);
  assert.equal(out.split('\n')[1],
    '26-635,"Menos 4 kilos, saldo 199 kg",203');
});
