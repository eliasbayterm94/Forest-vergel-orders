'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, conflict, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { warehouseStock } = require('./_lib/warehouseStock');

/**
 * POST /inventory-count-close   (finca, admin)
 * Body: { count_id }
 *
 * Cierra el conteo y CONGELA la cifra del sistema de cada línea.
 *
 * Se congela aquí y no al pesar: si alguien pesa el lunes y el
 * conteo cierra el miércoles, y el martes salió un despacho,
 * comparar contra la cifra de hoy inventaría un faltante que no
 * existe. Y una línea cuyo bache SÍ se movió durante el conteo
 * queda marcada: esa diferencia tiene explicación y no es pérdida.
 *
 * Después de cerrar no se puede editar lo pesado.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const countId = body && body.count_id;
  if (!countId) return badReq('count_id requerido', 'COUNT_REQUIRED');
  const actor = (session && (session.username || session.role)) || null;

  try {
    const sb = getSupabase();

    const { data: count, error: ce } = await sb
      .from('inventory_counts').select('id, status, opened_at').eq('id', countId).maybeSingle();
    if (ce) throw new Error(ce.message);
    if (!count) return notFound('Ese conteo no existe');
    if (count.status !== 'open') {
      return conflict('Ese conteo ya estaba cerrado.', 'COUNT_NOT_OPEN');
    }

    const { data: lines, error: le } = await sb
      .from('inventory_count_lines')
      .select('id, production_lot_id, kg_counted')
      .eq('count_id', countId);
    if (le) throw new Error(le.message);

    // Los baches aparte, no embebidos: un embed que el servidor no
    // resuelva deja el objeto en undefined y la cifra se congela en
    // cero sin que nadie se entere.
    const ids = [...new Set((lines || []).map((l) => l.production_lot_id))];
    const lotes = new Map();
    if (ids.length > 0) {
      const { data, error } = await sb.from('production_lots')
        .select('id, kg_dried_output, updated_at').in('id', ids);
      if (error) throw new Error(error.message);
      for (const l of data || []) lotes.set(l.id, l);
    }

    const stock = await warehouseStock(sb, [...lotes.values()]);
    const desde = count.opened_at;

    let congeladas = 0, movidos = 0;
    for (const l of lines || []) {
      const lot = lotes.get(l.production_lot_id) || {};
      const s = stock.get(l.production_lot_id) || { queda: 0 };
      // Si el bache se toco mientras el conteo estaba abierto, su
      // diferencia puede venir de ese movimiento y no de una perdida.
      const movido = !!(desde && lot.updated_at && lot.updated_at > desde);
      if (movido) movidos += 1;
      const { error } = await sb.from('inventory_count_lines')
        .update({ kg_system: s.queda, moved_during_count: movido })
        .eq('id', l.id);
      if (error) throw new Error(error.message);
      congeladas += 1;
    }

    const { data: cerrado, error: ue } = await sb
      .from('inventory_counts')
      .update({ status: 'closed', closed_by: actor, closed_at: new Date().toISOString() })
      .eq('id', countId).eq('status', 'open')
      .select('*').single();
    if (ue) throw new Error(ue.message);

    return ok({ count: cerrado, congeladas, movidos_durante_el_conteo: movidos });
  } catch (e) {
    return serverErr(e);
  }
});
