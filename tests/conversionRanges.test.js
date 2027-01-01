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

test('Natural en cereza: 3,48 es la mediana de 341 baches, esta OK', () => {
  assert.equal(conversionVerdict(3.48, 'Natural', 'cereza').estado, 'ok');
});

test('el Lavado NO usa su p10: los baches rotos deben marcarse', () => {
  // De 28 baches de Lavado, el p10 da 1,00 porque al menos tres
  // tienen la conversion en ~1 — imposible entrando en cereza. Si el
  // rango arrancara ahi, esos nunca se marcarian: seria usar el error
  // para definir lo normal.
  assert.equal(conversionVerdict(1.0, 'Lavado', 'cereza').estado, 'bajo');
  assert.equal(conversionVerdict(0.88, 'Lavado', 'cereza').estado, 'bajo');
  assert.equal(conversionVerdict(4.36, 'Lavado', 'cereza').estado, 'ok');
});

test('los extremos reales de la base se marcan', () => {
  // Valores que existen hoy en produccion.
  assert.equal(conversionVerdict(20.83, 'Honey', 'cereza').estado, 'alto');
  assert.equal(conversionVerdict(17.44, 'Natural', 'cereza').estado, 'alto');
  assert.equal(conversionVerdict(1.27, 'Natural', 'cereza').estado, 'bajo');
});

test('Honey pide MAS cereza por kilo seco que Natural', () => {
  // El Natural seca la cereza entera y retiene mas masa.
  const nat = CONVERSION_RANGES['Natural|cereza'];
  const hon = CONVERSION_RANGES['Honey|cereza'];
  assert.ok(hon[0] > nat[0], 'el minimo de Honey debe ser mayor');
  assert.ok(hon[1] > nat[1], 'el maximo de Honey debe ser mayor');
});

test('5,07 esta OK en Honey pero ALTO en Natural', () => {
  // El mismo numero, veredicto distinto segun el proceso. Es el
  // punto de separar los rangos.
  assert.equal(conversionVerdict(5.07, 'Honey', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(5.07, 'Natural', 'cereza').estado, 'alto');
});

test('un bache que entra en SECO no se compara contra cereza', () => {
  // 1,2x es normal entrando en seco y absurdo entrando en cereza.
  assert.equal(conversionVerdict(1.2, 'Natural', 'seco').estado, 'ok');
  assert.equal(conversionVerdict(1.2, 'Natural', 'cereza').estado, 'bajo');
});

test('sin etapa asume cereza, que es lo normal', () => {
  assert.equal(conversionVerdict(3.48, 'Natural', null).estado, 'ok');
  assert.equal(conversionVerdict(3.48, 'Natural', undefined).estado, 'ok');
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
  assert.match(alto, /2\.7/);
  assert.match(alto, /4\.3/);
  const bajo = conversionHint(conversionVerdict(2.0, 'Natural', 'cereza'));
  assert.match(bajo, /Bajo/);
  assert.equal(conversionHint(conversionVerdict(3.48, 'Natural', 'cereza')), null,
    'lo que esta bien no lleva aviso');
});

test('los limites son inclusivos: justo en el borde esta OK', () => {
  assert.equal(conversionVerdict(2.7, 'Natural', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(4.3, 'Natural', 'cereza').estado, 'ok');
  assert.equal(conversionVerdict(2.69, 'Natural', 'cereza').estado, 'bajo');
  assert.equal(conversionVerdict(4.31, 'Natural', 'cereza').estado, 'alto');
});
