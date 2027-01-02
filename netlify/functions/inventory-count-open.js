'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, created, badReq, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');
const { warehouseStock } = require('./_lib/warehouseStock');

/**
 * POST /inventory-count-open   (admin)
 * Body: { count_date, notes? }
 *
 * Abre un conteo de bodega con una línea por cada bache que HOY
 * tiene café. Las líneas nacen vacías: sin contar no es cero.
 *
 * Solo un conteo abierto a la vez. Dos conteos abiertos sobre la
 * misma bodega son dos verdades, y quien pesa no sabría en cuál
 * escribir.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const fecha = String((body && body.count_date) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return badReq('count_date debe ser YYYY-MM-DD', 'DATE_REQUIRED');
  }
  const actor = (session && (session.username || session.role)) || null;

  try {
    const sb = getSupabase();

    const { data: abierto, error: ae } = await sb
      .from('inventory_counts').select('id, count_date')
      .eq('scope', 'warehouse').eq('status', 'open').maybeSingle();
    if (ae) {
      if (isMissingTable(ae)) return ok({ table_missing: true });
      throw new Error(ae.message);
    }
    if (abierto) {
      return conflict(
        `Ya hay un conteo abierto del ${abierto.count_date}. Ciérralo antes de abrir otro.`,
        'COUNT_ALREADY_OPEN');
    }

    // Los baches que pueden tener café en bodega.
    const { data: lots, error: le } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, blend_code, kg_dried_output, status, lot_kind')
      .in('status', ['Ready', 'Delivered'])
      .neq('status', 'Cancelled');
    if (le) throw new Error(le.message);
    const vivos = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');

    const stock = await warehouseStock(sb, vivos);
    // Solo los que de verdad tienen café. Un bache en cero ya se fue
    // a una mezcla o a un despacho: pedirle a alguien que lo pese es
    // mandarlo a buscar algo que no está.
    const conCafe = vivos.filter((l) => (stock.get(l.id) || {}).queda > 0.009);

    const { data: nuevo, error: ne } = await sb
      .from('inventory_counts')
      .insert({
        scope: 'warehouse', count_date: fecha, status: 'open',
        opened_by: actor,
        // Explicito, no por DEFAULT de la tabla: cerrar compara
        // contra esta hora para saber si un bache se movio durante
        // el conteo. Un valor que el endpoint no controla no deberia
        // decidir si una diferencia es perdida o movimiento.
        opened_at: new Date().toISOString(),
        notes: (body && body.notes) || null,
      })
      .select('*').single();
    if (ne) throw new Error(ne.message);

    if (conCafe.length > 0) {
      const { error: lie } = await sb.from('inventory_count_lines').insert(
        conCafe.map((l) => ({ count_id: nuevo.id, production_lot_id: l.id })));
      if (lie) throw new Error(lie.message);
    }

    return created({ count: nuevo, lineas: conCafe.length });
  } catch (e) {
    return serverErr(e);
  }
});
