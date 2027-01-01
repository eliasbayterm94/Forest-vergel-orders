'use strict';

// El tablero de KPI del trimestre.
//
// Lo crítico: que cada KPI tome los baches correctos. Producción
// mira los que ENTRARON, rotación los DESPACHADOS y calidad los que
// SALIERON EN SECO. Son tres poblaciones distintas del mismo
// trimestre, y confundirlas da números que parecen razonables.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const fn = loadHandler('plant-kpi-report');

function db(extra = {}) {
  return createFakeSupabase({
    monthly_kpi_targets: [
      { id: 't1', year: 2027, month: 1, kg_cherry_equivalent: 100000, rotation_days: 35 },
      { id: 't2', year: 2027, month: 2, kg_cherry_equivalent: 100000, rotation_days: 35 },
      { id: 't3', year: 2027, month: 3, kg_cherry_equivalent: 100000, rotation_days: 35 },
    ],
    production_lots: [],
    shipment_lots: [],
    lot_quality_scores: [],
    ...extra,
  });
}
const LOT = {
  status: 'Ready', is_blend: false, lot_kind: 'main', process_type: 'Natural',
  processing_stage: 'cereza', kg_input_initial: 1000, kg_dried_output: 280,
  final_humidity: 11, start_date: '2027-01-10', ready_date: '2027-02-01',
};
async function call(seed, query = { year: '2027', quarter: '1' }, role = 'admin') {
  setFake(seed);
  return parseRes(await fn({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers,
    queryStringParameters: query,
  }));
}

test('la meta del trimestre suma sus tres meses', async () => {
  const r = await call(db());
  assert.equal(r.status, 200);
  assert.equal(r.body.meta.kg_cherry_equivalent, 300000);
  assert.equal(r.body.meta.rotation_days, 35, 'la rotación NO se suma: es un techo');
});

test('despulpado cuenta x2 y seco x5 en la producción', async () => {
  const r = await call(db({ production_lots: [
    { ...LOT, id: 'a', bache_code: 'A', kg_input_initial: 1000, processing_stage: 'cereza' },
    { ...LOT, id: 'b', bache_code: 'B', kg_input_initial: 1000, processing_stage: 'despulpado' },
    { ...LOT, id: 'c', bache_code: 'C', kg_input_initial: 1000, processing_stage: 'seco' },
  ] }));
  // 1000 + 2000 + 5000
  assert.equal(r.body.produccion.kg_cereza_equivalente, 8000);
  assert.equal(r.body.produccion.baches, 3);
});

test('producción mira la fecha de ENTRADA, no la de salida', async () => {
  const r = await call(db({ production_lots: [
    // Entró en diciembre del año anterior, salió en el trimestre:
    // NO cuenta para la producción del Q1.
    { ...LOT, id: 'x', bache_code: 'X', start_date: '2026-12-20', ready_date: '2027-01-15' },
    { ...LOT, id: 'y', bache_code: 'Y', start_date: '2027-01-05', ready_date: '2027-02-20' },
  ] }));
  assert.equal(r.body.produccion.baches, 1, 'solo el que entró en el trimestre');
});

test('rotación: del día que entra al PRIMER despacho', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: 'A', start_date: '2027-01-01' }],
    shipment_lots: [
      { shipment_id: 's2', production_lot_id: 'a',
        shipments: { shipment_date: '2027-02-20', status: 'confirmed' } },
      // Este es anterior: es el que cuenta.
      { shipment_id: 's1', production_lot_id: 'a',
        shipments: { shipment_date: '2027-02-01', status: 'confirmed' } },
    ],
  }));
  assert.equal(r.body.rotacion.baches, 1);
  assert.equal(r.body.rotacion.dias_promedio, 31, '1 ene a 1 feb');
  assert.equal(r.body.rotacion.cumple, 100, '31 días está bajo la meta de 35');
});

test('un despacho en borrador no cierra la rotación', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: 'A' }],
    shipment_lots: [{ shipment_id: 's1', production_lot_id: 'a',
      shipments: { shipment_date: '2027-02-01', status: 'draft' } }],
  }));
  assert.equal(r.body.rotacion.baches, 0);
  assert.equal(r.body.rotacion.cumple, null, 'sin lotes cerrados no hay qué medir');
});

test('calidad usa el puntaje de FOREST, no el de finca', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: 'A', kg_dried_output: 1000 }],
    lot_quality_scores: [
      { production_lot_id: 'a', source: 'finca',  score: 92, lot_partial_id: null },
      { production_lot_id: 'a', source: 'forest', score: 86, lot_partial_id: null },
    ],
  }));
  // Con 86 cumple Nivel 1 pero no el Nivel 3 (que pide 88).
  const n = (k) => r.body.calidad.niveles.find((x) => x.nivel === k);
  assert.equal(n(1).cumple, true);
  assert.equal(n(3).cumple, false, 'si usara el 92 de finca, este daría true');
});

test('un bache sin catar no cuenta como reprobado, pero se reporta', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: 'A', kg_dried_output: 1000 },
      { ...LOT, id: 'b', bache_code: 'B', kg_dried_output: 5000 },
    ],
    lot_quality_scores: [
      { production_lot_id: 'a', source: 'forest', score: 88, lot_partial_id: null },
    ],
  }));
  assert.equal(r.body.calidad.kg_con_puntaje, 1000);
  assert.equal(r.body.calidad.kg_sin_puntaje, 5000, 'se ve que falta catar 5 toneladas');
  assert.equal(r.body.calidad.niveles.find((x) => x.nivel === 1).share, 100);
});

test('la humedad fuera de rango castiga el puntaje del trimestre', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: 'A', kg_dried_output: 900, final_humidity: 11 },
      { ...LOT, id: 'b', bache_code: 'B', kg_dried_output: 100, final_humidity: 14 },
    ],
    lot_quality_scores: [
      { production_lot_id: 'a', source: 'forest', score: 88, lot_partial_id: null },
      { production_lot_id: 'b', source: 'forest', score: 88, lot_partial_id: null },
    ],
  }));
  assert.equal(r.body.calidad.humedad.pct_fuera, 10);
  assert.equal(r.body.calidad.humedad.castigo, 5, '10 % fuera = 5 puntos');
  // 88 - 5 = 83: ya no alcanza ningún nivel.
  assert.equal(r.body.calidad.niveles.find((x) => x.nivel === 1).cumple, false);
});

test('un trimestre inválido se rechaza', async () => {
  assert.equal((await call(db(), { year: '2027', quarter: '5' })).status, 400);
  assert.equal((await call(db(), { year: '1999', quarter: '1' })).status, 400);
});

test('la finca puede verlo', async () => {
  assert.equal((await call(db(), { year: '2027', quarter: '1' }, 'finca')).status, 200);
});

// ── La producción cargada a mano ────────────────────────────────
//
// El sistema no tiene toda la historia: en 2026 el Q1 registra
// 52.335 kg contra 521.818 reales. Sin el override, un trimestre
// que SÍ cumplió la meta aparece reprobado por un dato que nunca se
// cargó.

test('la cifra manual REEMPLAZA la calculada, no se suma', async () => {
  const f = db({
    monthly_kpi_targets: [
      { id: 't1', year: 2027, month: 1, kg_cherry_equivalent: 100000,
        rotation_days: 35, kg_manual_override: 500000,
        manual_reason: 'Producción anterior al registro en el sistema' },
      { id: 't2', year: 2027, month: 2, kg_cherry_equivalent: 100000, rotation_days: 35 },
      { id: 't3', year: 2027, month: 3, kg_cherry_equivalent: 100000, rotation_days: 35 },
    ],
    production_lots: [
      // Enero tiene 1.000 kg en baches, pero manda el override.
      { ...LOT, id: 'a', bache_code: 'A', start_date: '2027-01-10', kg_input_initial: 1000 },
      // Febrero no tiene override: sus baches sí cuentan.
      { ...LOT, id: 'b', bache_code: 'B', start_date: '2027-02-10', kg_input_initial: 3000 },
    ],
  });
  const r = await call(f);
  // 500.000 (enero manual) + 3.000 (febrero calculado). Los 1.000
  // de enero NO se suman: el override es el total del mes.
  assert.equal(r.body.produccion.kg_cereza_equivalente, 503000);
  assert.equal(r.body.produccion.kg_calculado_de_baches, 4000,
    'el calculado se reporta aparte, para poder comparar');
});

test('se dice qué meses vienen cargados a mano, y por qué', async () => {
  // Un número que sustenta desempeño y no viene de los lotes tiene
  // que verse que no viene de los lotes.
  const f = db({
    monthly_kpi_targets: [
      { id: 't1', year: 2027, month: 1, kg_cherry_equivalent: 100000, rotation_days: 35,
        kg_manual_override: 500000, manual_reason: 'Producción anterior al registro' },
      { id: 't2', year: 2027, month: 2, kg_cherry_equivalent: 100000, rotation_days: 35 },
      { id: 't3', year: 2027, month: 3, kg_cherry_equivalent: 100000, rotation_days: 35 },
    ],
  });
  const r = await call(f);
  assert.equal(r.body.produccion.meses_cargados_a_mano.length, 1);
  assert.equal(r.body.produccion.meses_cargados_a_mano[0].mes, 1);
  assert.match(r.body.produccion.meses_cargados_a_mano[0].motivo, /anterior al registro/);
});

test('un override de CERO se respeta: cero es un dato', async () => {
  // Number(0) es falsy. Si el código usara `ov || calculado`, un mes
  // que de verdad produjo cero caería al calculado y mentiría.
  const f = db({
    monthly_kpi_targets: [
      { id: 't1', year: 2027, month: 1, kg_cherry_equivalent: 100000, rotation_days: 35,
        kg_manual_override: 0, manual_reason: 'Planta parada por mantenimiento' },
      { id: 't2', year: 2027, month: 2, kg_cherry_equivalent: 100000, rotation_days: 35 },
      { id: 't3', year: 2027, month: 3, kg_cherry_equivalent: 100000, rotation_days: 35 },
    ],
    production_lots: [
      { ...LOT, id: 'a', bache_code: 'A', start_date: '2027-01-10', kg_input_initial: 9999 },
    ],
  });
  const r = await call(f);
  assert.equal(r.body.produccion.kg_cereza_equivalente, 0,
    'el cero manda sobre los 9.999 calculados');
  assert.equal(r.body.produccion.meses_cargados_a_mano.length, 1);
});

test('sin override todo sigue saliendo de los baches', async () => {
  const r = await call(db({ production_lots: [
    { ...LOT, id: 'a', bache_code: 'A', kg_input_initial: 1000 },
  ] }));
  assert.equal(r.body.produccion.kg_cereza_equivalente, 1000);
  assert.equal(r.body.produccion.kg_calculado_de_baches, 1000);
  assert.deepEqual(r.body.produccion.meses_cargados_a_mano, []);
});
