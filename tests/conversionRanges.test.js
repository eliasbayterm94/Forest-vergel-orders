'use strict';

// El factor de conversión contra su rango normal.
//
// Lo que importa: que el rango dependa de la ETAPA de entrada. Un
// bache que entra en seco da ~1x y uno en cereza ~3,5x; compararlos
// contra el mismo rango pintaria de rojo baches perfectos, y una
// alerta que se equivoca se deja de mirar.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { conversionVerdict, conversionHint, CONVERSION_RANGES } =
  require('../public/js/conversion-ranges.js');

test('Natural en cereza: 3,59 es la mediana, esta OK', () => {
  assert.equal(conversionVerdict(3.59, 'Natural', 'cereza').estado, 'ok');
});

test('Honey pide MAS cereza por kilo seco que Natural', () => {
  // El Natural seca la cereza entera y retiene mas masa.
  const nat = CONVERSION_RANGES['Natural|cereza'];
  const hon = CONVERSION_RANGES['Honey|cereza'];
  assert.ok(hon[0] > nat[0], 'el minimo de Honey debe ser mayor');
  assert.ok(hon[1] > nat[1], 'el maximo de Honey debe ser mayor');
});

test('5,06 esta OK en Honey pero ALTO en Natural', () => {
  // El mismo numero, veredicto distinto segun el proceso. Es el
  // punto de separar los rangos.
  assert.equal(conversionVerdict(5.06, 'Honey', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(5.06, 'Natural', 'cereza').estado, 'alto');
});

test('un bache que entra en SECO no se compara contra cereza', () => {
  // 1,2x es normal entrando en seco y absurdo entrando en cereza.
  assert.equal(conversionVerdict(1.2, 'Natural', 'seco').estado, 'ok');
  assert.equal(conversionVerdict(1.2, 'Natural', 'cereza').estado, 'bajo');
});

test('sin etapa asume cereza, que es lo normal', () => {
  assert.equal(conversionVerdict(3.59, 'Natural', null).estado, 'ok');
  assert.equal(conversionVerdict(3.59, 'Natural', undefined).estado, 'ok');
});

test('un proceso sin rango devuelve sin_rango, no un veredicto inventado', () => {
  const v = conversionVerdict(4, 'Experimental', 'cereza');
  assert.equal(v.estado, 'sin_rango');
  assert.equal(v.min, null);
});

test('sin factor devuelve sin_dato, no cero', () => {
  for (const x of [null, undefined, 0, '', 'abc', NaN]) {
    assert.equal(conversionVerdict(x, 'Natural', 'cereza').estado, 'sin_dato');
  }
});

test('el aviso dice el rango y hacia donde se salio', () => {
  const alto = conversionHint(conversionVerdict(6.0, 'Natural', 'cereza'));
  assert.match(alto, /Alto/);
  assert.match(alto, /2\.9/);
  assert.match(alto, /4\.6/);
  const bajo = conversionHint(conversionVerdict(2.0, 'Natural', 'cereza'));
  assert.match(bajo, /Bajo/);
  assert.equal(conversionHint(conversionVerdict(3.59, 'Natural', 'cereza')), null,
    'lo que esta bien no lleva aviso');
});

test('los limites son inclusivos: justo en el borde esta OK', () => {
  assert.equal(conversionVerdict(2.9, 'Natural', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(4.6, 'Natural', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(2.89, 'Natural', 'cereza').estado, 'bajo');
  assert.equal(conversionVerdict(4.61, 'Natural', 'cereza').estado, 'alto');
});
