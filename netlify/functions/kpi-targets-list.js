'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/** GET /kpi-targets-list?year=2027  (admin, forest, finca) */
exports.handler = requireAuth(['admin', 'forest', 'finca'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  try {
    const sb = getSupabase();
    let query = sb.from('monthly_kpi_targets')
      .select('year, month, kg_cherry_equivalent, rotation_days, '
        + 'kg_manual_override, manual_reason, updated_by, updated_at')
      .order('year', { ascending: false }).order('month', { ascending: true });
    if (q.year) query = query.eq('year', Number(q.year));
    const { data, error } = await query;
    if (error) {
      if (isMissingTable(error)) return ok({ table_missing: true, targets: [] });
      throw new Error(error.message);
    }
    return ok({ targets: data || [] });
  } catch (e) {
    return serverErr(e);
  }
});
