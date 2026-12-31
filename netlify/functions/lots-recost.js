'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { snapshotLotAtDryExit } = require('./_lib/costSnapshot');
const { isMissingTable } = require('./_lib/costingData');

/**
 * POST /lots-recost  (admin)
 *
 * Vuelve a congelar el costo de baches que salieron en seco y HOY no
 * tienen costo vivo, usando la MATERIA DECLARADA de cada uno.
 *
 * Nace de un caso real: 36 baches quedaron con la materia en 1-9 kg
 * porque el formulario guardaba solo el primer digito tecleado. Al
 * corregir los kg, sus snapshots seguian congelados con el costo
 * viejo — son inmutables —, asi que hubo que anularlos. Sin esta
 * ruta, recostearlos exigia deshacer la salida en seco y volver a
 * entrarlos uno por uno.
 *
 * NO es lo mismo que "Costear baches de atras" (retro-costing): ese
 * ignora la materia declarada, cobra todo como COMPRADO a un precio
 * digitado y pone T2 en cero. Sirve para baches sin materia. Este usa
 * la materia real, asi que respeta propio (T2) vs comprado (precio
 * congelado) vs flotes (costo cero).
 *
 * Body: { bache_codes: [...], confirm?: true }
 *   Sin confirm devuelve el plan sin escribir nada.
 */
exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const codes = Array.isArray(body.bache_codes)
    ? body.bache_codes.map((c) => String(c).trim()).filter(Boolean) : [];
  if (codes.length === 0) return badReq('bache_codes required', 'CODES_REQUIRED');
  if (codes.length > 300) return badReq('Máximo 300 baches por llamada', 'TOO_MANY');

  try {
    const sb = getSupabase();

    const { data: lots, error } = await sb
      .from('production_lots')
      .select('id, bache_code, status, kg_dried_output, ready_date, is_blend')
      .in('bache_code', codes);
    if (error) {
      if (isMissingTable(error)) return ok({ table_missing: true, plan: [], done: [] });
      throw new Error(error.message);
    }

    const found = new Map((lots || []).map((l) => [l.bache_code, l]));
    const plan = [];
    const skipped = [];

    for (const code of codes) {
      const l = found.get(code);
      if (!l) { skipped.push({ bache: code, por_que: 'no existe' }); continue; }
      if (l.status !== 'Ready' && l.status !== 'Delivered') {
        skipped.push({ bache: code, por_que: `está en ${l.status}, no ha salido en seco` });
        continue;
      }
      if (!(Number(l.kg_dried_output) > 0)) {
        skipped.push({ bache: code, por_que: 'sin kg secos' }); continue;
      }
      plan.push(l);
    }

    // Cuánta materia tiene declarada cada uno: recostear sin materia
    // produce un costo de solo T1, que es el problema que veniamos
    // arrastrando. Se avisa antes, no despues.
    if (plan.length > 0) {
      const { data: src, error: e2 } = await sb
        .from('lot_input_sources')
        .select('production_lot_id, kg')
        .in('production_lot_id', plan.map((l) => l.id));
      if (e2) throw new Error(e2.message);
      const byLot = new Map();
      for (const r of src || []) {
        byLot.set(r.production_lot_id,
          (byLot.get(r.production_lot_id) || 0) + Number(r.kg || 0));
      }
      for (const l of plan) l._kg_materia = byLot.get(l.id) || 0;
    }

    if (body.confirm !== true) {
      return ok({
        preview: true,
        plan: plan.map((l) => ({
          bache: l.bache_code, estado: l.status,
          kg_secos: Number(l.kg_dried_output),
          kg_materia_declarada: l._kg_materia,
          es_mezcla: !!l.is_blend,
          sin_materia: l._kg_materia <= 0,
        })),
        skipped,
      });
    }

    const done = [];
    const failed = [];
    for (const l of plan) {
      let r;
      try {
        r = await snapshotLotAtDryExit(sb, {
          lotId: l.id,
          readyDate: l.ready_date,
          actor: (session && (session.username || session.role)) || null,
        });
      } catch (e) {
        failed.push({ bache: l.bache_code, por_que: e.message }); continue;
      }
      if (r && r.ok && r.snapshot) {
        done.push({
          bache: l.bache_code,
          costo_total: Number(r.snapshot.total_cost_cop),
          cop_por_kg: Number(r.snapshot.cost_per_kg_dried),
        });
      } else {
        failed.push({ bache: l.bache_code,
          por_que: (r && (r.message || r.skipped)) || 'no se pudo costear' });
      }
    }

    return ok({ preview: false, done, failed, skipped });
  } catch (e) {
    return serverErr(e);
  }
});
