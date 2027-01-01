'use strict';

const { isMissingTable } = require('./costingData');

/**
 * Validar y guardar puntajes de catación.
 *
 * Vive acá y no dentro de un endpoint porque lo usan dos: el que
 * guarda uno y el que guarda una tabla entera. Con la regla escrita
 * dos veces, la primera corrección deja las dos versiones distintas
 * y el masivo empieza a aceptar lo que el individual rechaza.
 */

/** Qué puede cargar cada rol. Finca y Forest cargan cada uno el suyo. */
function puedeCargar(role, source) {
  return role === 'admin' || role === source;
}

/**
 * Revisa una fila SIN tocar la base. Devuelve { ok, error, code, row }.
 * La fecha por defecto es hoy.
 */
function validarFila(fila, { role, hoy }) {
  const lotId = fila && fila.production_lot_id;
  if (!lotId) return { ok: false, code: 'LOT_REQUIRED', error: 'production_lot_id requerido' };

  const source = String((fila && fila.source) || '').toLowerCase();
  if (source !== 'finca' && source !== 'forest') {
    return { ok: false, code: 'INVALID_SOURCE', error: 'source debe ser finca o forest' };
  }
  if (!puedeCargar(role, source)) {
    return { ok: false, code: 'WRONG_SOURCE_FOR_ROLE',
             error: `El perfil ${role} no puede cargar el puntaje de ${source}.` };
  }

  // Number(null) y Number('') son CERO, y cero es un puntaje valido
  // (0 a 100). Sin este guardia, una celda que el catador dejo en
  // blanco se guarda como 0 puntos — que en el KPI se lee como cafe
  // pesimo, no como "sin catar". En una tabla de carga masiva, las
  // celdas en blanco son la norma, no la excepcion.
  if (fila.score === null || fila.score === undefined || fila.score === '') {
    return { ok: false, code: 'SCORE_REQUIRED', error: 'falta el puntaje' };
  }
  const score = Number(fila.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    return { ok: false, code: 'INVALID_SCORE', error: 'score debe estar entre 0 y 100' };
  }

  const cuppedOn = fila.cupped_on || hoy;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cuppedOn)) {
    return { ok: false, code: 'INVALID_DATE', error: 'cupped_on debe ser YYYY-MM-DD' };
  }
  // Una catación con fecha futura es un error de digitación: nadie
  // cata mañana. Y la fecha sustenta el KPI del trimestre.
  if (cuppedOn > hoy) {
    return { ok: false, code: 'FUTURE_DATE', error: 'la fecha de catación no puede ser futura' };
  }

  return {
    ok: true,
    row: {
      production_lot_id: lotId,
      lot_partial_id: fila.lot_partial_id || null,
      source,
      score,
      cupped_on: cuppedOn,
      notes: fila.notes || null,
    },
  };
}

/**
 * El parcial, si lo mandan, tiene que ser DE ESE bache: un puntaje
 * colgado del parcial equivocado ensucia dos lotes.
 * Devuelve un Map id -> production_lot_id de los que existen.
 */
async function parcialesDe(sb, ids) {
  const out = new Map();
  const unicos = [...new Set((ids || []).filter(Boolean))];
  if (unicos.length === 0) return out;
  const { data, error } = await sb.from('lot_partials')
    .select('id, production_lot_id').in('id', unicos);
  if (error && !isMissingTable(error)) throw new Error(error.message);
  for (const p of data || []) out.set(p.id, p.production_lot_id);
  return out;
}

/**
 * Guarda una fila ya validada. Los índices únicos son PARCIALES (uno
 * para el bache entero y otro para los parciales, porque NULL no es
 * igual a NULL), así que onConflict no sirve: se mira primero.
 */
async function guardarFila(sb, row, actor) {
  const conFecha = { ...row, updated_by: actor, updated_at: new Date().toISOString() };

  let lookup = sb.from('lot_quality_scores')
    .select('id').eq('production_lot_id', row.production_lot_id).eq('source', row.source);
  lookup = row.lot_partial_id
    ? lookup.eq('lot_partial_id', row.lot_partial_id)
    : lookup.is('lot_partial_id', null);
  const existing = await lookup.maybeSingle();
  if (existing.error) {
    if (isMissingTable(existing.error)) return { table_missing: true };
    throw new Error(existing.error.message);
  }

  if (existing.data) {
    const { data, error } = await sb.from('lot_quality_scores')
      .update(conFecha).eq('id', existing.data.id).select('*').single();
    if (error) throw new Error(error.message);
    return { score: data, creado: false };
  }
  const { data, error } = await sb.from('lot_quality_scores')
    .insert({ ...conFecha, created_by: actor }).select('*').single();
  if (error) {
    if (isMissingTable(error)) return { table_missing: true };
    throw new Error(error.message);
  }
  return { score: data, creado: true };
}

function hoyISO() { return new Date().toISOString().slice(0, 10); }

module.exports = { puedeCargar, validarFila, parcialesDe, guardarFila, hoyISO };
