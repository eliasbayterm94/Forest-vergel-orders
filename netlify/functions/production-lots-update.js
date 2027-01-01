'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { validateDryingLocations } = require('./_lib/dryingTypes');
const { validateFermentationTanks } = require('./_lib/fermentationTanks');
const { validateFermentationTypes, reconcileSecadoDirecto } = require('./_lib/fermentationTypes');
const { validatePrefermentationHours } = require('./_lib/prefermentation');
const { ok, badReq, conflict, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { inputToGreen, INPUT_STAGE_DIVISORS } = require('./_lib/processYields');
const { checkDriedPlausibility } = require('./_lib/plausibility');

/**
 * POST /production-lots-update  (finca, admin)
 * Body: { lot_id, fields }
 * Updatable fields (whitelist):
 *   bache_code, start_date, kg_input_initial, notes,
 *   process_type, fermentation_hours,
 *   drying_start_date, ready_date, delivered_date,
 *   kg_dried_output, factor_rendimiento, kg_green_actual,
 *   infusion_id, infusion_pct
 *
 * variety_ids: opcional, lista completa. Si viene reemplaza la
 * relación production_lot_varieties (delete + insert) para el bache.
 *
 * Status changes go through production-lots-update-status.
 */
const ALLOWED = new Set([
  'bache_code', 'start_date', 'kg_input_initial', 'notes',
  'process_type', 'fermentation_hours', 'prefermentation_hours',
  'fermentation_tanks', 'fermentation_types',
  'fermentation_start_at', 'drying_start_at',
  'drying_start_date', 'drying_locations',
  'ready_date', 'delivered_date',
  'kg_dried_output', 'factor_rendimiento', 'kg_green_actual',
  'final_humidity',
  'infusion_id', 'infusion_pct',
  'warehouse_location',
]);
const PROCESS_TYPES = new Set(['Natural', 'Honey', 'Lavado']);

exports.handler = requireAuth(['finca', 'admin'], async (event) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const lot_id = body.lot_id;
  if (!lot_id) return badReq('lot_id required', 'LOT_ID_REQUIRED');
  const fields = body.fields || {};
  const varietyIds = Array.isArray(body.variety_ids) ? [...new Set(body.variety_ids)] : null;

  const update = {};
  for (const k of Object.keys(fields)) {
    if (ALLOWED.has(k)) update[k] = fields[k];
  }
  if (Object.keys(update).length === 0 && varietyIds === null) {
    return badReq('No updatable fields provided', 'NO_FIELDS');
  }

  if (update.bache_code != null) {
    update.bache_code = String(update.bache_code).trim();
    if (!update.bache_code) return badReq('bache_code cannot be empty', 'BACHE_CODE_REQUIRED');
    if (update.bache_code.length > 60) return badReq('bache_code too long (max 60)', 'BACHE_CODE_TOO_LONG');
  }
  if (update.start_date != null && !/^\d{4}-\d{2}-\d{2}$/.test(update.start_date)) {
    return badReq('start_date must be YYYY-MM-DD', 'INVALID_DATE');
  }
  if (update.kg_input_initial != null) {
    const n = Number(update.kg_input_initial);
    if (!Number.isFinite(n) || n <= 0) return badReq('kg_input_initial must be > 0', 'INVALID_KG');
    update.kg_input_initial = n;
  }
  if (update.process_type != null && !PROCESS_TYPES.has(update.process_type)) {
    return badReq('process_type inválido', 'INVALID_PROCESS');
  }
  if (update.fermentation_hours != null) {
    const n = Number(update.fermentation_hours);
    if (!Number.isFinite(n) || n < 0) return badReq('fermentation_hours must be >= 0', 'INVALID_HOURS');
    update.fermentation_hours = n;
  }
  // Humedad final de la matriz (0-100)
  if (update.final_humidity !== undefined && update.final_humidity !== null && update.final_humidity !== '') {
    const n = Number(update.final_humidity);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      return badReq('final_humidity debe estar entre 0 y 100', 'INVALID_HUMIDITY');
    }
    update.final_humidity = Math.round(n * 100) / 100;
  } else if (update.final_humidity === '') {
    update.final_humidity = null;
  }
  // Marquesinas de secado: validadas más abajo contra drying_types
  // dinámica (ver bloque después de getSupabase()).
  // Pesos al cerrar el bache
  for (const f of ['kg_dried_output', 'factor_rendimiento', 'kg_green_actual']) {
    if (update[f] !== undefined && update[f] !== null && update[f] !== '') {
      const n = Number(update[f]);
      if (!Number.isFinite(n) || n < 0) return badReq(`${f} debe ser >= 0`, 'INVALID_KG');
      update[f] = n;
    } else if (update[f] === '') {
      update[f] = null;
    }
  }
  // Validar fechas de etapa
  for (const f of ['drying_start_date', 'ready_date', 'delivered_date']) {
    if (update[f] != null && update[f] !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(update[f])) {
      return badReq(`${f} must be YYYY-MM-DD`, 'INVALID_DATE');
    }
    if (update[f] === '') update[f] = null;
  }
  if (varietyIds !== null && varietyIds.length === 0) {
    return badReq('Al menos una variedad es requerida', 'VARIETIES_REQUIRED');
  }

  // Infusion: ambos o ninguno (consistente con el CHECK de la BD)
  const hasInfId  = Object.prototype.hasOwnProperty.call(update, 'infusion_id');
  const hasInfPct = Object.prototype.hasOwnProperty.call(update, 'infusion_pct');
  if (hasInfId || hasInfPct) {
    const id  = update.infusion_id;
    const pct = update.infusion_pct == null ? null : Number(update.infusion_pct);
    const both = (id != null && id !== '') && (pct != null);
    const none = (id == null || id === '') && (pct == null);
    if (!both && !none) {
      return badReq('infusion_id e infusion_pct deben actualizarse juntos', 'INFUSION_INCONSISTENT');
    }
    if (both && (!Number.isFinite(pct) || pct <= 0 || pct > 100)) {
      return badReq('infusion_pct debe estar en (0, 100]', 'INFUSION_PCT_RANGE');
    }
    update.infusion_id  = none ? null : id;
    update.infusion_pct = none ? null : pct;
  }

  const sb = getSupabase();

  if (update.drying_locations !== undefined && update.drying_locations !== null) {
    let result;
    try { result = await validateDryingLocations(sb, update.drying_locations); }
    catch (e) { return serverErr('Drying types lookup failed', e.message); }
    if (!result.ok) return badReq(result.message, 'INVALID_LOCATIONS');
    update.drying_locations = result.locations;
  }
  if (update.fermentation_tanks !== undefined && update.fermentation_tanks !== null) {
    let result;
    try { result = await validateFermentationTanks(sb, update.fermentation_tanks); }
    catch (e) { return serverErr('Fermentation tanks lookup failed', e.message); }
    if (!result.ok) return badReq(result.message, 'INVALID_TANKS');
    update.fermentation_tanks = result.tanks;
  }
  if (update.fermentation_types !== undefined && update.fermentation_types !== null) {
    let result;
    try { result = await validateFermentationTypes(sb, update.fermentation_types); }
    catch (e) { return serverErr('Fermentation types lookup failed', e.message); }
    if (!result.ok) return badReq(result.message, 'INVALID_FERM_TYPES');
    update.fermentation_types = result.types;
  }
  if (update.prefermentation_hours !== undefined) {
    const r = validatePrefermentationHours(update.prefermentation_hours);
    if (!r.ok) return badReq(r.message, 'INVALID_PREFERM_HOURS');
    update.prefermentation_hours = r.value;
  }

  // Invariante "Secado directo" ⟺ fermentation_hours = 0, evaluado
  // sobre el estado RESULTANTE: lo que trae el update, y para lo que
  // no trae, lo que ya tiene la fila. Solo corre si el update toca
  // alguno de los dos campos — así no reescribimos tipos en ediciones
  // que no tienen nada que ver.
  const touchesFerm = update.fermentation_hours !== undefined
                   || update.fermentation_types !== undefined;
  if (touchesFerm) {
    const { data: cur, error: curErr } = await sb
      .from('production_lots')
      .select('fermentation_hours, fermentation_types')
      .eq('id', lot_id).maybeSingle();
    if (curErr) return serverErr('Lot lookup failed', curErr.message);
    if (!cur) return notFound('Lot not found');

    const resultingHours = update.fermentation_hours !== undefined
      ? Number(update.fermentation_hours)
      : Number(cur.fermentation_hours);
    const resultingTypes = update.fermentation_types !== undefined
      ? update.fermentation_types
      : (cur.fermentation_types || []);

    const rec = reconcileSecadoDirecto(resultingTypes, resultingHours, {
      typesExplicit: update.fermentation_types !== undefined,
    });
    if (!rec.ok) return badReq(rec.message, 'FERM_TYPE_HOURS_MISMATCH');

    // Solo persistimos los tipos si cambiaron respecto de la fila.
    const before = (cur.fermentation_types || []).join('\u0000');
    if (rec.types.join('\u0000') !== before) update.fermentation_types = rec.types;
  }

  // Plausibility del peso seco: si el update trae kg_dried_output (o
  // cambia kg_input_initial con un dried existente), verificamos que
  // el par entrada/seco sea físicamente posible y que la conversión
  // caiga en el rango típico del stage. HARD se rechaza; CONFIRM
  // requiere body.override_plausibility.
  let skipInputDerivedRecalc = false;
  if (update.kg_dried_output != null || update.kg_input_initial != null) {
    const { data: curLot } = await sb
      .from('production_lots')
      .select('kg_input_initial, kg_dried_output, kg_green_expected, kg_green_actual, processing_stage, is_blend')
      .eq('id', lot_id).maybeSingle();
    if (!curLot) return notFound('Lot not found');
    if (curLot.is_blend) {
      // Mezclas: input = seco por construcción (lot-blend-create).
      // La plausibility de "café que pierde peso" no aplica; si se
      // ajusta el seco, la entrada lo acompaña para que la
      // conversión quede en 1× y futuros ajustes no comparen contra
      // un input desactualizado. El kg_green_expected escala
      // proporcionalmente (NO con el divisor genérico de stage
      // 'seco' — los blends usan su propio divisor por proceso al
      // crearse) y por eso saltamos el recálculo derivado de abajo.
      if (update.kg_dried_output != null) {
        update.kg_input_initial = update.kg_dried_output;
        const oldD = Number(curLot.kg_dried_output || 0);
        const newD = Number(update.kg_dried_output);
        if (oldD > 0 && newD > 0) {
          const ratio = newD / oldD;
          if (curLot.kg_green_expected != null) {
            update.kg_green_expected = Math.round(Number(curLot.kg_green_expected) * ratio * 100) / 100;
          }
          // Solo escalar el actual si el operario NO mandó uno explícito.
          if (update.kg_green_actual == null && curLot.kg_green_actual != null) {
            update.kg_green_actual = Math.round(Number(curLot.kg_green_actual) * ratio * 100) / 100;
          }
        }
        skipInputDerivedRecalc = true;
      }
    } else {
      const effInitial = update.kg_input_initial != null ? update.kg_input_initial : curLot.kg_input_initial;
      const effDried   = update.kg_dried_output  != null ? update.kg_dried_output  : curLot.kg_dried_output;
      if (effDried != null && Number(effDried) > 0) {
        const check = checkDriedPlausibility({
          kgInputInitial: effInitial,
          kgDried: effDried,
          processingStage: curLot.processing_stage,
        });
        if (check.hardError) return badReq(check.hardError, 'IMPLAUSIBLE_WEIGHT');
        if (check.confirmWarning && !body.override_plausibility) {
          return conflict(check.confirmWarning, 'PLAUSIBILITY_CONFIRM_REQUIRED',
            { conversion: check.conversion });
        }
      }
    }
  }

  // Si cambia kg_input_initial, recalcular los campos derivados
  // (kg_cherry_input/kg_despulpado_input/kg_dried_output según stage,
  // y kg_green_expected). Sin esto, la tabla de producción seguía
  // mostrando los valores viejos. Para mezclas se salta: su expected
  // ya se escaló proporcionalmente arriba (el divisor genérico de
  // stage 'seco' no aplica a blends).
  if (update.kg_input_initial != null && !skipInputDerivedRecalc) {
    const { data: cur } = await sb
      .from('production_lots')
      .select('processing_stage, kg_cherry_input, kg_despulpado_input, kg_dried_output')
      .eq('id', lot_id).maybeSingle();
    if (!cur) return notFound('Lot not found');
    const stage = cur.processing_stage;
    if (stage && INPUT_STAGE_DIVISORS[stage]) {
      update.kg_green_expected = inputToGreen(update.kg_input_initial, stage);
      if (stage === 'cereza')         update.kg_cherry_input      = update.kg_input_initial;
      else if (stage === 'despulpado') update.kg_despulpado_input = update.kg_input_initial;
      // Para stage 'seco' solo recalculamos kg_dried_output si el
      // bache aún no se cerró (kg_dried_output == kg_input_initial al
      // crear). Si ya hay un kg_dried_output distinto, respetamos
      // el del usuario porque puede haberlo medido post-secado.
      else if (stage === 'seco' && (cur.kg_dried_output == null
               || Number(cur.kg_dried_output) === Number(cur.kg_cherry_input || 0)
               || Number(cur.kg_dried_output) === Number(cur.kg_despulpado_input || 0))) {
        update.kg_dried_output = update.kg_input_initial;
      }
    }
  }

  let updated = null;
  if (Object.keys(update).length > 0) {
    const { data, error } = await sb
      .from('production_lots').update(update).eq('id', lot_id).select().maybeSingle();
    if (error) {
      if (/bache_code/i.test(error.message) && /unique|duplicate/i.test(error.message)) {
        return conflict('Ya existe un lote con ese código de bache', 'BACHE_CODE_TAKEN');
      }
      return serverErr('Update failed', error.message);
    }
    if (!data) return notFound('Lot not found');
    updated = data;
  }

  // Variedades: si vienen, reemplazamos la relación. Borramos las que
  // sobran e insertamos las nuevas en una sola transacción lógica.
  if (varietyIds !== null) {
    const { data: lotCheck } = await sb
      .from('production_lots').select('id').eq('id', lot_id).maybeSingle();
    if (!lotCheck) return notFound('Lot not found');
    const { data: current } = await sb
      .from('production_lot_varieties').select('variety_id').eq('production_lot_id', lot_id);
    const currentSet = new Set((current || []).map((r) => r.variety_id));
    const nextSet = new Set(varietyIds);
    const toRemove = [...currentSet].filter((id) => !nextSet.has(id));
    const toAdd    = varietyIds.filter((id) => !currentSet.has(id));
    if (toRemove.length > 0) {
      const { error: delErr } = await sb
        .from('production_lot_varieties').delete()
        .eq('production_lot_id', lot_id).in('variety_id', toRemove);
      if (delErr) return serverErr('Variety unlink failed', delErr.message);
    }
    if (toAdd.length > 0) {
      const rows = toAdd.map((variety_id) => ({ production_lot_id: lot_id, variety_id }));
      const { error: insErr } = await sb.from('production_lot_varieties').insert(rows);
      if (insErr) return serverErr('Variety link failed', insErr.message);
    }
    if (!updated) {
      const { data } = await sb
        .from('production_lots').select().eq('id', lot_id).maybeSingle();
      updated = data;
    }
  }

  return ok({ lot: updated });
});
