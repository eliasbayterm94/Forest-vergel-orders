'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { receptionNetKg, byproductRate, receptionAmountPaid } = require('./_lib/costPool');
const { validateReceptionFields, validateByproduct } = require('./_lib/receptions');
const { isMissingColumn } = require('./_lib/costingData');
const { ok, badReq, notFound, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /cherry-receptions-update  (finca, admin)
 * Body: {
 *   id,
 *   fields: { kg_gross?, kg_scale_gross?, sacks_count?, tare_per_sack_kg?,
 *             price_per_kg?, discount_pct?, pool_key?, received_date?,
 *             entry_stage?, cherry_to_pulped_ratio?, brix_pct?, ph?, notes? },
 *   byproduct?: { kg, measurement?, measured_stage? }   // kg: 0 borra los flotes
 * }
 *
 * Corregir una entrega mal digitada: kg, flotes, precio, descuento.
 *
 * Los campos que llegan se MEZCLAN sobre la fila actual y se valida el
 * resultado, no el parche: la cadena de pesaje y la regla de que el
 * propio no va a un pool son cruzadas, así que un parche suelto no se
 * puede validar solo.
 *
 * Si la recepción ya se consumió en un bache, la finca NO puede
 * editarla: el costo de ese bache se calculó con estos números. Ahí
 * tiene que pedirle a un admin. Un admin sí puede, y la respuesta le
 * dice exactamente qué baches quedan afectados y cuáles ya tienen el
 * costo congelado — esos NO se recalculan, por diseño.
 *
 * Consumo de una recepción de POOL: los consumos apuntan al pool, no a
 * la recepción, así que cuenta como consumida si el pool tuvo algún
 * consumo desde que ella llegó — es el momento en que empezó a influir
 * en el promedio.
 *
 * El proveedor SÍ se puede cambiar, pero cambiar de propio a tercero (o
 * al revés) cambia el camino de costeo, y con él las reglas de precio y
 * de pool:
 *
 *   propio       → sin precio de compra (lo cobra T2) y sin pool, porque
 *                  un pool promedia lo que se pagó
 *   tercero      → con precio de compra obligatorio
 *
 * Esas reglas se revisan acá con un mensaje legible antes de que las
 * rechace el trigger de la base, y se exige que el cambio venga
 * completo: quitar el precio en el mismo movimiento, no borrarlo en
 * silencio por detrás.
 *
 * Lo único que no se edita es el código de la recepción: es su
 * identidad.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const id = body && body.id;
  if (!id) return badReq('id requerido', 'ID_REQUIRED');

  const fields = (body && body.fields) || {};
  if (fields.reception_code !== undefined) {
    return conflict('El código de la recepción no se puede cambiar.', 'CODE_IMMUTABLE');
  }

  const sb = getSupabase();

  // ── La fila actual, con las columnas de la 0053 si están ───────────
  const CORE = `id, reception_code, supplier_id, received_date, entry_stage, kg_gross,
                price_per_kg, discount_pct, amount_paid_cop, pool_key, notes`;
  const EXTRA = `, kg_scale_gross, sacks_count, tare_per_sack_kg,
                 cherry_to_pulped_ratio, brix_pct, ph`;
  let { data: current, error: curErr } = await sb
    .from('cherry_receptions').select(CORE + EXTRA).eq('id', id).maybeSingle();
  let hasWeighingCols = true;
  if (curErr && isMissingColumn(curErr, ['kg_scale_gross', 'sacks_count', 'tare_per_sack_kg',
                                          'cherry_to_pulped_ratio', 'brix_pct', 'ph'])) {
    hasWeighingCols = false;
    ({ data: current, error: curErr } = await sb
      .from('cherry_receptions').select(CORE).eq('id', id).maybeSingle());
  }
  if (curErr) return serverErr('Lookup failed', curErr.message);
  if (!current) return notFound('Recepción no encontrada');

  // ── ¿Ya se consumió? ───────────────────────────────────────────────
  const consumption = await findConsumption(sb, current);
  if (consumption.error) return serverErr('Lookup failed', consumption.error);

  const isAdmin = !!(session && session.role === 'admin');
  if (consumption.consumed && !isAdmin) {
    return conflict(
      `La recepción ${current.reception_code} ya se mandó a procesar `
      + `(${consumption.kg_drawn} kg en ${consumption.lot_codes.length} bache(s): `
      + `${consumption.lot_codes.join(', ')}), y el costo de esos baches se calculó con estos `
      + 'números. Pídele a un admin que la corrija.',
      'RECEPTION_CONSUMED',
    );
  }

  // ── Cambiar el pool con consumos de por medio va por su propio
  // camino ───────────────────────────────────────────────────────────
  // Un consumo de pool apunta al POOL, no a la recepción. Si la
  // recepción se va a otro pool y los consumos se quedan, el pool nuevo
  // reporta un saldo que no descuenta lo ya consumido, y esos kg quedan
  // apuntando a un pool que puede no aparecer en ningún listado
  // (listPoolKeys deriva los pools de las recepciones). Por eso acá se
  // rechaza: mover el pool es una operación aparte que también mueve
  // los consumos y les recalcula el precio.
  if (fields.pool_key !== undefined
      && (fields.pool_key || null) !== (current.pool_key || null)
      && consumption.consumed) {
    return conflict(
      `La recepción ${current.reception_code} ya se mandó a procesar `
      + `(${consumption.kg_drawn} kg en ${consumption.lot_codes.join(', ')}), así que cambiarle el `
      + 'pool tiene que mover también esos consumos. Usa "Corregir pool" desde la recepción.',
      'POOL_CHANGE_NEEDS_MIGRATION',
    );
  }

  // ── El proveedor nuevo, si lo cambian ──────────────────────────────
  let newSupplier = null;
  if (fields.supplier_id !== undefined && fields.supplier_id !== current.supplier_id) {
    if (!fields.supplier_id) return badReq('supplier_id no puede quedar vacío', 'SUPPLIER_REQUIRED');
    const { data: sup, error: supErr } = await sb
      .from('suppliers').select('id, name, kind, active').eq('id', fields.supplier_id).maybeSingle();
    if (supErr) return serverErr('Lookup failed', supErr.message);
    if (!sup) return badReq('Proveedor no encontrado', 'SUPPLIER_NOT_FOUND');
    if (!sup.active) return badReq(`El proveedor ${sup.name} está desactivado.`, 'SUPPLIER_INACTIVE');
    newSupplier = sup;
  }

  // ── Validar el resultado de mezclar, no el parche ──────────────────
  const merged = { ...current };
  for (const k of Object.keys(fields)) {
    if (k === 'notes') continue;
    merged[k] = fields[k];
  }
  const v = validateReceptionFields(merged);
  if (!v.ok) return badReq(v.errors.join('; '), 'VALIDATION_ERROR');

  // El tipo del proveedor decide si lleva precio y si puede ir a un
  // pool. Se exige que el cambio venga completo en vez de borrar el
  // precio por detrás: un precio que desaparece solo es un dato
  // perdido sin que nadie lo note.
  if (newSupplier) {
    if (newSupplier.kind === 'own') {
      if (v.values.price_per_kg != null) {
        return conflict(
          `${newSupplier.name} es café propio: no lleva precio de compra, lo cobra la tarifa T2. `
          + 'Quita el precio en el mismo cambio.',
          'OWN_SUPPLIER_NO_PRICE',
        );
      }
      // El pool no se revisa acá: para llegar hasta este punto el
      // precio ya tiene que ser nulo, y "pool sin precio" lo rechaza
      // antes validateReceptionFields, con su propio mensaje.
    } else if (v.values.price_per_kg == null) {
      return conflict(
        `${newSupplier.name} es un tercero: una compra necesita precio por kg. `
        + 'Pon el precio en el mismo cambio.',
        'PRICE_REQUIRED',
      );
    }
  }

  const bpv = validateByproduct(body && body.byproduct, {
    kg_gross: v.values.kg_gross, entry_stage: v.values.entry_stage,
  });
  if (!bpv.ok) return badReq(bpv.error, 'VALIDATION_ERROR');

  // ── Escribir ───────────────────────────────────────────────────────
  const patch = {
    received_date: v.values.received_date,
    entry_stage: v.values.entry_stage,
    kg_gross: v.values.kg_gross,
    price_per_kg: v.values.price_per_kg,
    discount_pct: v.values.discount_pct,
    pool_key: v.values.pool_key,
  };
  if (newSupplier) patch.supplier_id = newSupplier.id;
  if (hasWeighingCols) {
    patch.kg_scale_gross = v.values.kg_scale_gross;
    patch.sacks_count = v.values.sacks_count;
    patch.tare_per_sack_kg = v.values.tare_per_sack_kg;
    patch.cherry_to_pulped_ratio = v.values.cherry_to_pulped_ratio;
    patch.brix_pct = v.values.brix_pct;
    patch.ph = v.values.ph;
  }
  if (fields.notes !== undefined) {
    patch.notes = fields.notes ? String(fields.notes).trim().slice(0, 1000) || null : null;
  }

  const { data: updated, error: upErr } = await sb
    .from('cherry_receptions').update(patch).eq('id', id).select('*').single();
  if (upErr) {
    const m = upErr.message || '';
    if (/carry no purchase price/i.test(m)) {
      return badReq('El café propio no lleva precio de compra: se costea con la tarifa T2.',
        'OWN_SUPPLIER_NO_PRICE');
    }
    if (/needs price_per_kg/i.test(m)) {
      return badReq('Una compra a un tercero necesita precio por kg.', 'PRICE_REQUIRED');
    }
    return serverErr('No se pudo actualizar la recepción', m);
  }

  // ── Flotes: crear, cambiar o borrar ────────────────────────────────
  let byproducts = [];
  if (bpv.value) {
    const { data: existing, error: exErr } = await sb
      .from('lot_byproducts').select('id').eq('source_reception_id', id);
    if (exErr) return serverErr('Lookup failed', exErr.message);
    const rows = existing || [];

    if (bpv.value.kg === 0) {
      // kg = 0 significa "no hubo flotes": se borran los que había.
      if (rows.length > 0) {
        const { error: delErr } = await sb
          .from('lot_byproducts').delete().eq('source_reception_id', id);
        if (delErr) {
          return serverErr(
            `La recepción ${current.reception_code} quedó actualizada, pero no se pudieron borrar `
            + 'los flotes.', delErr.message);
        }
      }
    } else if (rows.length === 1) {
      const { data: bpRow, error: bpErr } = await sb
        .from('lot_byproducts').update({
          kg: bpv.value.kg, measurement: bpv.value.measurement,
          measured_stage: bpv.value.measured_stage, separated_on: v.values.received_date,
        }).eq('id', rows[0].id).select('*').single();
      if (bpErr) {
        return serverErr(
          `La recepción ${current.reception_code} quedó actualizada, pero no se pudieron cambiar `
          + 'los flotes.', bpErr.message);
      }
      byproducts = [bpRow];
    } else if (rows.length === 0) {
      const { data: bpRow, error: bpErr } = await sb
        .from('lot_byproducts').insert({
          kind: bpv.value.kind, source_reception_id: id,
          measured_stage: bpv.value.measured_stage, kg: bpv.value.kg,
          measurement: bpv.value.measurement, separated_on: v.values.received_date,
          notes: bpv.value.notes,
          created_by: (session && (session.username || session.role)) || null,
        }).select('*').single();
      if (bpErr) {
        return serverErr(
          `La recepción ${current.reception_code} quedó actualizada, pero no se pudieron guardar `
          + 'los flotes.', bpErr.message);
      }
      byproducts = [bpRow];
    } else {
      // Varias filas de flotes: no se adivina cuál cambiar.
      return conflict(
        `La recepción ${current.reception_code} tiene ${rows.length} registros de flotes. `
        + 'Ajústalos uno por uno desde el detalle, no desde acá.',
        'MULTIPLE_BYPRODUCTS',
      );
    }
  } else {
    const { data: bps } = await sb
      .from('lot_byproducts').select('*').eq('source_reception_id', id);
    byproducts = bps || [];
  }

  // Lo que un admin tiene que saber después de corregir algo ya
  // consumido: el costo de esos baches NO se recalcula.
  let warning = null;
  if (newSupplier && consumption.consumed) {
    // El cost_basis de los consumos quedó grabado cuando se mandaron a
    // procesar: cambiar el proveedor ahora no lo mueve.
    warning = `Cambiaste el proveedor de una recepción ya consumida a ${newSupplier.name} `
            + `(${newSupplier.kind === 'own' ? 'propio' : 'tercero'}). Los consumos ya registrados `
            + `en ${consumption.lot_codes.join(', ')} guardaron su base de costo cuando se mandaron `
            + 'a procesar, así que NO cambian de camino de costeo. ';
  }
  if (consumption.consumed) {
    warning = (warning || '') + `Corregiste una recepción ya consumida (${consumption.kg_drawn} kg en `
            + `${consumption.lot_codes.join(', ')}). El precio de esos consumos quedó CONGELADO `
            + 'cuando se mandaron a procesar, así que no se recalculan con los números nuevos.'
            + (consumption.frozen_lots.length > 0
                ? ` Y ${consumption.frozen_lots.join(', ')} ya tienen el costo cerrado: para `
                  + 'recostearlos hay que deshacer la salida en seco.'
                : '');
  }
  if (!hasWeighingCols) {
    warning = (warning ? `${warning} ` : '')
            + 'El detalle de pesaje y calidad no se guardó: falta aplicar la migración 0053.';
  }

  return ok({
    reception: {
      ...updated,
      amount_paid_cop: receptionAmountPaid(updated),
      kg_net: receptionNetKg(updated, byproducts),
      byproducts,
      byproduct_summary: byproductRate(updated, byproducts),
    },
    consumed: consumption.consumed,
    warning,
  });
});

/**
 * Qué baches ya consumieron esta recepción, y cuáles tienen el costo
 * congelado.
 *
 * Una recepción de pool no se consume "por recepción" — los consumos
 * apuntan al pool. Cuenta como consumida si el pool tuvo algún consumo
 * desde la fecha en que ella llegó: ahí empezó a influir en el promedio.
 */
async function findConsumption(sb, reception) {
  const empty = { consumed: false, kg_drawn: 0, lot_ids: [], lot_codes: [], frozen_lots: [] };

  let q = sb.from('lot_input_sources').select('id, production_lot_id, kg, drawn_at');
  if (reception.pool_key) {
    q = q.eq('pool_key', reception.pool_key)
      .gte('drawn_at', `${String(reception.received_date).slice(0, 10)}T00:00:00Z`);
  } else {
    q = q.eq('reception_id', reception.id);
  }
  const { data: draws, error } = await q;
  if (error) {
    // Sin la tabla de consumos no hay nada consumido.
    if (/does not exist|could not find/i.test(error.message || '')) return empty;
    return { ...empty, error: error.message };
  }
  const rows = draws || [];
  if (rows.length === 0) return empty;

  const lotIds = [...new Set(rows.map((d) => d.production_lot_id).filter(Boolean))];
  const { data: lots } = await sb
    .from('production_lots').select('id, bache_code, lot_code').in('id', lotIds);
  const codeOf = new Map((lots || []).map((l) => [l.id, l.bache_code || l.lot_code || l.id]));

  const { data: snaps } = await sb
    .from('lot_cost_snapshots').select('production_lot_id')
    .in('production_lot_id', lotIds).is('voided_at', null);
  const frozen = new Set((snaps || []).map((s) => s.production_lot_id));

  return {
    consumed: true,
    kg_drawn: Math.round(rows.reduce((t, d) => t + (Number(d.kg) || 0), 0) * 100) / 100,
    lot_ids: lotIds,
    lot_codes: lotIds.map((lid) => codeOf.get(lid) || lid),
    frozen_lots: lotIds.filter((lid) => frozen.has(lid)).map((lid) => codeOf.get(lid) || lid),
  };
}
