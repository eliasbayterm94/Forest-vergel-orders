'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { getParamsInForce, isMissingTable } = require('./_lib/costingData');
const { ok, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');

/**
 * POST /retro-costing  (admin)
 * Body: { rates?: [{ year, month, cop_per_kg }], confirm?: true }
 *
 * Costea hacia atrás los baches que salieron en seco sin quedar
 * costeados.
 *
 * Hace falta porque el costo se congela en la transición a Listo, y
 * nada lo crea después: un bache que salió en seco antes de que
 * existiera el costeo — o cuando todavía no había tarifa — se queda sin
 * snapshot para siempre, y crear la tarifa ahora no lo arregla.
 *
 * El costo de la materia sale de un promedio por MES que el operario
 * digita, y cada bache toma el del mes en que salió en seco. Un solo
 * promedio para todo el año aplastaría el movimiento del precio de la
 * cereza; por eso va por mes.
 *
 * T1 y T2 salen de la tarifa vigente a la fecha de salida del bache, no
 * de la de hoy: así estos baches quedan comparables con los nuevos y el
 * cierre de esos meses cuadra. Si no hay tarifa que cubra esa fecha, el
 * bache se reporta y NO se costea — inventarle una tarifa sería peor.
 *
 * Sin `rates` devuelve solo el diagnóstico: qué meses hay y cuántos
 * baches cuelgan de cada uno. Sin `confirm` devuelve el preview con lo
 * que se iba a escribir. Un mes sin tarifa digitada se salta, que es la
 * forma de excluir lo que no se quiere tocar.
 *
 * Correrlo dos veces no duplica: un bache que ya quedó costeado deja de
 * aparecer, y el índice único de snapshot vivo lo respalda.
 *
 * Las MEZCLAS van en una segunda pasada, después de los baches
 * normales. Una mezcla no se costea con un promedio de materia: hereda
 * el costo ponderado de sus componentes, y para eso los componentes
 * tienen que estar costeados primero. Por eso el orden importa y por eso
 * la segunda pasada reusa el mismo snapshotLotAtDryExit del camino de
 * producción en vez de una fórmula aparte.
 */
const r2 = (n) => Math.round(n * 100) / 100;
const ymOf = (d) => String(d || '').slice(0, 7);

exports.handler = requireAuth(['admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const sb = getSupabase();

  // ── Los baches que salieron en seco y no quedaron costeados ────────
  const { data: lots, error: lotErr } = await sb
    .from('production_lots')
    .select('id, bache_code, lot_code, blend_code, status, ready_date, lot_kind, is_blend, '
          + 'kg_input_initial, kg_cherry_input, kg_dried_output, process_type')
    .in('status', ['Ready', 'Delivered'])
    .not('ready_date', 'is', null);
  if (lotErr) {
    if (isMissingTable(lotErr)) return ok({ months: [], lots: [], table_missing: true });
    return serverErr('Failed to load lots', lotErr.message);
  }

  const { data: snaps, error: snapErr } = await sb
    .from('lot_cost_snapshots').select('production_lot_id').is('voided_at', null);
  if (snapErr && !isMissingTable(snapErr)) return serverErr('Failed to load snapshots', snapErr.message);
  const costed = new Set((snaps || []).map((s) => s.production_lot_id));

  const candidates = [];
  const unusable = [];
  for (const l of lots || []) {
    if (costed.has(l.id)) continue;
    // Las mezclas heredan de sus componentes: costearlas por separado
    // contaría el mismo café dos veces.
    if (l.is_blend || (l.lot_kind || 'main') !== 'main') continue;

    const code = l.bache_code || l.blend_code || l.lot_code || l.id;
    const kgIn = Number(l.kg_input_initial != null ? l.kg_input_initial : l.kg_cherry_input) || 0;
    const kgOut = Number(l.kg_dried_output) || 0;
    if (!(kgIn > 0) || !(kgOut > 0)) {
      // Sin kg de entrada o de salida no hay con qué costear ni sobre
      // qué repartir: se nombra en vez de inventar un número.
      unusable.push({ code, ready_date: l.ready_date, kg_input: r2(kgIn), kg_dried: r2(kgOut),
                      reason: !(kgIn > 0) ? 'sin kg de entrada' : 'sin kg secos de salida' });
      continue;
    }
    candidates.push({
      id: l.id, code, ready_date: l.ready_date, ym: ymOf(l.ready_date),
      process_type: l.process_type || null,
      kg_input: r2(kgIn), kg_dried: r2(kgOut),
    });
  }

  // ── Los meses, para que la pantalla sepa qué pedir ─────────────────
  const byMonth = new Map();
  for (const c of candidates) {
    if (!byMonth.has(c.ym)) byMonth.set(c.ym, { ym: c.ym, lots: 0, kg_input: 0, kg_dried: 0 });
    const m = byMonth.get(c.ym);
    m.lots += 1;
    m.kg_input = r2(m.kg_input + c.kg_input);
    m.kg_dried = r2(m.kg_dried + c.kg_dried);
  }
  const months = [...byMonth.values()].sort((a, b) => a.ym.localeCompare(b.ym));

  if (!body || !Array.isArray(body.rates)) {
    return ok({ table_missing: false, months, lots: candidates, unusable,
                message: 'Digita el costo por kg de cada mes para ver qué se costearía.' });
  }

  // ── El costo por kg de cada mes ────────────────────────────────────
  const rateOf = new Map();
  for (const r of body.rates) {
    const y = Number(r && r.year);
    const m = Number(r && r.month);
    if (!Number.isInteger(y) || y < 2020 || y > 2100) return badReq('year inválido', 'INVALID_YEAR');
    if (!Number.isInteger(m) || m < 1 || m > 12) return badReq('month inválido', 'INVALID_MONTH');
    if (r.cop_per_kg == null || r.cop_per_kg === '') continue;   // mes en blanco = se salta
    const v = Number(r.cop_per_kg);
    if (!Number.isFinite(v) || v < 0) {
      return badReq(`cop_per_kg inválido para ${y}-${m}`, 'INVALID_RATE');
    }
    rateOf.set(`${y}-${String(m).padStart(2, '0')}`, v);
  }

  // ── Armar el plan ──────────────────────────────────────────────────
  // Las tarifas se resuelven por fecha de salida, no la de hoy: un
  // bache de abril se cobra con el T1 que regía en abril.
  const paramsCache = new Map();
  async function paramsAt(ymd) {
    if (paramsCache.has(ymd)) return paramsCache.get(ymd);
    let p = null;
    try { p = await getParamsInForce(sb, ymd); } catch { p = null; }
    paramsCache.set(ymd, p);
    return p;
  }

  const plan = [];
  const skipped = [];
  for (const c of candidates) {
    const rate = rateOf.get(c.ym);
    if (rate == null) { skipped.push({ ...c, reason: 'sin costo por kg para ese mes' }); continue; }

    const p = await paramsAt(String(c.ready_date).slice(0, 10));
    if (!p) {
      skipped.push({ ...c, reason: 'no hay tarifa vigente a su fecha de salida' });
      continue;
    }

    const purchase = r2(c.kg_input * rate);
    const t1 = r2(c.kg_input * Number(p.t1_per_kg_net));
    const total = r2(purchase + t1);
    plan.push({
      ...c,
      cop_per_kg_input: rate,
      t1_per_kg_net: Number(p.t1_per_kg_net),
      t2_per_kg_own_net: Number(p.t2_per_kg_own_net),
      tariff_from: String(p.effective_from).slice(0, 10),
      purchase_cost_cop: purchase,
      t1_cost_cop: t1,
      total_cost_cop: total,
      cost_per_kg_dried: c.kg_dried > 0 ? Math.round((total / c.kg_dried) * 10000) / 10000 : null,
    });
  }

  const totals = {
    lots: plan.length,
    kg_input: r2(plan.reduce((t, p) => t + p.kg_input, 0)),
    kg_dried: r2(plan.reduce((t, p) => t + p.kg_dried, 0)),
    purchase_cost_cop: r2(plan.reduce((t, p) => t + p.purchase_cost_cop, 0)),
    t1_cost_cop: r2(plan.reduce((t, p) => t + p.t1_cost_cop, 0)),
    total_cost_cop: r2(plan.reduce((t, p) => t + p.total_cost_cop, 0)),
  };

  if (body.confirm !== true) {
    return ok({ preview: true, table_missing: false, months, plan, skipped, unusable, totals });
  }

  if (plan.length === 0) {
    return badReq('No hay nada que costear con esos costos por kg.', 'NOTHING_TO_DO');
  }

  // ── Escribir ───────────────────────────────────────────────────────
  // Todo retroactivo es purchase: estos baches no traen el desglose de
  // propio vs comprado, y marcarlo como propio le cobraría T2 encima.
  const rows = plan.map((p) => ({
    production_lot_id: p.id,
    snapshot_date: String(p.ready_date).slice(0, 10),
    t1_per_kg_net: p.t1_per_kg_net,
    t2_per_kg_own_net: p.t2_per_kg_own_net,
    kg_input_net_total: p.kg_input,
    kg_input_net_own: 0,
    kg_input_net_purchased: p.kg_input,
    kg_dried_output: p.kg_dried,
    purchase_cost_cop: p.purchase_cost_cop,
    t2_cost_cop: 0,
    t1_cost_cop: p.t1_cost_cop,
    source_kind: 'retroactive',
    notes: `Costeo retroactivo: ${p.cop_per_kg_input} COP/kg de materia (promedio de ${p.ym}).`,
    created_by: (session && (session.username || session.role)) || null,
  }));

  const { data: written, error: insErr } = await sb
    .from('lot_cost_snapshots').insert(rows).select('id, production_lot_id');
  if (insErr) {
    // El índice único de snapshot vivo es la red: si alguien costeó uno
    // en el intermedio, el insert entero se rechaza y no queda a medias.
    if (/uq_lot_cost_snapshots_one_live|duplicate key/i.test(insErr.message || '')) {
      return badReq(
        'Alguno de estos baches quedó costeado mientras revisabas. Vuelve a cargar y revisa de nuevo.',
        'ALREADY_COSTED',
      );
    }
    return serverErr('No se pudieron crear los costeos retroactivos', insErr.message);
  }

  // ── Segunda pasada: las mezclas ────────────────────────────────────
  // Ahora que los componentes tienen costo, las mezclas pueden heredar
  // el suyo. Se usa el MISMO camino que al salir en seco: una mezcla no
  // se costea con un promedio de materia, y tener una segunda fórmula
  // sería como terminan costeando distinto.
  const blends = { costed: 0, failed: [] };
  const { data: blendLots } = await sb
    .from('production_lots')
    .select('id, bache_code, blend_code, lot_code, ready_date')
    .eq('is_blend', true)
    .in('status', ['Ready', 'Delivered'])
    .not('ready_date', 'is', null);

  if ((blendLots || []).length > 0) {
    const { snapshotLotAtDryExit } = require('./_lib/costSnapshot');
    for (const b of blendLots) {
      const code = b.blend_code || b.bache_code || b.lot_code || b.id;
      let res;
      try {
        res = await snapshotLotAtDryExit(sb, {
          lotId: b.id,
          readyDate: b.ready_date,
          actor: (session && (session.username || session.role)) || null,
        });
      } catch (e) {
        res = { ok: false, skipped: 'error', message: e.message };
      }
      if (res && res.ok) blends.costed += 1;
      // already_costed no es una falla: ya estaba, y volver a intentarlo
      // es lo normal cuando se corre esto más de una vez.
      else if (res && res.skipped !== 'already_costed') {
        blends.failed.push({ code, reason: res.message || res.skipped });
      }
    }
  }

  const warnings = [];
  if (skipped.length > 0) {
    warnings.push(`${skipped.length} bache(s) quedaron sin costear: `
      + `${[...new Set(skipped.map((s) => s.reason))].join('; ')}.`);
  }
  if (blends.failed.length > 0) {
    warnings.push(`${blends.failed.length} mezcla(s) no heredaron costo: `
      + `${blends.failed.slice(0, 5).map((b) => b.code).join(', ')}`
      + `${blends.failed.length > 5 ? '…' : ''}. `
      + 'Suele ser porque alguno de sus componentes sigue sin costear.');
  }

  return ok({
    created: (written || []).length,
    blends,
    plan, skipped, unusable, totals,
    warning: warnings.length > 0 ? warnings.join(' ') : null,
  });
});
