// Cuándo el factor de conversión de un bache se sale de lo normal.
//
// conversion_factor = kg de materia inicial por cada kg de café seco.
//
// Depende MUCHO de la etapa de entrada: un bache que entra en cereza
// da ~3,5×, uno que entra despulpado ~2× y uno que entra seco ~1×.
// Comparar todo contra un solo rango pintaría de rojo baches que
// están perfectos, y una alerta que se equivoca se deja de mirar.
//
// También depende del proceso, y en la dirección que uno esperaría:
// el Natural seca la cereza entera y retiene más masa, así que
// necesita MENOS cereza por kilo seco que el Honey o el Lavado, que
// le quitan la pulpa antes de secar.
//
// Los números salen de los 597 baches de El Vergel (percentiles 10 y
// 90 de cada grupo): dejan fuera el 20 % más extremo, que es donde
// viven los errores de digitación, sin marcar como anormal la
// variación natural del proceso.
//
// Los extremos que esto atrapa son reales: hay baches con conversión
// de 20,83 y de 0,88. Veinte kilos de cereza por uno de seco no
// existe, y uno por uno tampoco.

/** Rango normal por proceso y etapa de entrada. */
export const CONVERSION_RANGES = {
  // proceso       etapa          [mín, máx]     de dónde sale
  'Natural|cereza':      [2.7, 4.3],   // n=341, mediana 3,48 · p10-p90
  'Honey|cereza':        [4.4, 5.9],   // n=164, mediana 5,07 · p10-p90
  // Lavado NO usa sus percentiles. De 28 baches, el p10 da 1,00: al
  // menos tres tienen la conversión en ~1, que entrando en cereza es
  // imposible (no se perdió nada de masa). Tomar ese p10 como mínimo
  // haría que esos baches rotos nunca se marquen — sería usar el
  // error para definir lo normal. El rango se ancla en la mediana
  // (4,36) con la amplitud que muestran Natural y Honey.
  'Lavado|cereza':       [3.6, 6.0],   // n=28, mediana 4,36 · anclado
  'Natural|despulpado':  [1.6, 2.6],
  'Honey|despulpado':    [1.6, 2.6],
  'Lavado|despulpado':   [1.6, 2.8],
  'Natural|seco':        [1.0, 1.4],
  'Honey|seco':          [1.0, 1.4],
  'Lavado|seco':         [1.0, 1.4],
};

export const DEFAULT_STAGE = 'cereza';

/**
 * ¿El factor está dentro de lo normal?
 *
 * Devuelve 'sin_rango' cuando no hay con qué comparar — una mezcla,
 * un proceso nuevo — en vez de inventar un veredicto. Pintar de rojo
 * algo que no se pudo evaluar es peor que no pintarlo.
 *
 * @returns {{estado:'ok'|'alto'|'bajo'|'sin_rango'|'sin_dato',
 *            min:number|null, max:number|null}}
 */
export function conversionVerdict(factor, processType, entryStage) {
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) {
    return { estado: 'sin_dato', min: null, max: null };
  }
  const stage = String(entryStage || DEFAULT_STAGE).toLowerCase();
  const key = `${processType}|${stage}`;
  const range = CONVERSION_RANGES[key];
  if (!range) return { estado: 'sin_rango', min: null, max: null };
  const [min, max] = range;
  if (f < min) return { estado: 'bajo', min, max };
  if (f > max) return { estado: 'alto', min, max };
  return { estado: 'ok', min, max };
}

/** Qué decirle al operario cuando se sale. */
export function conversionHint(v) {
  if (!v || v.estado === 'ok' || v.estado === 'sin_dato') return null;
  if (v.estado === 'sin_rango') return 'Sin rango definido para este proceso y etapa.';
  return v.estado === 'alto'
    ? `Alto: lo normal es ${v.min}× a ${v.max}×. Entró mucha materia para el seco que salió — `
      + 'revisa el peso de entrada o si hubo pérdida en el proceso.'
    : `Bajo: lo normal es ${v.min}× a ${v.max}×. Salió mucho seco para la materia que entró — `
      + 'revisa el peso seco o el de entrada.';
}
