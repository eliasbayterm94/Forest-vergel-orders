'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { resolveInputSource, STAGES } = require('./_lib/inputSource');
const { created, badReq, notFound, conflict, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /yard-send-to-production  (finca, admin)
 * Body: {
 *   production_lot_id,
 *   entry_stage: 'cereza' | 'despulpado' | 'seco',
 *   sources: [{ cost_basis, reception_id?, pool_key?, kg, notes? }]
 * }
 *
 * Manda varios materiales a un mismo bache en una sola operación, desde
 * "Cereza por procesar".
 *
 * NO crea el bache. La pantalla lo crea primero por el camino de
 * siempre y después manda acá las fuentes, para que la creación de
 * baches no cambie en nada: si esto falla, el bache queda creado y
 * listable en "baches sin fuente", igual que hoy.
 *
 * Todo o nada: las fuentes se resuelven primero (precio congelado y
 * alertas) y se insertan en una sola llamada. Si una no se puede
 * resolver, no entra ninguna — media selección registrada sería peor
 * que ninguna, porque el balance de masas quedaría cuadrando con un
 * consumo que nadie quiso.
 *
 * Una sola etapa de entrada por envío: el bache tiene UNA etapa y de
 * ella sale el rendimiento esperado, así que mezclar cereza con seco
 * dejaría ese número mal.
 */
const MAX_SOURCES = 50;

exports.handler = requireAuth(['finca', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const lotId = body && body.production_lot_id;
  if (!lotId) return badReq('production_lot_id requerido', 'LOT_ID_REQUIRED');

  const entry_stage = body && body.entry_stage;
  if (!STAGES.has(entry_stage)) return badReq('entry_stage inválido', 'INVALID_STAGE');

  const sources = (body && Array.isArray(body.sources)) ? body.sources : null;
  if (!sources || sources.length === 0) {
    return badReq('sources requerido: al menos un material seleccionado', 'NO_SOURCES');
  }
  if (sources.length > MAX_SOURCES) {
    return badReq(`Demasiados materiales en un envío (máx ${MAX_SOURCES})`, 'TOO_MANY_SOURCES');
  }

  // Una sola etapa por envío, revisado antes de tocar la base.
  const mixed = sources.filter((s) => s.entry_stage && s.entry_stage !== entry_stage);
  if (mixed.length > 0) {
    return badReq(
      'Un envío no puede mezclar etapas de entrada: el bache tiene una sola etapa y de ahí sale el '
      + 'rendimiento esperado. Manda la cereza y el seco en baches aparte.',
      'MIXED_ENTRY_STAGES',
    );
  }

  const sb = getSupabase();

  const { data: lot, error: lotErr } = await sb
    .from('production_lots')
    .select('id, bache_code, lot_code, status, processing_stage')
    .eq('id', lotId).maybeSingle();
  if (lotErr) return serverErr('Lookup failed', lotErr.message);
  if (!lot) return notFound('Bache no encontrado');

  // La etapa del envío tiene que ser la del bache, o el rendimiento
  // esperado del bache queda calculado con el divisor equivocado.
  if (lot.processing_stage && lot.processing_stage !== entry_stage) {
    return conflict(
      `El bache ${lot.bache_code || lot.lot_code} entró en "${lot.processing_stage}" y estás mandando `
      + `material en "${entry_stage}". El rendimiento esperado saldría mal.`,
      'STAGE_MISMATCH',
    );
  }

  // Resolver TODO antes de insertar NADA.
  const rows = [];
  const warnings = [];
  const actor = (session && (session.username || session.role)) || null;

  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i] || {};
    const resolved = await resolveInputSource(sb, {
      cost_basis: src.cost_basis,
      reception_id: src.reception_id,
      pool_key: src.pool_key,
      kg: src.kg,
    });
    if (!resolved.ok) {
      const where = `material ${i + 1} de ${sources.length}`;
      return resolved.status === 500
        ? serverErr(`No se pudo resolver el ${where}`, resolved.message)
        : badReq(`${where}: ${resolved.message}`, resolved.code);
    }
    if (resolved.warning) warnings.push(resolved.warning);

    rows.push({
      production_lot_id: lotId,
      kg: Number(src.kg),
      entry_stage,
      cost_basis: src.cost_basis,
      ...resolved.fields,
      notes: src.notes ? String(src.notes).trim().slice(0, 500) || null : null,
      created_by: actor,
    });
  }

  const { data, error } = await sb.from('lot_input_sources').insert(rows).select('*');
  if (error) return serverErr('No se pudieron registrar las fuentes de materia', error.message);

  const inserted = data || [];
  const kg_total = Math.round(inserted.reduce((t, r) => t + (Number(r.kg) || 0), 0) * 100) / 100;

  return created({
    input_sources: inserted,
    kg_total,
    count: inserted.length,
    // Una por material: el sobregiro de una recepción y un pool en
    // negativo son cosas distintas y cada una tiene su número.
    warnings,
  });
});
