'use strict';

/**
 * Los KPI de planta. Solo matemática — las consultas viven en el
 * endpoint.
 *
 * Mide, no paga: el bono en plata se calcula fuera de este sistema.
 *
 * Tres indicadores, con reglas distintas:
 *   · Producción 60 % — kg de CEREZA EQUIVALENTE contra la meta
 *   · Rotación   40 % — días promedio de planta a despacho
 *   · Calidad         — % del volumen sobre cada umbral de puntaje
 */

/**
 * Cuánta cereza representa un kilo que entra en cada etapa.
 *
 * Sin esto, un bache que entra seco aportaría sus kg tal cual y uno
 * que entra en cereza cinco veces más por el mismo café: la meta
 * premiaría procesar cereza y castigaría comprar seco, aunque sea el
 * mismo volumen de negocio.
 *
 * Los factores cuadran con los datos de la finca: la conversión real
 * cereza→seco va de 3,5 a 5,1 según el proceso, y la recepción del
 * 14-10 midió cereza→despulpado en 0,544 (o sea 1,84×).
 */
const STAGE_WEIGHT = {
  cereza: 1,
  despulpado: 2,
  seco: 5,
};
const DEFAULT_STAGE = 'cereza';

/** kg de cereza equivalente de un bache. */
function cherryEquivalent(kgInput, entryStage) {
  const kg = Number(kgInput);
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  const w = STAGE_WEIGHT[String(entryStage || DEFAULT_STAGE).toLowerCase()];
  return r2(kg * (w == null ? STAGE_WEIGHT[DEFAULT_STAGE] : w));
}

/**
 * Producción: 60 % del bono, se gana desde el 90 % de la meta.
 *
 * Por debajo del 90 % el cumplimiento es CERO, no proporcional. Es un
 * umbral, no una rampa desde el origen.
 */
function productionScore(kgAchieved, kgTarget) {
  const a = Number(kgAchieved) || 0;
  const t = Number(kgTarget) || 0;
  if (t <= 0) return { pct: null, cumple: null, razon: 'sin meta' };
  const pct = r2((a / t) * 100);
  if (pct >= 100) return { pct, cumple: 100, razon: 'meta alcanzada' };
  if (pct >= 90) return { pct, cumple: pct, razon: 'proporcional' };
  return { pct, cumple: 0, razon: 'por debajo del 90 %' };
}

/**
 * Rotación: 40 % del bono, se gana desde el 95 % de cumplimiento.
 *
 * Acá MENOS es mejor: la meta es un techo de días, no un piso. Llegar
 * a 30 días con meta 35 es 100 %, no 86 %.
 *
 * El PDF dice "cumplimiento proporcional si se pasa de los 40 días",
 * así que 40 es el punto donde el cumplimiento llega a cero.
 */
function rotationScore(daysAvg, daysTarget, zeroAt = 40) {
  const d = Number(daysAvg);
  const t = Number(daysTarget) || 0;
  if (!Number.isFinite(d) || d <= 0) return { pct: null, cumple: null, razon: 'sin lotes cerrados' };
  if (t <= 0) return { pct: null, cumple: null, razon: 'sin meta' };
  if (d <= t) return { pct: 100, cumple: 100, razon: 'dentro de la meta' };
  if (d >= zeroAt) return { pct: 0, cumple: 0, razon: `se pasó de ${zeroAt} días` };
  // Entre la meta y el punto cero, baja en línea recta.
  const pct = r2(((zeroAt - d) / (zeroAt - t)) * 100);
  return { pct, cumple: pct >= 95 ? pct : 0, razon: pct >= 95 ? 'proporcional' : 'por debajo del 95 %' };
}

/**
 * Calidad: qué porcentaje del VOLUMEN está sobre cada umbral.
 *
 * Pesa por kg, no por bache: un lote de 2.000 kg con 88 puntos no
 * puede valer lo mismo que uno de 20 kg.
 *
 * Solo entran los baches que TIENEN puntaje. Contar como reprobado
 * lo que nadie cató mezclaría "malo" con "sin medir", y son cosas
 * distintas.
 */
// `salarios` es el BONO BASE que pone en juego cada nivel. La
// calidad no suma al bono: define cuanto hay para ganar. Produccion
// y rotacion dicen que FRACCION de esa base se gana.
//
// Sin nivel no hay base, y el bono es CERO por mucho que se haya
// producido. Es la regla que mas mueve el resultado y la que el
// tablero no reflejaba.
//
// El ultimo no es un nivel: es un premio aparte, plano, que se suma
// completo si se logra — no se multiplica por el cumplimiento.
const QUALITY_LEVELS = [
  { nivel: 1, minScore: 86, minShare: 80, etiqueta: 'Nivel 1', salarios: 1 },
  { nivel: 2, minScore: 87, minShare: 60, etiqueta: 'Nivel 2', salarios: 2 },
  { nivel: 3, minScore: 88, minShare: 20, etiqueta: 'Nivel 3', salarios: 3 },
  { nivel: 4, minScore: 90, minShare: 10, etiqueta: 'Bono adicional', salarios: 0, extra: 1.5 },
];

function qualityScore(lots, { humidityPenalty = 0 } = {}) {
  const conScore = (lots || []).filter((l) => num(l.score) !== null);
  const kgTotal = r2(conScore.reduce((s, l) => s + (Number(l.kg) || 0), 0));
  const kgSinScore = r2((lots || [])
    .filter((l) => num(l.score) === null)
    .reduce((s, l) => s + (Number(l.kg) || 0), 0));

  const niveles = QUALITY_LEVELS.map((lv) => {
    if (kgTotal <= 0) {
      return { ...lv, kg: 0, share: null, cumple: false };
    }
    // El castigo por humedad se aplica al cierre del trimestre, sobre
    // el puntaje, no sobre el volumen.
    const kg = r2(conScore
      .filter((l) => (num(l.score) - humidityPenalty) >= lv.minScore)
      .reduce((s, l) => s + (Number(l.kg) || 0), 0));
    const share = r2((kg / kgTotal) * 100);
    return { ...lv, kg, share, cumple: share >= lv.minShare };
  });

  // Las BANDAS son lo que la barra segmentada dibuja: cada bache cae
  // en una sola, y juntas suman el volumen catado. Los niveles de
  // arriba son acumulados (>= 86 incluye los de 88), asi que no
  // sirven para una barra: sus partes se solaparian.
  const CORTES = [
    { clave: 'n3',    etiqueta: '>= 88',      min: 88,  max: null },
    { clave: 'n2',    etiqueta: '87 - 87,9',  min: 87,  max: 88 },
    { clave: 'n1',    etiqueta: '86 - 86,9',  min: 86,  max: 87 },
    { clave: 'bajo',  etiqueta: 'bajo 86',    min: null, max: 86 },
  ];
  const bandas = CORTES.map((b) => {
    const kg = r2(conScore.filter((l) => {
      const s = num(l.score) - humidityPenalty;
      return (b.min === null || s >= b.min) && (b.max === null || s < b.max);
    }).reduce((s2, l) => s2 + (Number(l.kg) || 0), 0));
    return { ...b, kg, share: kgTotal > 0 ? r2((kg / kgTotal) * 100) : null };
  });

  return { kg_con_puntaje: kgTotal, kg_sin_puntaje: kgSinScore, niveles, bandas };
}

/**
 * El castigo de humedad: −1 punto por cada 2 % del volumen con café
 * HÚMEDO, sobre 12 %.
 *
 * El documento dice "fuera del rango 10–12 %", en ambas direcciones.
 * Los datos de 2026 mostraron por qué eso no funciona: de los 97.499
 * kg fuera de rango, el 98 % estaba por DEBAJO del 10 %. Café más
 * seco no es un defecto — es más seguro de almacenar; el riesgo real
 * es el húmedo, que se fermenta y se pica en bodega.
 *
 * Con la lectura literal, el castigo llegaba a 16,7 puntos en Q3 y
 * tumbaba un lote de 88 a 71: ningún trimestre de 2026 alcanzaba
 * ningún nivel, y un indicador al que nadie puede llegar deja de
 * mover a la gente.
 *
 * El seco se sigue reportando aparte, para no perder la señal.
 *
 * ── LO QUE NO SE IMPLEMENTA, A PROPOSITO ──────────────────────
 * El documento trae una SEGUNDA regla de ajuste: −1 punto SCA por
 * factor de rendimiento sobre el limite (naturales > 140, honeys >
 * 105, lavados > 94), proporcional a los kg fuera de rango.
 *
 * NO se aplica. Es una decision del negocio, no un olvido: si lees
 * el PDF y ves que falta, no la agregues sin preguntar. Ahora que
 * la calidad MULTIPLICA el bono, bajar puntajes puede tumbar un
 * nivel entero y dejar un trimestre en cero.
 */
const HUMIDITY_MIN = 10;   // referencia: bajo esto se reporta, no castiga
const HUMIDITY_MAX = 12;   // sobre esto SÍ castiga

function humidityPenalty(lots) {
  const conDato = (lots || []).filter((l) => num(l.humidity) !== null);
  const kgTotal = conDato.reduce((s, l) => s + (Number(l.kg) || 0), 0);
  if (kgTotal <= 0) {
    return { pct_fuera: null, castigo: 0, kg_fuera: 0, kg_medidos: 0,
             kg_humedo: 0, kg_seco: 0, pct_humedo: null, pct_seco: null };
  }
  const kgHumedo = conDato
    .filter((l) => num(l.humidity) > HUMIDITY_MAX)
    .reduce((s, l) => s + (Number(l.kg) || 0), 0);
  const kgSeco = conDato
    .filter((l) => num(l.humidity) < HUMIDITY_MIN)
    .reduce((s, l) => s + (Number(l.kg) || 0), 0);
  const pctHumedo = (kgHumedo / kgTotal) * 100;
  return {
    kg_medidos: r2(kgTotal),
    kg_humedo: r2(kgHumedo),
    kg_seco: r2(kgSeco),
    pct_humedo: r2(pctHumedo),
    pct_seco: r2((kgSeco / kgTotal) * 100),
    // Se mantienen por compatibilidad: "fuera" ahora es solo lo húmedo.
    kg_fuera: r2(kgHumedo),
    pct_fuera: r2(pctHumedo),
    castigo: r2(pctHumedo / 2),     // cada 2 % de café húmedo = 1 punto
  };
}

/**
 * Un número de verdad, o null.
 *
 * Number(null) es 0, y 0 es finito: sin este guardia, un bache sin
 * puntaje se cuela al cálculo como si hubiera catado cero, y uno sin
 * humedad medida como si tuviera 0 % — fuera de rango, castigando a
 * la planta por un dato que nadie tomó.
 */
/**
 * El bono del trimestre, EN SALARIOS.
 *
 *   salarios = (produccion x 0,60 + rotacion x 0,40) x salarios del nivel
 *              + 1,5 si se logro el bono adicional (plano)
 *
 * `cumple` de produccion y rotacion son PUNTOS de 0 a 100, no un
 * si/no: un 95 proporcional paga el 95% de su peso.
 *
 * Devuelve tambien `pct_cumplimiento`, que es lo que el tablero
 * venia mostrando como "el bono". No lo era: era la fraccion que se
 * gana de una base que puede ser cero.
 */
function bonusSalaries({ produccion, rotacion, calidad }) {
  const pts = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? 0 : Number(v) / 100);
  const pct = r2(pts(produccion && produccion.cumple) * 60 + pts(rotacion && rotacion.cumple) * 40);

  const niveles = (calidad && calidad.niveles) || [];
  // El nivel alcanzado es el MAS ALTO que cumple, y los niveles son
  // acumulativos: llegar a Nivel 3 pone 3 salarios en juego.
  const alcanzado = [...niveles]
    .filter((n) => n.cumple && n.salarios > 0)
    .sort((a, b) => b.nivel - a.nivel)[0] || null;
  const base = alcanzado ? alcanzado.salarios : 0;

  const adicional = niveles.find((n) => n.extra && n.cumple) || null;
  const extra = adicional ? adicional.extra : 0;

  // Sin volumen catado no se puede decir que la calidad fallo: no se
  // midio. Es distinto de "se midio y no alcanzo".
  const sinMedir = !calidad || !(calidad.kg_con_puntaje > 0);

  return {
    pct_cumplimiento: pct,
    nivel: alcanzado ? alcanzado.nivel : null,
    nivel_etiqueta: alcanzado ? alcanzado.etiqueta : (sinMedir ? null : 'ninguno'),
    salarios_base: base,
    bono_adicional: extra,
    salarios: r2((pct / 100) * base + extra),
    sin_calidad_medida: sinMedir,
  };
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function r2(n) { return Math.round(Number(n) * 100) / 100; }

module.exports = {
  bonusSalaries,
  num,
  STAGE_WEIGHT, DEFAULT_STAGE, QUALITY_LEVELS,
  HUMIDITY_MIN, HUMIDITY_MAX,
  cherryEquivalent, productionScore, rotationScore,
  qualityScore, humidityPenalty,
};
