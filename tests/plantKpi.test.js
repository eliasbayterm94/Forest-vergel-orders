'use strict';

// Los KPI de planta.
//
// Esto sustenta conversaciones de desempeño, así que cada regla del
// documento está fijada: los umbrales no son rampas desde cero, la
// rotación va al revés (menos es mejor) y la calidad pesa por kg.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  cherryEquivalent, productionScore, rotationScore,
  qualityScore, humidityPenalty, STAGE_WEIGHT, bonusSalaries,
} = require('../netlify/functions/_lib/plantKpi');

// ── Cereza equivalente ──────────────────────────────────────────
test('despulpado cuenta x2 y seco x5', () => {
  assert.equal(cherryEquivalent(100, 'cereza'), 100);
  assert.equal(cherryEquivalent(100, 'despulpado'), 200);
  assert.equal(cherryEquivalent(100, 'seco'), 500);
});

test('sin etapa asume cereza, que es lo normal', () => {
  assert.equal(cherryEquivalent(100, null), 100);
  assert.equal(cherryEquivalent(100, 'CEREZA'), 100, 'no depende de mayúsculas');
});

test('una etapa desconocida no infla el KPI', () => {
  // Inventar un peso alto para algo que no reconozco regalaría
  // cumplimiento. Cae al de cereza, que es el más conservador.
  assert.equal(cherryEquivalent(100, 'lo-que-sea'), 100);
});

test('sin kg no suma', () => {
  for (const x of [null, 0, -5, 'abc', undefined]) {
    assert.equal(cherryEquivalent(x, 'seco'), 0);
  }
});

// ── Producción: 90 % es un UMBRAL, no una rampa ─────────────────
test('por debajo del 90 % el cumplimiento es CERO', () => {
  assert.equal(productionScore(89_000, 100_000).cumple, 0,
    '89 % no paga el 89 %: no paga nada');
  assert.equal(productionScore(0, 100_000).cumple, 0);
});

test('del 90 al 100 paga proporcional, y de ahí arriba tope 100', () => {
  assert.equal(productionScore(90_000, 100_000).cumple, 90);
  assert.equal(productionScore(96_000, 100_000).cumple, 96);
  assert.equal(productionScore(100_000, 100_000).cumple, 100);
  assert.equal(productionScore(150_000, 100_000).cumple, 100, 'no pasa de 100');
});

test('sin meta no inventa cumplimiento', () => {
  assert.equal(productionScore(50_000, 0).cumple, null);
});

// ── Rotación: MENOS es mejor ────────────────────────────────────
test('llegar por debajo de la meta es 100 %, no más', () => {
  // 30 días con meta 35 es cumplir, no sobre-cumplir.
  assert.equal(rotationScore(30, 35).cumple, 100);
  assert.equal(rotationScore(35, 35).cumple, 100);
});

test('pasarse de 40 días es cero', () => {
  assert.equal(rotationScore(40, 35).cumple, 0);
  assert.equal(rotationScore(55, 35).cumple, 0);
});

test('entre la meta y los 40 baja en línea recta, con piso del 95 %', () => {
  // 36 días: (40-36)/(40-35) = 80 % -> por debajo del 95, no paga.
  const r36 = rotationScore(36, 35);
  assert.equal(r36.pct, 80);
  assert.equal(r36.cumple, 0, 'el umbral del 95 % aplica');
  // 35,2 días: (40-35,2)/5 = 96 % -> sí paga.
  const r352 = rotationScore(35.2, 35);
  assert.equal(r352.pct, 96);
  assert.equal(r352.cumple, 96);
});

test('sin lotes cerrados no hay rotación que medir', () => {
  assert.equal(rotationScore(null, 35).cumple, null);
  assert.equal(rotationScore(0, 35).cumple, null);
});

// ── Calidad: pesa por KG, no por bache ──────────────────────────
const LOTES = [
  { kg: 2000, score: 88 },   // grande y bueno
  { kg: 20,   score: 95 },   // chiquito y excelente
  { kg: 1000, score: 85 },   // grande y por debajo
];

test('el volumen manda, no el conteo de baches', () => {
  const q = qualityScore(LOTES);
  // 2 de 3 baches estan sobre 86, pero en kg son 2.020 de 3.020 = 66,89 %
  const n1 = q.niveles.find((n) => n.nivel === 1);
  assert.equal(n1.share, 66.89);
  assert.equal(n1.cumple, false, 'Nivel 1 pide 80 % del volumen');
});

test('el Nivel 3 se cumple aunque el 1 no', () => {
  // Los niveles son independientes: cada uno mira su propio umbral.
  const q = qualityScore(LOTES);
  assert.equal(q.niveles.find((n) => n.nivel === 3).cumple, true,  // 66,89 % ≥ 20 %
    '≥88 pts son 2.020 kg = 66,89 %, y Nivel 3 pide 20 %');
  assert.equal(q.niveles.find((n) => n.nivel === 1).cumple, false);
});

test('lo que nadie cató NO cuenta como reprobado', () => {
  // "Malo" y "sin medir" son cosas distintas: meterlas juntas
  // castigaria a la planta por algo que no hizo.
  const q = qualityScore([...LOTES, { kg: 5000, score: null }]);
  assert.equal(q.kg_con_puntaje, 3020, 'el sin puntaje queda fuera del denominador');
  assert.equal(q.kg_sin_puntaje, 5000, 'pero se reporta, no se esconde');
  assert.equal(q.niveles.find((n) => n.nivel === 1).share, 66.89,
    'el porcentaje no cambia por agregar lotes sin catar');
});

test('sin ningún puntaje no inventa porcentajes', () => {
  const q = qualityScore([{ kg: 100, score: null }]);
  assert.equal(q.kg_con_puntaje, 0);
  assert.equal(q.niveles[0].share, null);
  assert.equal(q.niveles[0].cumple, false);
});

// ── Humedad: cada 2 % del volumen fuera = 1 punto ───────────────
test('el castigo es 1 punto por cada 2 % del volumen HUMEDO', () => {
  const p = humidityPenalty([
    { kg: 900, humidity: 11 },    // dentro
    { kg: 100, humidity: 13 },    // humedo
  ]);
  assert.equal(p.pct_humedo, 10);
  assert.equal(p.castigo, 5, '10 % humedo = 5 puntos menos');
});

test('el cafe SECO se reporta pero NO castiga', () => {
  // De los 97.499 kg fuera de rango en 2026, el 98% estaba por
  // DEBAJO del 10%. Cafe mas seco no es un defecto: es mas seguro de
  // almacenar. Castigarlo igual que al humedo tumbaba los cuatro
  // trimestres, y un indicador inalcanzable deja de mover a nadie.
  const p = humidityPenalty([
    { kg: 800, humidity: 11 },
    { kg: 200, humidity: 9.2 },   // seco
  ]);
  assert.equal(p.castigo, 0, 'el seco no castiga');
  assert.equal(p.pct_seco, 20, 'pero se reporta: la senial no se pierde');
  assert.equal(p.kg_seco, 200);
});

test('los bordes 10 y 12 están DENTRO del rango', () => {
  const p = humidityPenalty([
    { kg: 500, humidity: 10 },
    { kg: 500, humidity: 12 },
  ]);
  assert.equal(p.castigo, 0);
  const q = humidityPenalty([
    { kg: 500, humidity: 9.9 },   // seco: se reporta
    { kg: 500, humidity: 12.1 },  // humedo: castiga
  ]);
  assert.equal(q.pct_humedo, 50);
  assert.equal(q.pct_seco, 50);
  assert.equal(q.castigo, 25);
});

test('los lotes sin humedad medida no entran al cálculo', () => {
  const p = humidityPenalty([
    { kg: 900, humidity: 11 },
    { kg: 100, humidity: 13 },
    { kg: 9000, humidity: null },
  ]);
  assert.equal(p.kg_medidos, 1000, 'el sin dato no infla ni desinfla');
  assert.equal(p.castigo, 5);
});

test('el castigo baja el puntaje efectivo de cada lote', () => {
  // Un lote de 88 con 4 puntos de castigo ya no llega al Nivel 3.
  const lotes = [{ kg: 1000, score: 88 }];
  assert.equal(qualityScore(lotes).niveles.find((n) => n.nivel === 3).cumple, true);
  assert.equal(
    qualityScore(lotes, { humidityPenalty: 4 }).niveles.find((n) => n.nivel === 3).cumple,
    false, '88 - 4 = 84, ya no alcanza los 88');
});

// ── Las bandas de la barra segmentada ───────────────────────────
//
// Los niveles son ACUMULADOS: >= 86 incluye a los de 88. Dibujar
// una barra con ellos pintaria el mismo cafe tres veces. Las bandas
// son excluyentes y suman el volumen catado.

test('cada bache cae en UNA banda y juntas suman el catado', () => {
  const lots = [
    { kg: 100, score: 88.5 },   // n3
    { kg: 200, score: 87.2 },   // n2
    { kg: 300, score: 86.0 },   // n1  (el borde 86 es n1, no bajo)
    { kg: 400, score: 85.9 },   // bajo
    { kg: 900, score: null },   // fuera: no catado
  ];
  const q = qualityScore(lots);
  const por = Object.fromEntries(q.bandas.map((b) => [b.clave, b.kg]));
  assert.deepEqual(por, { n3: 100, n2: 200, n1: 300, bajo: 400 });
  assert.equal(q.bandas.reduce((s, b) => s + b.kg, 0), q.kg_con_puntaje);
  assert.equal(q.kg_sin_puntaje, 900, 'el sin catar se reporta aparte');
});

test('los bordes 87 y 88 suben de banda, no bajan', () => {
  const q = qualityScore([
    { kg: 10, score: 88 },    // n3, no n2
    { kg: 20, score: 87 },    // n2, no n1
  ]);
  const por = Object.fromEntries(q.bandas.map((b) => [b.clave, b.kg]));
  assert.equal(por.n3, 10);
  assert.equal(por.n2, 20);
  assert.equal(por.n1, 0);
});

test('el castigo de humedad mueve de banda, igual que a los niveles', () => {
  // 88,5 con 1 punto de castigo cae a 87,5: deja de ser Nivel 3.
  const q = qualityScore([{ kg: 100, score: 88.5 }], { humidityPenalty: 1 });
  const por = Object.fromEntries(q.bandas.map((b) => [b.clave, b.kg]));
  assert.equal(por.n3, 0);
  assert.equal(por.n2, 100);
});

// ── El bono en salarios ─────────────────────────────────────────
//
// La calidad NO suma al bono: define cuántos salarios hay en juego.
// Producción y rotación dicen qué fracción de esa base se gana. Sin
// nivel no hay base, y el bono es CERO por mucho que se haya
// producido. El tablero mostraba "40%" donde la respuesta real era
// cero.

function calidadCon({ n1 = false, n2 = false, n3 = false, extra = false, kg = 1000 } = {}) {
  return { kg_con_puntaje: kg, niveles: [
    { nivel: 1, etiqueta: 'Nivel 1', salarios: 1, cumple: n1 },
    { nivel: 2, etiqueta: 'Nivel 2', salarios: 2, cumple: n2 },
    { nivel: 3, etiqueta: 'Nivel 3', salarios: 3, cumple: n3 },
    { nivel: 4, etiqueta: 'Bono adicional', salarios: 0, extra: 1.5, cumple: extra },
  ] };
}
const CUMPLE_ROT = { produccion: { cumple: 0 }, rotacion: { cumple: 100 } };

test('sin nivel de calidad el bono es CERO, aunque rotación pague', () => {
  const r = bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({}) });
  assert.equal(r.pct_cumplimiento, 40, 'el cumplimiento sí es 40');
  assert.equal(r.salarios, 0, 'pero no se gana nada');
  assert.equal(r.nivel, null);
  assert.equal(r.nivel_etiqueta, 'ninguno');
});

test('el nivel define cuántos salarios hay en juego', () => {
  assert.equal(bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({ n1: true }) }).salarios, 0.4);
  assert.equal(bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({ n1: true, n2: true }) }).salarios, 0.8);
  assert.equal(bonusSalaries({ ...CUMPLE_ROT,
    calidad: calidadCon({ n1: true, n2: true, n3: true }) }).salarios, 1.2);
});

test('manda el nivel MÁS ALTO alcanzado, no el primero', () => {
  const r = bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({ n1: true, n2: true, n3: true }) });
  assert.equal(r.nivel, 3);
  assert.equal(r.salarios_base, 3);
});

test('el bono adicional es PLANO: no se multiplica por el cumplimiento', () => {
  // Es un premio a la calidad excepcional, independiente de cuánto
  // se produjo o qué tan rápido rotó.
  const r = bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({ n1: true, extra: true }) });
  assert.equal(r.bono_adicional, 1.5);
  assert.equal(r.salarios, 1.9, '0,40 de base + 1,5 completos');
});

test('con todo al 100 % y Nivel 3, se gana la base entera', () => {
  const r = bonusSalaries({
    produccion: { cumple: 100 }, rotacion: { cumple: 100 },
    calidad: calidadCon({ n1: true, n2: true, n3: true }),
  });
  assert.equal(r.pct_cumplimiento, 100);
  assert.equal(r.salarios, 3);
});

test('el tramo proporcional también aplica sobre los salarios', () => {
  // 95 puntos de producción son 57 de los 60 que pesa, no 60.
  const r = bonusSalaries({
    produccion: { cumple: 95 }, rotacion: { cumple: 0 },
    calidad: calidadCon({ n1: true, n2: true }),
  });
  assert.equal(r.pct_cumplimiento, 57);
  assert.equal(r.salarios, 1.14, '57 % de 2 salarios');
});

test('sin volumen catado NO se dice que la calidad falló', () => {
  // "No se midió" y "se midió y no alcanzó" son cosas distintas, y
  // la segunda es una acusación.
  const r = bonusSalaries({ ...CUMPLE_ROT, calidad: calidadCon({ kg: 0 }) });
  assert.equal(r.sin_calidad_medida, true);
  assert.equal(r.nivel_etiqueta, null, 'no dice "ninguno"');
  assert.equal(r.salarios, 0, 'igual no se puede pagar sin medir');
});

test('sin ningún dato no revienta', () => {
  const r = bonusSalaries({});
  assert.equal(r.pct_cumplimiento, 0);
  assert.equal(r.salarios, 0);
  assert.equal(r.sin_calidad_medida, true);
});

test('el factor de rendimiento NO castiga el puntaje', () => {
  // Decision del negocio, no un olvido: el documento trae la regla
  // (naturales > 140, honeys > 105, lavados > 94) y se dejo fuera.
  // Esta prueba existe para que nadie la "arregle" al leer el PDF.
  const lots = [
    { kg: 500, score: 88, humidity: 11, factor_rendimiento: 366 },
    { kg: 500, score: 88, humidity: 11, factor_rendimiento: 90 },
  ];
  const q = qualityScore(lots, { humidityPenalty: humidityPenalty(lots).castigo });
  const n3 = q.niveles.find((n) => n.nivel === 3);
  assert.equal(n3.kg, 1000, 'los dos cuentan igual, pese al factor');
  assert.equal(n3.share, 100);
});
