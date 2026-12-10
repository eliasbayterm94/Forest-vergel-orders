'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { getLiveSnapshot } = require('./_lib/costingData');
const { ok, badReq, notFound, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /lot-input-sources-delete  (finca, admin)
 * Body: { id }
 *
 * Deshace un consumo de materia y devuelve esos kg al disponible.
 *
 * Hace falta porque la selección múltiple de "Cereza por procesar"
 * multiplica las oportunidades de mandar algo por error — seleccionas
 * cinco filas y una estaba mal — y hasta ahora un consumo registrado no
 * se podía deshacer de ninguna forma.
 *
 * Borra la fila en vez de anularla lógicamente, a propósito: una fuente
 * "anulada" habría que excluirla en el pool, en el cálculo del costo y
 * en el cierre, o sea tocar el núcleo del costeo que hoy funciona. El
 * balance de masas se restituye solo con el borrado.
 *
 * Bloqueado si el bache ya tiene costo CONGELADO: el snapshot se
 * calculó con esta fuente, y los snapshots no se tocan. Primero se
 * anula el snapshot (deshaciendo la salida en seco) y después se
 * corrige la materia.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const id = body && body.id;
  if (!id) return badReq('id requerido', 'ID_REQUIRED');

  const sb = getSupabase();

  const { data: src, error: srcErr } = await sb
    .from('lot_input_sources')
    .select('id, production_lot_id, reception_id, pool_key, kg, entry_stage, cost_basis')
    .eq('id', id).maybeSingle();
  if (srcErr) return serverErr('Lookup failed', srcErr.message);
  if (!src) return notFound('Consumo no encontrado');

  let snap = null;
  try { snap = await getLiveSnapshot(sb, src.production_lot_id); }
  catch (e) { return serverErr('Snapshot lookup failed', e.message); }

  if (snap) {
    const { data: lot } = await sb
      .from('production_lots').select('bache_code, lot_code')
      .eq('id', src.production_lot_id).maybeSingle();
    const code = (lot && (lot.bache_code || lot.lot_code)) || src.production_lot_id;
    return conflict(
      `El bache ${code} ya tiene su costo congelado, y ese costo se calculó con esta materia. `
      + 'Primero deshaz la salida en seco (eso anula el costo) y después corrige la materia.',
      'LOT_ALREADY_COSTED',
    );
  }

  const { error: delErr } = await sb.from('lot_input_sources').delete().eq('id', id);
  if (delErr) return serverErr('No se pudo deshacer el consumo', delErr.message);

  return ok({
    deleted: src,
    // Para que la pantalla diga cuántos kg volvieron al disponible.
    kg_restored: Math.round((Number(src.kg) || 0) * 100) / 100,
  });
});
