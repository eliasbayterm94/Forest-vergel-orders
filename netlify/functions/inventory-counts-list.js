'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, notFound, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');
const { warehouseStock } = require('./_lib/warehouseStock');

/**
 * GET /inventory-counts-list            → los conteos
 * GET /inventory-counts-list?id=<uuid>  → uno, con sus líneas
 *
 * Mientras el conteo está ABIERTO, cada línea trae la cifra del
 * sistema en vivo. Una vez CERRADO manda kg_system, que quedó
 * congelado: si el conteo se cierra el miércoles y el martes salió
 * un despacho, comparar contra la cifra de hoy inventa un faltante.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  try {
    const sb = getSupabase();

    if (!q.id) {
      const { data, error } = await sb
        .from('inventory_counts')
        .select('*')
        .order('count_date', { ascending: false })
        .limit(50);
      if (error) {
        if (isMissingTable(error)) return ok({ counts: [], table_missing: true });
        throw new Error(error.message);
      }
      return ok({ counts: data || [] });
    }

    const { data: count, error: ce } = await sb
      .from('inventory_counts').select('*').eq('id', q.id).maybeSingle();
    if (ce) {
      if (isMissingTable(ce)) return ok({ table_missing: true });
      throw new Error(ce.message);
    }
    if (!count) return notFound('Ese conteo no existe');

    const { data: lines, error: le } = await sb
      .from('inventory_count_lines').select('*').eq('count_id', q.id);
    if (le) throw new Error(le.message);

    // Los baches aparte, no embebidos: un embed sin resolver deja el
    // objeto en undefined y las filas salen sin código.
    const ids = [...new Set((lines || []).map((l) => l.production_lot_id))];
    const lotes = new Map();
    if (ids.length > 0) {
      const { data, error } = await sb.from('production_lots')
        .select('id, bache_code, lot_code, blend_code, process_type, '
          + 'warehouse_location, kg_dried_output')
        .in('id', ids);
      if (error) throw new Error(error.message);
      for (const l of data || []) lotes.set(l.id, l);
    }

    const abierto = count.status === 'open';
    // En vivo solo mientras está abierto. Después manda lo congelado.
    const stock = abierto ? await warehouseStock(sb, [...lotes.values()]) : new Map();

    const filas = (lines || []).map((l) => {
      const lot = lotes.get(l.production_lot_id) || {};
      const vivo = stock.get(l.production_lot_id);
      const sistema = abierto
        ? (vivo ? vivo.queda : null)
        : num(l.kg_system);
      const contado = num(l.kg_counted);
      return {
        id: l.id,
        lot_id: l.production_lot_id,
        code: lot.bache_code || lot.blend_code || lot.lot_code,
        process_type: lot.process_type || null,
        warehouse_location: lot.warehouse_location || null,
        kg_system: sistema,
        kg_counted: contado,
        counted_by: l.counted_by,
        counted_at: l.counted_at,
        diferencia: (sistema != null && contado != null)
          ? round2(contado - sistema) : null,
        moved_during_count: !!l.moved_during_count,
        decision: l.decision,
        decision_reason: l.decision_reason,
        decided_by: l.decided_by,
        adjusted_at: l.adjusted_at,
      };
    });
    filas.sort((a, b) => String(a.code).localeCompare(String(b.code), 'es', { numeric: true }));

    const contadas = filas.filter((f) => f.kg_counted != null);
    const conDif = contadas.filter((f) => f.diferencia != null && Math.abs(f.diferencia) > 0.009);
    return ok({
      count,
      lines: filas,
      resumen: {
        total: filas.length,
        contadas: contadas.length,
        // Sin contar NO es cero: un bache sin pesar no es un bache
        // vacío, y contarlo como faltante inventaría toneladas.
        sin_contar: filas.length - contadas.length,
        cuadran: contadas.length - conDif.length,
        con_diferencia: conDif.length,
        kg_diferencia: round2(conDif.reduce((t, f) => t + f.diferencia, 0)),
        kg_contados: round2(contadas.reduce((t, f) => t + (f.kg_counted || 0), 0)),
      },
    });
  } catch (e) {
    return serverErr(e);
  }
});

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function round2(n) { return Math.round(Number(n) * 100) / 100; }
