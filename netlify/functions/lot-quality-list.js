'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/**
 * GET /lot-quality-list?from=YYYY-MM-DD&to=YYYY-MM-DD[&pending=1][&q=texto]
 *   (finca, forest, admin)
 *
 * Los baches que salieron en seco en el rango, con los dos puntajes
 * que ya tengan. Es la tabla que se llena: el laboratorio cata por
 * tandas, no de a uno.
 *
 * `pending=1` deja solo los que le faltan a QUIEN PREGUNTA: finca ve
 * los que no tienen puntaje de finca, forest los que no tienen el de
 * forest. Un admin ve los que no tienen ninguno de los dos.
 */
exports.handler = requireAuth(['finca', 'forest', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  const from = q.from || null;
  const to = q.to || null;
  for (const [n, v] of [['from', from], ['to', to]]) {
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return badReq(`${n} debe ser YYYY-MM-DD`, 'INVALID_DATE');
  }
  if (from && to && from > to) return badReq('from no puede ser mayor que to', 'INVALID_RANGE');

  const texto = (q.q || '').trim().toLowerCase();
  const soloPendientes = q.pending === '1' || q.pending === 'true';
  const role = (session && session.role) || null;

  try {
    const sb = getSupabase();

    let query = sb.from('production_lots')
      // production_lots guarda reference_ID; el nombre vive en
      // coffee_references. Pedir reference_name devuelve un error de
      // PostgREST, no una columna vacia.
      .select('id, bache_code, reference_id, process_type, processing_stage, '
        + 'kg_dried_output, final_humidity, ready_date, status, '
        + 'coffee_references!left ( id, name )')
      .in('status', ['Ready', 'Delivered'])
      .eq('is_blend', false);
    if (from) query = query.gte('ready_date', from);
    if (to) query = query.lte('ready_date', to);
    const { data: lots, error } = await query;
    if (error) throw new Error(error.message);

    let baches = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');
    if (texto) {
      baches = baches.filter((l) =>
        String(l.bache_code || '').toLowerCase().includes(texto)
        || String(nombreRef(l) || '').toLowerCase().includes(texto));
    }

    // Los puntajes que ya hay, de las dos fuentes.
    const porLote = new Map();
    if (baches.length > 0) {
      const { data, error: se } = await sb.from('lot_quality_scores')
        .select('production_lot_id, source, score, cupped_on, notes, updated_at, updated_by')
        .in('production_lot_id', baches.map((l) => l.id))
        .is('lot_partial_id', null);
      if (se && !isMissingTable(se)) throw new Error(se.message);
      if (se && isMissingTable(se)) return ok({ table_missing: true, baches: [] });
      for (const r of data || []) {
        if (!porLote.has(r.production_lot_id)) porLote.set(r.production_lot_id, {});
        porLote.get(r.production_lot_id)[r.source] = {
          score: r.score === null ? null : Number(r.score),
          cupped_on: r.cupped_on, notas: r.notes || null,
          actualizado: r.updated_at || null, por: r.updated_by || null,
        };
      }
    }

    let filas = baches.map((l) => {
      const s = porLote.get(l.id) || {};
      return {
        id: l.id,
        bache_code: l.bache_code,
        reference_name: nombreRef(l),
        process_type: l.process_type || null,
        processing_stage: l.processing_stage || null,
        kg_dried_output: l.kg_dried_output === null || l.kg_dried_output === undefined
          ? null : Number(l.kg_dried_output),
        final_humidity: l.final_humidity === null || l.final_humidity === undefined
          ? null : Number(l.final_humidity),
        ready_date: l.ready_date,
        status: l.status,
        finca: s.finca || null,
        forest: s.forest || null,
      };
    });

    if (soloPendientes) {
      filas = filas.filter((f) => (role === 'admin')
        ? (!f.finca && !f.forest)
        : !f[role]);
    }

    filas.sort((a, b) => {
      // Lo más reciente primero: es lo que el laboratorio está catando.
      const d = String(b.ready_date || '').localeCompare(String(a.ready_date || ''));
      return d !== 0 ? d
        : String(a.bache_code).localeCompare(String(b.bache_code), 'es', { numeric: true });
    });

    return ok({
      desde: from, hasta: to, rol: role,
      total: filas.length,
      sin_forest: filas.filter((f) => !f.forest).length,
      sin_finca: filas.filter((f) => !f.finca).length,
      kg_sin_forest: round2(filas.filter((f) => !f.forest)
        .reduce((s, f) => s + (f.kg_dried_output || 0), 0)),
      baches: filas,
    });
  } catch (e) {
    return serverErr(e);
  }
});

/** El nombre de la referencia, que viene embebido desde coffee_references. */
function nombreRef(l) {
  return (l && l.coffee_references && l.coffee_references.name) || null;
}

function round2(n) { return Math.round(Number(n) * 100) / 100; }
