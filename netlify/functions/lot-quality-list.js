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
      .is('excluded_at', null)
      // production_lots guarda reference_ID; el nombre vive en
      // coffee_references. Pedir reference_name devuelve un error de
      // PostgREST, no una columna vacia.
      .select('id, bache_code, reference_id, process_type, processing_stage, '
        + 'kg_dried_output, final_humidity, ready_date, status, '
        + 'coffee_references!left ( id, name ), '
        // Un bache puede tener VARIAS variedades: viven en su propia
        // tabla puente, no como una columna del bache.
        + 'production_lot_varieties ( coffee_varieties ( id, name ) )')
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

    // ── De dónde salió el café de cada bache ───────────────────
    // No esta en el bache: sale de la materia que consumio. Un
    // bache mixto lista sus origenes, porque decir solo el primero
    // seria afirmar algo falso del resto.
    const origenDe = await origenPorLote(sb, baches.map((l) => l.id));

    // ── Qué baches ya salieron de bodega ───────────────────────
    // El estado del bache dice Ready o Delivered, pero lo que
    // importa acá es si el cafe todavia esta o ya salio.
    const despachados = await despachadosDe(sb, baches.map((l) => l.id));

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
        varieties: (l.production_lot_varieties || [])
          .map((j) => j.coffee_varieties && j.coffee_varieties.name)
          .filter(Boolean),
        origen: origenDe.get(l.id) || null,
        despachado: despachados.has(l.id),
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

/**
 * De dónde salió el café de cada bache.
 *
 * Sale de la materia que consumio: propio, el proveedor que lo
 * vendio, o el pool del que se saco. Un bache mixto devuelve todos
 * sus origenes — decir solo el primero seria afirmar algo falso del
 * resto del cafe.
 */
async function origenPorLote(sb, ids) {
  const out = new Map();
  if (!ids || ids.length === 0) return out;

  const { data: fuentes, error } = await sb
    .from('lot_input_sources')
    .select('production_lot_id, reception_id, pool_key, cost_basis')
    .in('production_lot_id', ids);
  if (error && !isMissingTable(error)) throw new Error(error.message);
  if (!fuentes || fuentes.length === 0) return out;

  // Los proveedores, en una sola vuelta.
  const recIds = [...new Set(fuentes.map((f) => f.reception_id).filter(Boolean))];
  const proveedorDe = new Map();
  if (recIds.length > 0) {
    const { data: recs, error: e2 } = await sb
      .from('cherry_receptions')
      .select('id, suppliers!left ( id, name )')
      .in('id', recIds);
    if (e2 && !isMissingTable(e2)) throw new Error(e2.message);
    for (const r of recs || []) {
      const n = r.suppliers && r.suppliers.name;
      if (n) proveedorDe.set(r.id, n);
    }
  }

  for (const f of fuentes) {
    const etiqueta = f.cost_basis === 'own' ? 'Propio'
      : (f.reception_id && proveedorDe.get(f.reception_id))
        || (f.pool_key ? `Pool ${f.pool_key}` : null)
      || (String(f.cost_basis || '').startsWith('purchase') ? 'Comprado' : null);
    if (!etiqueta) continue;
    if (!out.has(f.production_lot_id)) out.set(f.production_lot_id, new Set());
    out.get(f.production_lot_id).add(etiqueta);
  }
  // A lista, para que el cliente no tenga que saber de Sets.
  for (const [k, v] of out) out.set(k, [...v].sort());
  return out;
}

/** Qué baches ya salieron en un envío confirmado. */
async function despachadosDe(sb, ids) {
  const out = new Set();
  if (!ids || ids.length === 0) return out;
  const { data, error } = await sb
    .from('shipment_lots')
    .select('production_lot_id, shipments!left ( status )')
    .in('production_lot_id', ids);
  if (error && !isMissingTable(error)) throw new Error(error.message);
  for (const r of data || []) {
    const st = r.shipments && r.shipments.status;
    if (!st || st === 'confirmed') out.add(r.production_lot_id);
  }
  return out;
}

/** El nombre de la referencia, que viene embebido desde coffee_references. */
function nombreRef(l) {
  return (l && l.coffee_references && l.coffee_references.name) || null;
}

function round2(n) { return Math.round(Number(n) * 100) / 100; }
