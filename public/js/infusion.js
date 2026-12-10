// Sobre qué peso se calcula el % de infusión.
//
// El porcentaje se refiere al peso del café que de verdad va a entrar en
// contacto con la infusión, y eso depende del proceso:
//
//   Honey + cereza fresca  →  la cereza se despulpa ANTES de fermentar,
//                             así que el % va sobre el peso despulpado:
//                             cereza / 2.1
//   Natural + cereza fresca → la cereza fermenta entera, así que el %
//                             va directo sobre la cereza
//   Entra ya despulpado o seco → el peso ya es el correcto, directo
//
// Antes se aplicaba el % al peso de entrada sin mirar el proceso, así
// que un Honey que entra en cereza mostraba un insumo 2.1 veces mayor
// al real.
//
// El dato es informativo: nada en el backend calcula kg a partir del
// porcentaje, solo se guarda y se muestra. Pero se muestra en dos
// pantallas, y con el cálculo repetido en cada una se habrían
// desincronizado.

// Cereza fresca a café despulpado. Fijo a propósito: la conversión real
// se mide por entrega (cherry_to_pulped_ratio en la recepción), pero
// este número es para una estimación en pantalla, no para costear.
export const CHERRY_TO_PULPED_DIVISOR = 2.1;

/**
 * El peso sobre el que se aplica el % de infusión.
 *
 * @param {number} kgInput        kg de la etapa de entrada
 * @param {string} processingStage 'cereza' | 'despulpado' | 'seco'
 * @param {string} processType    'Natural' | 'Honey' | 'Lavado'
 * @returns {{kg: number, divided: boolean}}
 */
export function infusionBaseKg(kgInput, processingStage, processType) {
  const kg = Number(kgInput);
  if (!Number.isFinite(kg) || kg <= 0) return { kg: 0, divided: false };

  // Solo Honey entrando en cereza: en Natural la cereza fermenta
  // entera, y si entra ya despulpada o seca el peso ya es el bueno.
  if (processingStage === 'cereza' && processType === 'Honey') {
    return { kg: Math.round((kg / CHERRY_TO_PULPED_DIVISOR) * 100) / 100, divided: true };
  }
  return { kg: Math.round(kg * 100) / 100, divided: false };
}

/** Los kg de insumo que salen de aplicar el % sobre esa base. */
export function infusionAmountKg(kgInput, pct, processingStage, processType) {
  const base = infusionBaseKg(kgInput, processingStage, processType);
  const p = Number(pct);
  if (!(base.kg > 0) || !Number.isFinite(p) || p <= 0) {
    return { kg: 0, base: base.kg, divided: base.divided };
  }
  return {
    kg: Math.round((base.kg * p / 100) * 100) / 100,
    base: base.kg,
    divided: base.divided,
  };
}

/**
 * La etapa de entrada de un bache, deducida de cuál campo de kg trae.
 * Los baches viejos no siempre guardan processing_stage.
 */
export function stageOfLot(lot) {
  if (!lot) return null;
  if (lot.processing_stage) return lot.processing_stage;
  if (lot.kg_cherry_input != null) return 'cereza';
  if (lot.kg_despulpado_input != null) return 'despulpado';
  if (lot.kg_dried_output != null) return 'seco';
  return null;
}
