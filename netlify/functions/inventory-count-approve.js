'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, conflict, notFound, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { warehouseStock } = require('./_lib/warehouseStock');

/**
 * POST /inventory-count-approve   (admin)
 * Body: { count_id }
 *
 * Sella el conteo. NO ajusta pesos: eso lo hace
 * production-lots-adjust-dried, línea por línea, que ya existe y ya
 * trae los candados que importan — no dejar el inventario por debajo
 * de lo que ya salió en despachos y mezclas, la revisión de
 * plausibilidad, el escalado del verde y la reversión de pedidos.
 * Reimplementar eso acá para hacerlo "de una" sería copiarlo mal.
 *
 * Lo que aprobar SÍ hace es VERIFICAR: si una línea quedó marcada
 * para ajustar y el bache no terminó en los kg contados, se niega y
 * dice cuál. Un conteo aprobado sin que sus ajustes hayan entrado
 * sería un acta que dice una cosa y un inventario que dice otra.
 *
 * Aprobar tampoco borra las diferencias: el conteo guarda para
 * siempre qué decía el sistema, qué se contó y quién aprobó. Si el
 * ajuste las hiciera desaparecer, el control no serviría.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const countId = body && body.count_id;
  if (!countId) return badReq('count_id requerido', 'COUNT_REQUIRED');
  const actor = (session && (session.username || session.role)) || null;

  try {
    const sb = getSupabase();

    const { data: count, error: ce } = await sb
      .from('inventory_counts').select('*').eq('id', countId).maybeSingle();
    if (ce) throw new Error(ce.message);
    if (!count) return notFound('Ese conteo no existe');
    if (count.status === 'open') {
      return conflict('Ese conteo sigue abierto: ciérralo antes de aprobarlo.', 'COUNT_STILL_OPEN');
    }
    if (count.status === 'approved') {
      return conflict('Ese conteo ya fue aprobado.', 'COUNT_APPROVED');
    }

    const { data: lines, error: le } = await sb
      .from('inventory_count_lines')
      .select('id, production_lot_id, kg_counted, kg_system, decision')
      .eq('count_id', countId);
    if (le) throw new Error(le.message);
    const filas = lines || [];

    const ids = [...new Set(filas.map((l) => l.production_lot_id))];
    const lotes = new Map();
    if (ids.length > 0) {
      const { data, error } = await sb.from('production_lots')
        .select('id, bache_code, blend_code, lot_code, kg_dried_output').in('id', ids);
      if (error) throw new Error(error.message);
      for (const l of data || []) lotes.set(l.id, l);
    }
    const codigo = (l) => {
      const p = lotes.get(l.production_lot_id) || {};
      return p.bache_code || p.blend_code || p.lot_code || '(sin código)';
    };

    // Cada diferencia necesita una decisión. Aprobar un conteo con
    // diferencias sin mirar las convierte en un dato que nadie vio.
    const conDif = filas.filter((l) => l.kg_counted != null && l.kg_system != null
      && Math.abs(Number(l.kg_counted) - Number(l.kg_system)) > 0.009);
    const sinDecidir = conDif.filter((l) => !l.decision);
    if (sinDecidir.length > 0) {
      return conflict(
        `${sinDecidir.length} ${sinDecidir.length === 1 ? 'diferencia' : 'diferencias'} sin decidir: `
        + sinDecidir.slice(0, 5).map((l) => codigo(l)).join(', ')
        + (sinDecidir.length > 5 ? '…' : ''),
        'PENDING_DECISIONS', { pendientes: sinDecidir.length });
    }

    // Lo marcado para ajustar tiene que haber entrado de verdad.
    const aAjustar = filas.filter((l) => l.decision === 'adjust');
    const stock = await warehouseStock(sb,
      aAjustar.map((l) => lotes.get(l.production_lot_id)).filter(Boolean));
    const sinAplicar = aAjustar.filter((l) => {
      const s = stock.get(l.production_lot_id);
      if (!s) return true;
      return Math.abs(s.queda - Number(l.kg_counted)) > 0.011;
    });
    if (sinAplicar.length > 0) {
      return conflict(
        `${sinAplicar.length} ${sinAplicar.length === 1 ? 'ajuste' : 'ajustes'} todavía no se aplicaron: `
        + sinAplicar.slice(0, 5).map((l) => codigo(l)).join(', ')
        + '. Aplícalos antes de aprobar.',
        'ADJUSTMENTS_NOT_APPLIED', { pendientes: sinAplicar.length });
    }

    const ahora = new Date().toISOString();
    if (aAjustar.length > 0) {
      const { error } = await sb.from('inventory_count_lines')
        .update({ adjusted_at: ahora })
        .eq('count_id', countId).eq('decision', 'adjust');
      if (error) throw new Error(error.message);
    }

    const { data: aprobado, error: ue } = await sb
      .from('inventory_counts')
      .update({ status: 'approved', approved_by: actor, approved_at: ahora })
      .eq('id', countId).eq('status', 'closed')
      .select('*').single();
    if (ue) throw new Error(ue.message);

    return ok({
      count: aprobado,
      ajustados: aAjustar.length,
      sin_cambio: filas.filter((l) => l.decision === 'keep').length,
      a_recontar: filas.filter((l) => l.decision === 'recount').length,
    });
  } catch (e) {
    return serverErr(e);
  }
});
