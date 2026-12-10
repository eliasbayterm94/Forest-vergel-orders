'use strict';

// Sobre qué peso se calcula el % de infusión.
//
// El error que esto corrige: se aplicaba el % al peso de entrada sin
// mirar el proceso, así que un Honey que entra en cereza fresca
// mostraba un insumo 2.1 veces mayor al real.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const MOD = pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'infusion.js')).href;

test('infusión: Honey entrando en cereza va sobre el peso DESPULPADO', async () => {
  const { infusionBaseKg, infusionAmountKg } = await import(MOD);
  // 2.100 kg de cereza fresca -> 1.000 kg despulpados.
  const base = infusionBaseKg(2100, 'cereza', 'Honey');
  assert.equal(base.kg, 1000);
  assert.equal(base.divided, true);

  // 5% sobre 1.000, no sobre 2.100.
  const amt = infusionAmountKg(2100, 5, 'cereza', 'Honey');
  assert.equal(amt.kg, 50);
  assert.equal(amt.base, 1000);
  // Antes del arreglo daba 105: 2.1 veces más.
  assert.notEqual(amt.kg, 105);
});

test('infusión: Natural entrando en cereza va DIRECTO', async () => {
  const { infusionBaseKg, infusionAmountKg } = await import(MOD);
  // La cereza fermenta entera: el peso de entrada ya es el correcto.
  const base = infusionBaseKg(2100, 'cereza', 'Natural');
  assert.equal(base.kg, 2100);
  assert.equal(base.divided, false);
  assert.equal(infusionAmountKg(2100, 5, 'cereza', 'Natural').kg, 105);
});

test('infusión: si entra ya despulpado o seco, directo aunque sea Honey', async () => {
  const { infusionBaseKg } = await import(MOD);
  // El peso ya es el bueno: dividir otra vez sería contarlo dos veces.
  for (const stage of ['despulpado', 'seco']) {
    const b = infusionBaseKg(1000, stage, 'Honey');
    assert.equal(b.kg, 1000, `${stage} no se divide`);
    assert.equal(b.divided, false);
  }
});

test('infusión: Lavado entrando en cereza también va sobre el DESPULPADO', async () => {
  // El lavado también despulpa antes de fermentar, igual que el honey.
  const { infusionBaseKg, infusionAmountKg } = await import(MOD);
  const b = infusionBaseKg(2100, 'cereza', 'Lavado');
  assert.equal(b.kg, 1000);
  assert.equal(b.divided, true);
  assert.equal(infusionAmountKg(2100, 5, 'cereza', 'Lavado').kg, 50);
});

test('infusión: Natural sigue siendo el único que va directo en cereza', async () => {
  const { infusionBaseKg } = await import(MOD);
  for (const proc of ['Honey', 'Lavado']) {
    assert.equal(infusionBaseKg(2100, 'cereza', proc).divided, true, proc);
  }
  assert.equal(infusionBaseKg(2100, 'cereza', 'Natural').divided, false);
  // Un proceso desconocido no se divide: no se adivina.
  assert.equal(infusionBaseKg(2100, 'cereza', 'Otro').divided, false);
});

test('infusión: valores inválidos no inventan números', async () => {
  const { infusionBaseKg, infusionAmountKg } = await import(MOD);
  for (const bad of [0, -5, null, undefined, '', NaN, 'abc']) {
    assert.equal(infusionBaseKg(bad, 'cereza', 'Honey').kg, 0, `base con ${String(bad)}`);
  }
  for (const badPct of [0, -1, null, undefined, '', NaN]) {
    const r = infusionAmountKg(2100, badPct, 'cereza', 'Honey');
    assert.equal(r.kg, 0, `insumo con pct ${String(badPct)}`);
    // Pero la base sí se reporta: sirve para el mensaje de la pantalla.
    assert.equal(r.base, 1000);
  }
});

test('infusión: la etapa de un bache viejo se deduce de sus kg', async () => {
  const { stageOfLot } = await import(MOD);
  assert.equal(stageOfLot({ processing_stage: 'seco', kg_cherry_input: 100 }), 'seco',
    'si la trae explícita, manda esa');
  assert.equal(stageOfLot({ kg_cherry_input: 2100 }), 'cereza');
  assert.equal(stageOfLot({ kg_despulpado_input: 1000 }), 'despulpado');
  assert.equal(stageOfLot({ kg_dried_output: 300 }), 'seco');
  assert.equal(stageOfLot({}), null);
  assert.equal(stageOfLot(null), null);
});

test('infusión: el divisor es 2.1 y está expuesto', async () => {
  const { CHERRY_TO_PULPED_DIVISOR } = await import(MOD);
  assert.equal(CHERRY_TO_PULPED_DIVISOR, 2.1);
});
