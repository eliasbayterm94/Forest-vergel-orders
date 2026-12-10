'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { getLotInputSources, isMissingTable } = require('./_lib/costingData');
const { ok, badReq, serverErr, methodNotAllowed } = require('./_lib/respond');

/**
 * GET /lot-input-sources-list
 *   ?lot_id=...              the sources of one lot
 *   ?missing=true            lots with no source recorded (admin, forest)
 *   ?divergent=true          lots whose kg do not match their sources
 *
 * The `missing` view is the safety net for the two-step flow: a lot
 * created without recording where its material came from cannot be
 * costed, and this is where it surfaces instead of being lost.
 */
exports.handler = requireAuth(async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  const sb = getSupabase();

  if (q.lot_id) {
    try {
      return ok({ input_sources: await getLotInputSources(sb, q.lot_id) });
    } catch (e) { return serverErr('Failed to load sources', e.message); }
  }

  if (q.missing === 'true') {
    // Only lots that are actually costable matter here: by-product
    // lots carry zero cost and need no source.
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, status, start_date, ready_date, lot_kind')
      .neq('status', 'Cancelled')
      .order('start_date', { ascending: false });
    if (lotErr) return serverErr('Failed to load lots', lotErr.message);

    const { data: srcs, error: srcErr } = await sb
      .from('lot_input_sources').select('production_lot_id');
    if (srcErr) {
      if (isMissingTable(srcErr)) return ok({ lots_without_source: [], table_missing: true });
      return serverErr('Failed to load sources', srcErr.message);
    }

    const withSource = new Set((srcs || []).map((s) => s.production_lot_id));
    const missing = (lots || [])
      .filter((l) => (l.lot_kind || 'main') === 'main' && !withSource.has(l.id));
    return ok({ lots_without_source: missing, table_missing: false });
  }

  if (q.divergent === 'true') {
    // Un bache tiene sus kg de entrada digitados, y sus fuentes tienen
    // SUS propios kg. Los dos caminos de entrada conviven a propósito
    // (crear el bache a mano sigue funcionando), así que nada los
    // obliga a coincidir — y si no coinciden, el balance de masas y el
    // costo del bache están contando cosas distintas.
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, status, start_date, processing_stage, '
            + 'kg_input_initial, kg_cherry_input, lot_kind, is_blend')
      .neq('status', 'Cancelled')
      .order('start_date', { ascending: false });
    if (lotErr) return serverErr('Failed to load lots', lotErr.message);

    const { data: srcs, error: srcErr } = await sb
      .from('lot_input_sources').select('production_lot_id, kg');
    if (srcErr) {
      if (isMissingTable(srcErr)) return ok({ divergent_lots: [], table_missing: true });
      return serverErr('Failed to load sources', srcErr.message);
    }

    const byLot = new Map();
    for (const s2 of srcs || []) {
      byLot.set(s2.production_lot_id,
        (byLot.get(s2.production_lot_id) || 0) + (Number(s2.kg) || 0));
    }

    const r2 = (n) => Math.round(n * 100) / 100;
    const divergent = [];
    for (const l of lots || []) {
      // Las mezclas no tienen fuentes propias: heredan de sus
      // componentes. Y un bache sin ninguna fuente ya sale en el
      // reporte de "sin fuente", no hace falta repetirlo acá.
      if ((l.lot_kind || 'main') !== 'main' || l.is_blend) continue;
      if (!byLot.has(l.id)) continue;

      const lotKg = Number(l.kg_input_initial != null ? l.kg_input_initial : l.kg_cherry_input) || 0;
      const srcKg = r2(byLot.get(l.id));
      const diff = r2(srcKg - lotKg);
      // Un centavo de kg es ruido de redondeo, no una divergencia.
      if (Math.abs(diff) <= 0.01) continue;

      divergent.push({
        id: l.id, bache_code: l.bache_code, lot_code: l.lot_code,
        status: l.status, start_date: l.start_date, processing_stage: l.processing_stage,
        kg_lot: r2(lotKg), kg_sources: srcKg, diff_kg: diff,
        diff_pct: lotKg > 0 ? Math.round((diff / lotKg) * 10000) / 100 : null,
      });
    }
    // Lo más torcido primero: eso es lo que hay que mirar.
    divergent.sort((a, b) => Math.abs(b.diff_kg) - Math.abs(a.diff_kg));
    return ok({ divergent_lots: divergent, table_missing: false });
  }

  return badReq('Indica lot_id, missing=true o divergent=true', 'FILTER_REQUIRED');
});
