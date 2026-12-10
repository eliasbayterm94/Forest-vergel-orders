'use strict';

// Validación de los campos de una recepción, en un solo lugar.
//
// La usan crear Y editar, sobre el conjunto COMPLETO de campos: varias
// reglas son cruzadas (la cadena de pesaje tiene que cuadrar, el café
// propio no va a un pool), así que validar un parche suelto no sirve.
// Editar mezcla los campos nuevos sobre la fila actual y valida el
// resultado, no el parche.
//
// Tener esto en dos sitios es como una pantalla termina aceptando lo
// que la otra rechaza.

const STAGES = new Set(['cereza', 'despulpado', 'seco']);
const MEASUREMENTS = new Set(['weighed', 'estimated']);

// Lona vacía estándar. Se guarda por recepción, así que cambiar el
// estándar después no reescribe la aritmética de una entrega ya hecha.
const DEFAULT_TARE_PER_SACK_KG = 0.35;

const optNum = (v) => (v == null || v === '' ? null : Number(v));

/**
 * @param {object} input  el conjunto COMPLETO de campos
 * @returns {{ok:boolean, errors:string[], values:object}}
 */
function validateReceptionFields(input) {
  const b = input || {};
  const errors = [];

  const supplier_id = b.supplier_id;
  if (!supplier_id) errors.push('supplier_id requerido');

  const received_date = typeof b.received_date === 'string'
    ? b.received_date.slice(0, 10) : b.received_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(received_date || '')) {
    errors.push('received_date debe ser YYYY-MM-DD');
  }

  const entry_stage = b.entry_stage;
  if (!STAGES.has(entry_stage)) errors.push('entry_stage debe ser cereza, despulpado o seco');

  const kg_gross = Number(b.kg_gross);
  if (!Number.isFinite(kg_gross) || kg_gross <= 0) errors.push('kg_gross debe ser > 0');

  // Pesaje: opcional, pero todo o nada — una cadena a la que le falta un
  // eslabón no se puede verificar.
  const kg_scale_gross = optNum(b.kg_scale_gross);
  const sacks_count = optNum(b.sacks_count);
  let tare_per_sack_kg = optNum(b.tare_per_sack_kg);

  const weighingParts = [kg_scale_gross, sacks_count].filter((v) => v != null).length;
  if (weighingParts === 1) {
    errors.push('Para el detalle de pesaje hacen falta kg_scale_gross y sacks_count juntos');
  }
  if (kg_scale_gross != null && (!Number.isFinite(kg_scale_gross) || kg_scale_gross <= 0)) {
    errors.push('kg_scale_gross debe ser > 0');
  }
  if (sacks_count != null && (!Number.isInteger(sacks_count) || sacks_count < 0)) {
    errors.push('sacks_count debe ser un entero >= 0');
  }
  if (weighingParts === 2) {
    if (tare_per_sack_kg == null) tare_per_sack_kg = DEFAULT_TARE_PER_SACK_KG;
    if (!Number.isFinite(tare_per_sack_kg) || tare_per_sack_kg < 0 || tare_per_sack_kg > 5) {
      errors.push('tare_per_sack_kg debe estar entre 0 y 5');
    } else {
      const expected = Math.round((kg_scale_gross - sacks_count * tare_per_sack_kg) * 100) / 100;
      if (expected <= 0) {
        errors.push('La tara de las lonas se come toda la entrega: revisa lonas o peso en balanza');
      } else if (Math.abs(expected - kg_gross) > 0.01) {
        errors.push(`Los kg de café deben ser ${expected.toFixed(2)} `
          + `(balanza ${kg_scale_gross} − ${sacks_count} lonas × ${tare_per_sack_kg})`);
      }
    }
  } else {
    tare_per_sack_kg = null;
  }

  // Calidad: trazabilidad pura, nada de esto entra al costeo.
  const cherry_to_pulped_ratio = optNum(b.cherry_to_pulped_ratio);
  if (cherry_to_pulped_ratio != null
      && (!Number.isFinite(cherry_to_pulped_ratio) || cherry_to_pulped_ratio <= 0 || cherry_to_pulped_ratio > 1)) {
    errors.push('cherry_to_pulped_ratio debe ser una fracción entre 0 y 1 (0.544 = 54.4%)');
  }
  const brix_pct = optNum(b.brix_pct);
  if (brix_pct != null && (!Number.isFinite(brix_pct) || brix_pct < 0 || brix_pct > 100)) {
    errors.push('brix_pct debe estar entre 0 y 100');
  }
  const ph = optNum(b.ph);
  if (ph != null && (!Number.isFinite(ph) || ph < 0 || ph > 14)) {
    errors.push('ph debe estar entre 0 y 14');
  }

  let price_per_kg = null;
  if (b.price_per_kg != null && b.price_per_kg !== '') {
    price_per_kg = Number(b.price_per_kg);
    if (!Number.isFinite(price_per_kg) || price_per_kg < 0) errors.push('price_per_kg debe ser >= 0');
  }

  let discount_pct = 0;
  if (b.discount_pct != null && b.discount_pct !== '') {
    discount_pct = Number(b.discount_pct);
    if (!Number.isFinite(discount_pct) || discount_pct < 0 || discount_pct > 1) {
      errors.push('discount_pct debe estar entre 0 y 1');
    }
  }

  const pool_key = b.pool_key
    ? String(b.pool_key).trim().toLowerCase().slice(0, 60) || null : null;

  // Un pool promedia lo que se PAGÓ. El café propio no lleva precio por
  // diseño (lo cobra T2 en la salida en seco), así que meterlo a un pool
  // arrastraría el promedio y subcostearía todo lo que saliera de ahí.
  if (pool_key && price_per_kg == null) {
    errors.push(
      'El café propio no va a un pool: el pool promedia lo que se pagó, y el propio se costea con '
      + 'la tarifa T2. Déjalo como "Identificado (sin pool)".',
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    values: {
      supplier_id, received_date, entry_stage, kg_gross,
      kg_scale_gross, sacks_count, tare_per_sack_kg,
      cherry_to_pulped_ratio, brix_pct, ph,
      price_per_kg, discount_pct, pool_key,
    },
  };
}

/** Valida el bloque de flotes. kg === 0 significa "borrar los flotes". */
function validateByproduct(bp, { kg_gross, entry_stage }) {
  if (!bp || bp.kg == null || bp.kg === '') return { ok: true, value: null };

  const kg = Number(bp.kg);
  if (!Number.isFinite(kg) || kg < 0) return { ok: false, error: 'byproduct.kg debe ser >= 0' };
  if (kg === 0) return { ok: true, value: { kg: 0 } };          // borrar
  if (kg >= Number(kg_gross)) {
    return { ok: false, error: 'byproduct.kg no puede ser >= kg_gross (no quedaría café usable)' };
  }
  if (!MEASUREMENTS.has(bp.measurement)) {
    return { ok: false, error: "byproduct.measurement debe ser 'weighed' o 'estimated'" };
  }
  const measured_stage = bp.measured_stage || entry_stage;
  if (!STAGES.has(measured_stage)) return { ok: false, error: 'byproduct.measured_stage inválido' };

  return {
    ok: true,
    value: {
      kg, measurement: bp.measurement, measured_stage,
      kind: bp.kind ? String(bp.kind).trim().slice(0, 40) : 'floaters',
      notes: bp.notes ? String(bp.notes).trim().slice(0, 500) || null : null,
    },
  };
}

module.exports = {
  validateReceptionFields, validateByproduct,
  STAGES, MEASUREMENTS, DEFAULT_TARE_PER_SACK_KG,
};
