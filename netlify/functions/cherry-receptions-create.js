'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { receptionNetKg, byproductRate, receptionAmountPaid } = require('./_lib/costPool');
const { validateReceptionFields, validateByproduct } = require('./_lib/receptions');
const { isMissingColumn } = require('./_lib/costingData');
const { created, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /cherry-receptions-create  (finca, admin)
 * Body: {
 *   supplier_id, received_date, entry_stage, kg_gross,
 *   kg_scale_gross?, sacks_count?, tare_per_sack_kg?,
 *   cherry_to_pulped_ratio?, brix_pct?, ph?,
 *   price_per_kg?, discount_pct?, pool_key?, notes?,
 *   byproduct?: { kg, measurement, measured_stage?, kind?, notes? }
 * }
 *
 * kg_gross is the weight of COFFEE and the base the payment is
 * computed on. When the weighing detail comes too, kg_gross must equal
 * kg_scale_gross − sacks_count × tare_per_sack_kg: the screen does
 * that arithmetic, and this re-checks it, because digitising the scale
 * reading as the coffee weight would spread the cost over the sacks
 * and understate cost per kg with nothing failing.
 *
 * One call for the whole "coffee arrived" screen: the delivery and the
 * floaters separated from it. Keeping them together means the net kg —
 * which is what carries the cost — is right from the first save
 * instead of after a second step somebody may forget.
 *
 * price_per_kg must be absent for an 'own' supplier and present for a
 * third party; the database enforces that, this endpoint just returns
 * a readable message.
 *
 * discount_pct is the negotiated reduction when a delivery arrives
 * heavy in floaters. The response reports the floater rate against it:
 * the discount that leaves cost per net kg unchanged equals the
 * floater rate exactly.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  // La validación vive en _lib/receptions.js porque editar usa
  // exactamente la misma: varias reglas son cruzadas (la cadena de
  // pesaje, el propio sin pool) y tenerlas en dos sitios es como una
  // pantalla termina aceptando lo que la otra rechaza.
  const v = validateReceptionFields(body);
  const errors = [...v.errors];
  const {
    supplier_id, received_date, entry_stage, kg_gross,
    kg_scale_gross, sacks_count, tare_per_sack_kg,
    cherry_to_pulped_ratio, brix_pct, ph,
    price_per_kg, discount_pct, pool_key,
  } = v.values;

  // Flotes, opcionales pero validados como bloque.
  let bp = null;
  if (errors.length === 0) {
    const bpv = validateByproduct(body && body.byproduct, { kg_gross, entry_stage });
    if (!bpv.ok) errors.push(bpv.error);
    else if (bpv.value && bpv.value.kg > 0) bp = bpv.value;
  }

  if (errors.length) return badReq(errors.join('; '), 'VALIDATION_ERROR');

  const sb = getSupabase();
  const actor = (session && (session.username || session.role)) || null;

  const core = {
    supplier_id, received_date, entry_stage, kg_gross,
    price_per_kg, discount_pct, pool_key,
    notes: body.notes ? String(body.notes).trim().slice(0, 1000) || null : null,
    created_by: actor,
  };
  // Weighing and quality live in migration 0053. Migrations here are
  // applied by hand, so if the code lands first the reception must
  // still be saveable: the retry drops the new fields rather than
  // losing the delivery. It reports what it could not store.
  const extended = {
    ...core,
    kg_scale_gross, sacks_count, tare_per_sack_kg,
    cherry_to_pulped_ratio, brix_pct, ph,
  };

  let { data: reception, error: insErr } = await sb
    .from('cherry_receptions').insert(extended).select('*').single();

  let weighing_not_stored = false;
  if (insErr && isMissingWeighingColumn(insErr)) {
    weighing_not_stored = true;
    ({ data: reception, error: insErr } = await sb
      .from('cherry_receptions').insert(core).select('*').single());
  }

  if (insErr) {
    const m = insErr.message || '';
    // Surface the database's two integrity rules in plain language.
    if (/carry no purchase price/i.test(m)) {
      return badReq(
        'El café propio no lleva precio de compra: se costea con la tarifa T2. Deja el precio vacío.',
        'OWN_SUPPLIER_NO_PRICE',
      );
    }
    if (/needs price_per_kg/i.test(m)) {
      return badReq('Una compra a un tercero necesita precio por kg.', 'PRICE_REQUIRED');
    }
    return serverErr('No se pudo registrar la recepción', m);
  }

  // By-product in the same operation. If this fails the reception is
  // already in, so we say so explicitly instead of leaving the user
  // thinking nothing was saved.
  let byproduct = null;
  if (bp) {
    const { data: bpRow, error: bpErr } = await sb
      .from('lot_byproducts')
      .insert({
        kind: bp.kind,
        source_reception_id: reception.id,
        measured_stage: bp.measured_stage,
        kg: bp.kg,
        measurement: bp.measurement,
        separated_on: received_date,
        notes: bp.notes,
        created_by: actor,
      })
      .select('*').single();
    if (bpErr) {
      return serverErr(
        `La recepción ${reception.reception_code} quedó registrada, pero no se pudo guardar el subproducto. `
        + 'Agrégalo desde la recepción.',
        bpErr.message,
      );
    }
    byproduct = bpRow;
  }

  const bps = byproduct ? [byproduct] : [];
  const out = {
    reception: {
      ...reception,
      amount_paid_cop: receptionAmountPaid(reception),
      kg_net: receptionNetKg(reception, bps),
      byproducts: bps,
      byproduct_summary: byproductRate(reception, bps),
    },
  };
  // The delivery and its payment are correct either way; only the
  // weighing and lab detail was dropped, and the screen says so.
  if (weighing_not_stored) {
    out.warning = 'La recepción quedó guardada, pero el detalle de pesaje y calidad no: falta aplicar la migración 0053.';
    out.warning_code = 'WEIGHING_COLUMNS_MISSING';
  }
  return created(out);
});

/**
 * The weighing and quality columns, as one list. Delegates to the
 * shared predicate so there is a single definition of "this column is
 * not there yet".
 */
const WEIGHING_COLS = [
  'kg_scale_gross', 'sacks_count', 'tare_per_sack_kg',
  'cherry_to_pulped_ratio', 'brix_pct', 'ph',
];
function isMissingWeighingColumn(error) {
  return isMissingColumn(error, WEIGHING_COLS);
}

exports.isMissingWeighingColumn = isMissingWeighingColumn;
