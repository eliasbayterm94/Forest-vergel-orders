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
    shipments: [],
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
    shipments: [
      { id: 's2', shipment_date: '2027-02-20', status: 'confirmed' },
      // Este es anterior: es el que cuenta.
      { id: 's1', shipment_date: '2027-02-01', status: 'confirmed' },
    ],
    shipment_lots: [
      { shipment_id: 's2', production_lot_id: 'a' },
      { shipment_id: 's1', production_lot_id: 'a' },
    ],
  }));
  assert.equal(r.body.rotacion.baches, 1);
  assert.equal(r.body.rotacion.dias_promedio, 31, '1 ene a 1 feb');
  assert.equal(r.body.rotacion.cumple, 100, '31 días está bajo la meta de 35');
});

test('un despacho en borrador no cierra la rotación', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: 'A' }],
    shipments: [{ id: 's1', shipment_date: '2027-02-01', status: 'draft' }],
    shipment_lots: [{ shipment_id: 's1', production_lot_id: 'a' }],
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

// ── La franja del año y el detalle ──────────────────────────────
//
// El tablero pinta los cuatro trimestres Y el detalle del elegido en
// una sola pantalla. Pedirlo cuatro veces seria cuatro lecturas de
// la base para un dato que ya esta en memoria.

test('la respuesta trae SIEMPRE los cuatro trimestres', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', start_date: '2027-02-10' },
      { ...LOT, id: 'b', bache_code: '27-200', start_date: '2027-08-10', ready_date: '2027-09-01' },
    ],
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.anio.trimestres.length, 4);
  assert.deepEqual(r.body.anio.trimestres.map((t) => t.quarter), [1, 2, 3, 4]);
  // Q1 vio el bache de febrero, Q3 el de agosto
  assert.ok(r.body.anio.trimestres[0].produccion.kg_cereza_equivalente > 0);
  assert.ok(r.body.anio.trimestres[2].produccion.kg_cereza_equivalente > 0);
  assert.equal(r.body.anio.trimestres[1].produccion.kg_cereza_equivalente, 0);
});

test('sin quarter el periodo es el AÑO entero', async () => {
  const seed = db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', start_date: '2027-02-10' },
      { ...LOT, id: 'b', bache_code: '27-200', start_date: '2027-08-10', ready_date: '2027-09-01' },
    ],
  });
  const anio = await call(seed, { year: '2027' });
  assert.equal(anio.status, 200);
  assert.equal(anio.body.quarter, null);
  assert.equal(anio.body.desde, '2027-01-01');
  assert.equal(anio.body.hasta, '2028-01-01');
  // los dos baches, no uno
  assert.equal(anio.body.produccion.baches, 2);
});

test('el detalle trae una fila por bache, con su banda', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-002' },
      { ...LOT, id: 'b', bache_code: '27-001' },
    ],
    lot_quality_scores: [
      { id: 'q1', production_lot_id: 'a', source: 'forest', score: 88.5, lot_partial_id: null },
      { id: 'q2', production_lot_id: 'b', source: 'forest', score: 85, lot_partial_id: null },
    ],
  }));
  assert.equal(r.body.baches.length, 2);
  // ordenado por codigo, no por id
  assert.deepEqual(r.body.baches.map((b) => b.bache_code), ['27-001', '27-002']);
  const porCodigo = Object.fromEntries(r.body.baches.map((b) => [b.bache_code, b]));
  assert.equal(porCodigo['27-002'].banda, 'n3');
  assert.equal(porCodigo['27-001'].banda, 'bajo');
  assert.equal(porCodigo['27-002'].score, 88.5);
});

test('un bache sin catar sale en el detalle con banda nula, no cero', async () => {
  // Un 0 en esa celda se lee como "lo cataron y saco cero". Son
  // cosas distintas y llevan a decisiones distintas.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001' }],
  }));
  assert.equal(r.body.baches[0].score, null);
  assert.equal(r.body.baches[0].banda, null);
});

test('el detalle incluye al despachado aunque no haya entrado en el trimestre', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '26-900', start_date: '2026-11-01', ready_date: '2026-12-15' },
    ],
    shipments: [{ id: 'sh1', shipment_date: '2027-02-10', status: 'confirmed' }],
    shipment_lots: [{ id: 's1', production_lot_id: 'a', shipment_id: 'sh1' }],
  }));
  const codes = r.body.baches.map((b) => b.bache_code);
  assert.ok(codes.includes('26-900'), 'el despacho lo trae al periodo');
  assert.equal(r.body.baches[0].dias, 101);
});

// ── Los filtros ─────────────────────────────────────────────────

test('el filtro de proceso recorta los baches', async () => {
  const seed = db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', process_type: 'Natural' },
      { ...LOT, id: 'b', bache_code: '27-002', process_type: 'Honey' },
    ],
  });
  const todos = await call(seed, { year: '2027', quarter: '1' });
  assert.equal(todos.body.produccion.baches, 2);
  const honey = await call(seed, { year: '2027', quarter: '1', process: 'Honey' });
  assert.equal(honey.body.produccion.baches, 1);
  assert.equal(honey.body.baches[0].bache_code, '27-002');
});

test('con filtro puesto la respuesta AVISA que la meta no se recorta', async () => {
  // Sin el aviso, un 40% filtrado por Honey se lee como que el bono
  // no paga, cuando la meta es del total.
  const sin = await call(db(), { year: '2027', quarter: '1' });
  assert.equal(sin.body.filtrado, null);
  const con = await call(db(), { year: '2027', quarter: '1', process: 'Honey' });
  assert.ok(con.body.filtrado.aviso.includes('meta'));
  assert.equal(con.body.filtrado.process, 'Honey');
});

test('origin ya no es un filtro: se ignora, no rompe', async () => {
  // Salio de la pantalla por no valer la pena, y el parametro con
  // el. Una llamada vieja con ?origin= no debe fallar.
  const r = await call(db(), { year: '2027', quarter: '1', origin: 'own' });
  assert.equal(r.status, 200);
  assert.equal(r.body.filtrado, null);
});



// ── El bono ─────────────────────────────────────────────────────

test('el bono pesa produccion 60 y rotacion 40, en PUNTOS', async () => {
  const r = await call(db({
    production_lots: [
      // 300.000 kg eq contra meta de 300.000 -> 100 puntos
      { ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 },
    ],
  }));
  assert.equal(r.body.produccion.cumple, 100);
  assert.equal(r.body.rotacion.cumple, null, 'sin despachos no hay rotacion');
  assert.equal(r.body.bono, 60, 'solo el peso de produccion');
});

test('el tramo proporcional paga proporcional, no el peso entero', async () => {
  // 95% de la meta da 95 puntos, que son 57 de los 60 que pesa
  // produccion. Tratar `cumple` como booleano pagaria los 60.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 285000 }],
  }));
  assert.equal(r.body.produccion.pct, 95);
  assert.equal(r.body.produccion.cumple, 95);
  assert.equal(r.body.bono, 57);
});

test('bajo el 90% no paga nada de produccion', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 260000 }],
  }));
  assert.equal(r.body.produccion.cumple, 0);
  assert.equal(r.body.bono, 0);
});

// ── Las metas, visibles ─────────────────────────────────────────
//
// "521.818" sin su meta al lado no dice si el trimestre cumplio, y
// el total del año no estaba en ningun lado: habia que sumar cuatro
// tarjetas a mano.

test('cada trimestre de la franja trae SU meta', async () => {
  const r = await call(db());
  for (const t of r.body.anio.trimestres) {
    assert.ok(t.meta, `Q${t.quarter} sin meta`);
    assert.equal(typeof t.meta.kg_cherry_equivalent, 'number');
  }
  // Q1 tiene las tres metas sembradas; los otros no tienen ninguna.
  assert.equal(r.body.anio.trimestres[0].meta.kg_cherry_equivalent, 300000);
  assert.equal(r.body.anio.trimestres[1].meta.kg_cherry_equivalent, 0);
});

test('el resumen del AÑO viene aunque se pida un trimestre', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 200000 }],
  }), { year: '2027', quarter: '1' });
  assert.equal(r.body.quarter, 1, 'el periodo sigue siendo el trimestre');
  // pero el año entero viene al lado
  assert.equal(r.body.anio.meta.kg_cherry_equivalent, 300000);
  assert.equal(r.body.anio.produccion.kg_cereza_equivalente, 200000);
  assert.equal(r.body.anio.produccion.falta, 100000);
});

test('pasarse de la meta NO deja "faltan -50.000 kg"', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 400000 }],
  }));
  assert.equal(r.body.anio.produccion.falta, 0, 'cero, nunca negativo');
});

test('sin metas cargadas, lo que falta es null y no cero', async () => {
  // Cero se lee como "ya llegaste". Son cosas distintas.
  const r = await call(createFakeSupabase({
    monthly_kpi_targets: [], production_lots: [], shipment_lots: [],
    shipments: [], lot_quality_scores: [],
  }));
  assert.equal(r.body.anio.produccion.falta, null);
});

test('el resumen dice cuantos trimestres pagaron produccion', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 }],
  }));
  assert.equal(r.body.anio.trimestres_que_pagaron_produccion, 1);
});

// ── El bono en salarios ─────────────────────────────────────────

test('sin nivel de calidad el trimestre paga CERO salarios', async () => {
  // Aunque producción cumpla al 100 %: el nivel define cuántos
  // salarios hay en juego, y sin nivel no hay base.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 }],
  }));
  assert.equal(r.body.produccion.cumple, 100);
  assert.equal(r.body.premio.pct_cumplimiento, 60, 'el cumplimiento sí es 60');
  assert.equal(r.body.premio.salarios, 0, 'pero no se gana nada');
  assert.equal(r.body.premio.sin_calidad_medida, true, 'acá ni siquiera se midió');
});

test('con Nivel 1 alcanzado, el cumplimiento se vuelve salarios', async () => {
  // Un solo bache catado en 87: el 100 % del volumen está sobre 86,
  // así que Nivel 1 cumple (pide 80 %).
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 }],
    lot_quality_scores: [
      { id: 'q1', production_lot_id: 'a', source: 'forest', score: 87, lot_partial_id: null },
    ],
  }));
  assert.equal(r.body.premio.nivel, 2, '100 % sobre 87 también cumple Nivel 2');
  assert.equal(r.body.premio.salarios_base, 2);
  assert.equal(r.body.premio.salarios, 1.2, '60 % de 2 salarios');
});

test('la franja del año lleva el nivel de cada trimestre', async () => {
  const r = await call(db());
  for (const t of r.body.anio.trimestres) {
    assert.ok('premio' in t, `Q${t.quarter} sin premio`);
    assert.ok('sin_medir' in t.calidad);
  }
});

test('el año suma SALARIOS, no promedia porcentajes', async () => {
  // Un trimestre sin nivel aporta cero por mucho que su
  // cumplimiento diga 40 %.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 }],
  }));
  assert.equal(r.body.anio.salarios, 0, 'ningún trimestre alcanzó nivel');
  assert.ok(r.body.anio.bono_promedio > 0, 'pero el cumplimiento promedio no es cero');
});

// ── Lo que el endpoint NO trae ──────────────────────────────────
//
// Cada clic en un trimestre es una llamada nueva. Sin acotar, traia
// la historia completa de baches y CADA vinculo de despacho jamas
// creado — y eso crece todos los dias.

test('no trae baches de años lejanos', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'viejo', bache_code: '24-001', start_date: '2024-03-01', ready_date: '2024-04-01' },
      { ...LOT, id: 'a', bache_code: '27-001' },
    ],
  }));
  const codes = (r.body.baches || []).map((b) => b.bache_code);
  assert.ok(!codes.includes('24-001'), 'el de 2024 no entra al pedir 2027');
});

test('SÍ trae el del año anterior: pudo despacharse en enero', async () => {
  // La rotacion cuenta los DESPACHADOS en el periodo, y uno puede
  // haber entrado en diciembre del año pasado.
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '26-900', start_date: '2026-12-15', ready_date: '2026-12-28' },
    ],
    shipments: [{ id: 'sh1', shipment_date: '2027-01-20', status: 'confirmed' }],
    shipment_lots: [{ production_lot_id: 'a', shipment_id: 'sh1' }],
  }));
  assert.equal(r.body.rotacion.baches, 1);
  assert.equal(r.body.rotacion.dias_promedio, 36);
});

test('solo pide los envios del año, no todos los del historial', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001' }],
    shipments: [
      { id: 'viejo', shipment_date: '2025-06-01', status: 'confirmed' },
      { id: 'sh1', shipment_date: '2027-02-10', status: 'confirmed' },
    ],
    shipment_lots: [
      { production_lot_id: 'a', shipment_id: 'viejo' },
      { production_lot_id: 'a', shipment_id: 'sh1' },
    ],
  }));
  // El envio de 2025 no existe para este año: el despacho que cuenta
  // es el de febrero, no el viejo.
  assert.equal(r.body.baches.find((b) => b.bache_code === '27-001').shipped_date, '2027-02-10');
});

// ── Los nueve indicadores de "qué falta" ────────────────────────
//
// Son FIJOS: aparecen siempre, aunque estén en verde. Si los que
// cumplen desaparecieran, la lista cambiaría de forma cada trimestre
// y habría que releerla entera en vez de escanearla.

test('dice cuántos baches faltan por catar, y cuántos kg', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', kg_dried_output: 300 },
      { ...LOT, id: 'b', bache_code: '27-002', kg_dried_output: 200 },
    ],
    lot_quality_scores: [
      { id: 'q1', production_lot_id: 'a', source: 'forest', score: 87, lot_partial_id: null },
    ],
  }));
  const sc = r.body.pendientes.calidad.sin_catar;
  assert.equal(sc.baches, 1);
  assert.equal(sc.kg, 200);
  assert.equal(sc.pct_del_volumen, 40, '200 de 500 kg');
});

test('dice cuántos kg faltan para cada nivel, y cuánto vale', async () => {
  // Un solo bache en 86,5: cumple Nivel 1 (100 % ≥ 86) pero no
  // Nivel 2, que pide 60 % sobre 87.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_dried_output: 1000 }],
    lot_quality_scores: [
      { id: 'q1', production_lot_id: 'a', source: 'forest', score: 86.5, lot_partial_id: null },
    ],
  }));
  const n = Object.fromEntries(r.body.pendientes.calidad.niveles.map((x) => [x.nivel, x]));
  assert.equal(n[1].cumple, true);
  assert.equal(n[1].kg_faltantes, 0, 'el que cumple no pide nada');
  assert.equal(n[1].salarios, 1, 'y dice cuánto vale');
  assert.equal(n[2].cumple, false);
  assert.equal(n[2].kg_faltantes, 600, '60 % de 1.000 kg sobre 87');
  assert.equal(n[3].kg_faltantes, 200, '20 % sobre 88');
});

test('los tres niveles aparecen SIEMPRE, cumplan o no', async () => {
  const r = await call(db());
  assert.deepEqual(r.body.pendientes.calidad.niveles.map((n) => n.nivel), [1, 2, 3]);
});

test('dice cuántos kg faltan para el 90 % que paga', async () => {
  // Meta 300.000, logrado 200.000: el 90 % son 270.000.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 200000 }],
  }));
  const p = r.body.pendientes.produccion;
  assert.equal(p.umbral_pct, 90);
  assert.equal(p.kg_para_umbral, 70000);
});

test('pasado el 90 %, lo que falta es CERO y no negativo', async () => {
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: '27-001', kg_input_initial: 300000 }],
  }));
  assert.equal(r.body.pendientes.produccion.kg_para_umbral, 0);
});

test('cuenta los baches en proceso: kg que aún pueden entrar', async () => {
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', status: 'Drying', kg_input_initial: 5000 },
      { ...LOT, id: 'b', bache_code: '27-002', status: 'InFermentation', kg_input_initial: 3000 },
      { ...LOT, id: 'c', bache_code: '27-003', status: 'Ready', kg_input_initial: 9000 },
    ],
  }));
  const ep = r.body.pendientes.produccion.en_proceso;
  assert.equal(ep.baches, 2, 'el Ready ya no está en proceso');
  assert.equal(ep.kg_cereza_equivalente, 8000);
});

test('dice el margen de rotación, y avisa cuando es negativo', async () => {
  // Meta 35 días; este bache tardó 31.
  const r = await call(db({
    production_lots: [{ ...LOT, id: 'a', bache_code: 'A', start_date: '2027-01-01' }],
    shipments: [{ id: 's1', shipment_date: '2027-02-01', status: 'confirmed' }],
    shipment_lots: [{ shipment_id: 's1', production_lot_id: 'a' }],
  }));
  assert.equal(r.body.pendientes.rotacion.margen_dias, 4, '35 − 31');
});

test('cuenta los listos sin despachar: son riesgo, no inventario quieto', async () => {
  // Cuando salgan entran al promedio con los días que lleven.
  const r = await call(db({
    production_lots: [
      { ...LOT, id: 'a', bache_code: '27-001', status: 'Ready', kg_dried_output: 500 },
      { ...LOT, id: 'b', bache_code: '27-002', status: 'Delivered', kg_dried_output: 900 },
    ],
    shipments: [{ id: 's1', shipment_date: '2027-02-01', status: 'confirmed' }],
    shipment_lots: [{ shipment_id: 's1', production_lot_id: 'b' }],
  }));
  const sd = r.body.pendientes.rotacion.sin_despachar;
  assert.equal(sd.baches, 1, 'el despachado no cuenta');
  assert.equal(sd.kg, 500);
});

test('un trimestre CERRADO no dice cuántos días quedan', async () => {
  // "Quedan 0 días" invita a creer que hay algo por hacer hoy.
  const r = await call(db(), { year: '2020', quarter: '1' });
  assert.equal(r.body.pendientes.dias_restantes, null);
  assert.equal(r.body.pendientes.produccion.ritmo_necesario, null);
});
