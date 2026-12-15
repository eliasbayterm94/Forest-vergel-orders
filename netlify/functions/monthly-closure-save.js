'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { computeMonthAbsorbed } = require('./_lib/monthlyClosure');
const { ok, created, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /monthly-closure-save  (admin)
 * Body: { year, month, actual_mandate_cop?, byproduct_revenue_cop?, notes? }
 *
 * Commits the month. The absorbed figures are recomputed here from the
 * snapshots rather than taken from the request, so a stale screen
 * cannot save numbers that no longer match the data.
 *
 * Re-saving the same month updates it: ops may key the real mandate in
 * later, or correct it. What never changes is the absorbed side — that
 * comes from frozen snapshots.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const year = Number(body && body.year);
  const month = Number(body && body.month);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return badReq('year inválido', 'INVALID_YEAR');
  if (!Number.isInteger(month) || month < 1 || month > 12) return badReq('month inválido', 'INVALID_MONTH');

  const optCop = (v, label) => {
    if (v == null || v === '') return { value: null };
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return { err: `${label} debe ser un número >= 0` };
    return { value: Math.round(n * 100) / 100 };
  };
  const mandate = optCop(body.actual_mandate_cop, 'actual_mandate_cop');
  if (mandate.err) return badReq(mandate.err, 'INVALID_MANDATE');
  const bpRev = optCop(body.byproduct_revenue_cop, 'byproduct_revenue_cop');
  if (bpRev.err) return badReq(bpRev.err, 'INVALID_BYPRODUCT_REVENUE');

  const sb = getSupabase();

  // El lado absorbido vive en _lib/monthlyClosure.js porque la carga de
  // varios meses usa exactamente el mismo cálculo. Se recalcula acá a
  // propósito: nunca se toman los totales de la pantalla.
  const abs = await computeMonthAbsorbed(sb, year, month);
  if (!abs.ok) return serverErr('Failed to load snapshots', abs.message);
  const { absorbed_t1_cop, absorbed_t2_cop, snapshot_count,
          kg_net_processed, kg_dried_produced } = abs.totals;

  const payload = {
    year, month,
    absorbed_t1_cop, absorbed_t2_cop,
    actual_mandate_cop: mandate.value,
    byproduct_revenue_cop: bpRev.value,
    snapshot_count, kg_net_processed, kg_dried_produced,
    closed_at: new Date().toISOString(),
    closed_by: (session && (session.username || session.role)) || null,
    notes: body.notes ? String(body.notes).trim().slice(0, 1000) || null : null,
  };

  const { data: existing, error: lookErr } = await sb
    .from('monthly_cost_closures').select('id').eq('year', year).eq('month', month).maybeSingle();
  if (lookErr) return serverErr('Lookup failed', lookErr.message);

  if (existing) {
    const { data, error: upErr } = await sb
      .from('monthly_cost_closures').update(payload).eq('id', existing.id)
      .select('*').single();
    if (upErr) return serverErr('Update failed', upErr.message);
    return ok({ closure: data, created: false });
  }

  const { data, error: insErr } = await sb
    .from('monthly_cost_closures').insert(payload).select('*').single();
  if (insErr) return serverErr('Insert failed', insErr.message);
  return created({ closure: data, created: true });
});
