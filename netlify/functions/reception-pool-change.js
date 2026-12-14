'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { listReceptions, isMissingTable } = require('./_lib/costingData');
const { computePoolState } = require('./_lib/costPool');
const { ok, badReq, notFound, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /reception-pool-change  (finca, admin)
 * Body: { id, new_pool_key, draw_ids?, confirm? }
 *
 * Corrige el pool de una recepción y se lleva los consumos con ella.
 *
 * Por qué es una operación aparte y no un campo más del formulario de
 * editar: un consumo de pool apunta al POOL, no a la recepción — esa es
 * la razón de ser del pool, que no hay certeza de kg por proveedor. Si
 * la recepción se va a otro pool y los consumos se quedan, el pool nuevo
 * reporta un saldo que no descuenta lo ya consumido, y esos kg quedan
 * apuntando a un pool que puede no aparecer en ningún listado, porque
 * los pools se derivan de las recepciones.
 *
 * Qué consumos se mueven:
 *
 *   · Si la recepción es la ÚNICA del pool viejo, todos sus consumos
 *     salieron de ella: se mueven solos.
 *   · Si el pool viejo tiene más recepciones, no hay forma de saber
 *     cuáles consumos salieron de esta. Se devuelve la lista con
 *     needs_selection y el operario marca cuáles; no se adivina.
 *
 * El precio de cada consumo movido se RECALCULA al promedio del pool
 * correcto en el momento en que se consumió. El congelamiento protege
 * contra cambios de tarifa, no contra arreglar un dato mal digitado: el
 * bache quedó costeado al promedio de un pool que no era, y eso es
 * justo lo que se está corrigiendo.
 *
 * Los baches con el costo ya cerrado NO se recostean: su snapshot es
 * inmutable. La respuesta los nombra para que se deshaga la salida en
 * seco si se quiere que tomen el precio nuevo.
 */
exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const id = body && body.id;
  if (!id) return badReq('id requerido', 'ID_REQUIRED');

  const newPool = body && body.new_pool_key
    ? String(body.new_pool_key).trim().toLowerCase().slice(0, 60) : null;
  if (!newPool) {
    // Sacarla del pool del todo convertiría los consumos de pool en
    // consumos identificados, que es otro cost_basis y otra operación.
    return badReq(
      'Indica el pool correcto. Para sacar una recepción del pool por completo hay que convertir '
      + 'sus consumos a compra identificada, que es otra cosa.',
      'NEW_POOL_REQUIRED',
    );
  }

  const sb = getSupabase();

  const { data: rec, error: recErr } = await sb
    .from('cherry_receptions')
    .select('id, reception_code, received_date, pool_key, kg_gross, price_per_kg, amount_paid_cop')
    .eq('id', id).maybeSingle();
  if (recErr) return serverErr('Lookup failed', recErr.message);
  if (!rec) return notFound('Recepción no encontrada');

  if (!rec.pool_key) {
    return conflict(
      `La recepción ${rec.reception_code} no está en ningún pool. Si debería estarlo, ponle el pool `
      + 'desde "Editar".',
      'RECEPTION_NOT_POOLED',
    );
  }
  if (rec.pool_key === newPool) {
    return badReq(`La recepción ${rec.reception_code} ya está en el pool "${newPool}".`, 'SAME_POOL');
  }
  if (rec.price_per_kg == null && rec.amount_paid_cop == null) {
    return conflict(
      `La recepción ${rec.reception_code} no tiene precio: el café propio no va a un pool.`,
      'OWN_HAS_NO_POOL',
    );
  }

  // El pool de origen se captura ANTES de escribir nada: la fila que
  // devuelve el cliente puede ser la misma referencia que se actualiza
  // después, y entonces "el pool anterior" saldría con el valor nuevo.
  const previousPoolKey = rec.pool_key;

  // ── Qué más hay en el pool viejo ───────────────────────────────────
  const { receptions: allRecs, table_missing } = await listReceptions(sb, {});
  if (table_missing) return conflict('Falta aplicar las migraciones de costeo.', 'TABLES_MISSING');

  const oldPoolRecs = allRecs.filter((r) => r.pool_key === previousPoolKey);
  const isOnlyOne = oldPoolRecs.length === 1;

  const { data: oldDraws, error: drawErr } = await sb
    .from('lot_input_sources')
    .select('id, production_lot_id, kg, drawn_at, cost_basis, purchase_cost_per_kg')
    .eq('pool_key', previousPoolKey);
  if (drawErr && !isMissingTable(drawErr)) return serverErr('Lookup failed', drawErr.message);
  const candidates = (oldDraws || []).filter((d) => d.cost_basis === 'purchase_pool');

  // Los códigos de bache, para que la respuesta hable en el idioma del
  // operario y no en uuids.
  const lotIds = [...new Set(candidates.map((d) => d.production_lot_id).filter(Boolean))];
  const codeOf = new Map();
  const frozen = new Set();
  if (lotIds.length > 0) {
    const { data: lots } = await sb
      .from('production_lots').select('id, bache_code, lot_code').in('id', lotIds);
    for (const l of lots || []) codeOf.set(l.id, l.bache_code || l.lot_code || l.id);
    const { data: snaps } = await sb
      .from('lot_cost_snapshots').select('production_lot_id')
      .in('production_lot_id', lotIds).is('voided_at', null);
    for (const s of snaps || []) frozen.add(s.production_lot_id);
  }
  const describe = (d) => ({
    id: d.id,
    lot_code: codeOf.get(d.production_lot_id) || null,
    kg: Math.round((Number(d.kg) || 0) * 100) / 100,
    drawn_at: d.drawn_at,
    current_cost_per_kg: d.purchase_cost_per_kg == null ? null : Number(d.purchase_cost_per_kg),
    cost_frozen: frozen.has(d.production_lot_id),
  });

  // ── Qué consumos se mueven ─────────────────────────────────────────
  let toMove;
  if (body.draw_ids != null) {
    if (!Array.isArray(body.draw_ids)) return badReq('draw_ids debe ser una lista', 'INVALID_DRAW_IDS');
    const wanted = new Set(body.draw_ids);
    const unknown = [...wanted].filter((x) => !candidates.some((d) => d.id === x));
    if (unknown.length > 0) {
      return badReq(`Hay consumos que no son de este pool: ${unknown.join(', ')}`, 'DRAW_NOT_IN_POOL');
    }
    toMove = candidates.filter((d) => wanted.has(d.id));
  } else if (isOnlyOne) {
    // Única recepción del pool: todos sus consumos salieron de ella.
    toMove = candidates;
  } else if (candidates.length > 0) {
    // Ambiguo a propósito: el pool no guarda de qué recepción salió
    // cada consumo, así que elegir por el operario sería inventar.
    return ok({
      needs_selection: true,
      reception: { id: rec.id, reception_code: rec.reception_code, pool_key: previousPoolKey },
      new_pool_key: newPool,
      other_receptions_in_pool: oldPoolRecs.length - 1,
      draws: candidates.map(describe),
      message: `El pool "${previousPoolKey}" tiene ${oldPoolRecs.length - 1} recepción(es) más, así que `
             + 'no se puede saber cuáles consumos salieron de esta. Marca cuáles mover.',
    });
  } else {
    toMove = [];
  }

  // ── Simular el pool destino ANTES de escribir nada ──────────────────
  // El precio de cada consumo movido sale del replay del pool correcto:
  // el promedio que tenía en el momento en que se consumió. Se simula
  // primero para no dejar a medias una corrección que no cuadre.
  const destRecs = allRecs
    .filter((r) => r.pool_key === newPool || r.id === rec.id)
    .map((r) => ({ id: r.id, received_date: r.received_date, kg_net: r.kg_net,
                   amount_paid_cop: r.amount_paid_cop }));

  const { data: destDraws, error: destErr } = await sb
    .from('lot_input_sources').select('id, kg, drawn_at, cost_basis').eq('pool_key', newPool);
  if (destErr && !isMissingTable(destErr)) return serverErr('Lookup failed', destErr.message);

  const replayDraws = [
    ...(destDraws || []).filter((d) => d.cost_basis === 'purchase_pool')
      .map((d) => ({ id: d.id, drawn_at: d.drawn_at, kg: d.kg })),
    ...toMove.map((d) => ({ id: d.id, drawn_at: d.drawn_at, kg: d.kg })),
  ];

  let state;
  try { state = computePoolState({ receptions: destRecs, draws: replayDraws }); }
  catch (e) { return serverErr('No se pudo recalcular el pool destino', e.message); }

  const priceOf = new Map();
  for (const ev of state.timeline || []) {
    if (ev.kind === 'draw' && ev.cost_per_kg != null) priceOf.set(ev.id, ev.cost_per_kg);
  }

  const plan = toMove.map((d) => ({
    ...describe(d),
    new_cost_per_kg: priceOf.has(d.id) ? priceOf.get(d.id) : null,
  }));

  if (body.confirm !== true) {
    return ok({
      preview: true,
      reception: { id: rec.id, reception_code: rec.reception_code, pool_key: previousPoolKey },
      new_pool_key: newPool,
      only_reception_in_pool: isOnlyOne,
      draws: plan,
      destination_pool_after: {
        kg_on_hand: state.kg_on_hand,
        avg_cost_per_kg: state.avg_cost_per_kg,
        went_negative: state.went_negative,
      },
      frozen_lots: [...new Set(plan.filter((p) => p.cost_frozen).map((p) => p.lot_code))],
    });
  }

  // ── Escribir ───────────────────────────────────────────────────────
  const { error: recUpErr } = await sb
    .from('cherry_receptions').update({ pool_key: newPool }).eq('id', id);
  if (recUpErr) return serverErr('No se pudo cambiar el pool de la recepción', recUpErr.message);

  const moved = [];
  for (const p of plan) {
    const patch = { pool_key: newPool };
    // Si el replay no le dio precio (no debería pasar), se deja el que
    // tenía antes que escribir un null que costearía a cero.
    if (p.new_cost_per_kg != null) patch.purchase_cost_per_kg = p.new_cost_per_kg;
    const { error } = await sb.from('lot_input_sources').update(patch).eq('id', p.id);
    if (error) {
      return serverErr(
        `El pool de la recepción ${rec.reception_code} quedó corregido, pero no se pudieron mover `
        + `todos los consumos (falló ${p.lot_code || p.id}). Revisa antes de volver a intentar.`,
        error.message,
      );
    }
    moved.push(p);
  }

  const frozenLots = [...new Set(moved.filter((m) => m.cost_frozen).map((m) => m.lot_code))];
  let warning = null;
  if (frozenLots.length > 0) {
    warning = `${frozenLots.join(', ')} ya ${frozenLots.length === 1 ? 'tiene' : 'tienen'} el costo `
            + 'cerrado: el snapshot es inmutable, así que no toma el precio nuevo. Para recostearlo '
            + 'hay que deshacer la salida en seco.';
  }

  return ok({
    reception: { id: rec.id, reception_code: rec.reception_code,
                 pool_key: newPool, previous_pool_key: previousPoolKey },
    moved_draws: moved,
    moved_kg: Math.round(moved.reduce((t, m) => t + m.kg, 0) * 100) / 100,
    destination_pool_after: {
      kg_on_hand: state.kg_on_hand,
      avg_cost_per_kg: state.avg_cost_per_kg,
      went_negative: state.went_negative,
    },
    warning,
    actor: (session && (session.username || session.role)) || null,
  });
});
