'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');
const {
  cherryEquivalent, productionScore, rotationScore,
  qualityScore, humidityPenalty, num,
} = require('./_lib/plantKpi');

/**
 * GET /plant-kpi-report?year=2027&quarter=1  (admin, forest, finca)
 *
 * Los tres KPI del trimestre. Mide, no paga.
 *
 * Qué entra en cada uno:
 *   · Producción — baches que ENTRARON a planta en el trimestre,
 *     en kg de cereza equivalente (despulpado x2, seco x5).
 *   · Rotación   — baches DESPACHADOS en el trimestre, del día que
 *     entraron al día del despacho. Se mide sobre los lotes, no
 *     promediando meses: un mes con 3 lotes no puede pesar igual
 *     que uno con 80.
 *   · Calidad    — volumen seco de los baches que salieron en seco
 *     en el trimestre, por umbral de puntaje de FOREST.
 */
const QUARTER_MONTHS = { 1: [1, 2, 3], 2: [4, 5, 6], 3: [7, 8, 9], 4: [10, 11, 12] };

exports.handler = requireAuth(['admin', 'forest', 'finca'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  const year = Number(q.year);
  const quarter = Number(q.quarter);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    return badReq('year inválido', 'INVALID_YEAR');
  }
  if (!QUARTER_MONTHS[quarter]) return badReq('quarter debe ser 1 a 4', 'INVALID_QUARTER');

  const months = QUARTER_MONTHS[quarter];
  const from = `${year}-${String(months[0]).padStart(2, '0')}-01`;
  const to = months[2] === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(months[2] + 1).padStart(2, '0')}-01`;

  try {
    const sb = getSupabase();

    // ── Metas del trimestre ────────────────────────────────────
    let target = { kg: 0, dias: null, meses_con_meta: 0 };
    // Produccion cargada a mano, por mes. Cuando existe MANDA sobre
    // la calculada: es el total del mes, no un complemento.
    const manual = new Map();
    {
      const { data, error } = await sb.from('monthly_kpi_targets')
        .select('month, kg_cherry_equivalent, rotation_days, kg_manual_override, manual_reason')
        .eq('year', year).in('month', months);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        const kg = num(r.kg_cherry_equivalent);
        if (kg !== null) { target.kg += kg; target.meses_con_meta += 1; }
        // La meta de rotación es un techo de días: se toma la del
        // trimestre, no la suma. Si los tres meses tienen distinta,
        // manda la más exigente.
        const d = num(r.rotation_days);
        if (d !== null) target.dias = target.dias === null ? d : Math.min(target.dias, d);

        const ov = num(r.kg_manual_override);
        if (ov !== null) manual.set(r.month, { kg: ov, motivo: r.manual_reason || null });
      }
    }

    // ── Los baches del periodo ─────────────────────────────────
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, process_type, processing_stage, kg_input_initial, '
        + 'kg_dried_output, final_humidity, start_date, ready_date, status')
      .in('status', ['InFermentation', 'Drying', 'Resting', 'Ready', 'Delivered'])
      .eq('is_blend', false);
    if (lotErr) throw new Error(lotErr.message);
    const all = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');
    const byId = new Map(all.map((l) => [l.id, l]));

    // ── Producción: los que ENTRARON en el trimestre ───────────
    const entraron = all.filter((l) => l.start_date >= from && l.start_date < to);
    // Calculado desde los baches, mes a mes: los meses con cifra
    // manual se reemplazan enteros, no se mezclan.
    const calcPorMes = new Map(months.map((m) => [m, 0]));
    for (const l of entraron) {
      const m = Number(String(l.start_date).slice(5, 7));
      calcPorMes.set(m, (calcPorMes.get(m) || 0)
        + cherryEquivalent(l.kg_input_initial, l.processing_stage));
    }
    let kgEq = 0;
    const mesesManuales = [];
    for (const m of months) {
      const ov = manual.get(m);
      if (ov) { kgEq += ov.kg; mesesManuales.push({ mes: m, kg: ov.kg, motivo: ov.motivo }); }
      else kgEq += (calcPorMes.get(m) || 0);
    }
    kgEq = round2(kgEq);
    const kgCalculado = round2([...calcPorMes.values()].reduce((a, b) => a + b, 0));
    const produccion = productionScore(kgEq, target.kg);

    // ── Rotación: los DESPACHADOS en el trimestre ──────────────
    // El cierre es el despacho, no la salida en seco.
    const rot = { lotes: 0, dias_total: 0, sin_fecha: 0 };
    {
      const { data: links, error } = await sb
        .from('shipment_lots')
        .select('production_lot_id, shipments(shipment_date, status)');
      if (error) throw new Error(error.message);
      // Un bache despachado en varios envíos cierra con el PRIMERO:
      // es el día en que el café empezó a salir de planta.
      const primero = new Map();
      for (const r of links || []) {
        const sh = r.shipments || {};
        if (sh.status && sh.status !== 'confirmed') continue;
        if (!sh.shipment_date) continue;
        const prev = primero.get(r.production_lot_id);
        if (!prev || sh.shipment_date < prev) primero.set(r.production_lot_id, sh.shipment_date);
      }
      for (const [lotId, fecha] of primero) {
        if (!(fecha >= from && fecha < to)) continue;
        const l = byId.get(lotId);
        if (!l || !l.start_date) { rot.sin_fecha += 1; continue; }
        const dias = Math.round(
          (Date.parse(fecha) - Date.parse(l.start_date)) / 86400000);
        if (!Number.isFinite(dias) || dias < 0) { rot.sin_fecha += 1; continue; }
        rot.lotes += 1; rot.dias_total += dias;
      }
    }
    const diasProm = rot.lotes > 0 ? round2(rot.dias_total / rot.lotes) : null;
    const rotacion = rotationScore(diasProm, target.dias);

    // ── Calidad: los que SALIERON EN SECO en el trimestre ──────
    const salieron = all.filter((l) => l.ready_date >= from && l.ready_date < to);
    let scores = new Map();
    {
      const ids = salieron.map((l) => l.id);
      if (ids.length > 0) {
        const { data, error } = await sb
          .from('lot_quality_scores')
          .select('production_lot_id, source, score')
          .in('production_lot_id', ids)
          .eq('source', 'forest')              // el de Forest es el que cuenta
          .is('lot_partial_id', null);
        if (error && !isMissingTable(error)) throw new Error(error.message);
        for (const r of data || []) scores.set(r.production_lot_id, num(r.score));
      }
    }
    const paraCalidad = salieron.map((l) => ({
      bache: l.bache_code,
      kg: num(l.kg_dried_output) || 0,
      score: scores.has(l.id) ? scores.get(l.id) : null,
      humidity: num(l.final_humidity),
    }));
    const humedad = humidityPenalty(paraCalidad);
    const calidad = qualityScore(paraCalidad, { humidityPenalty: humedad.castigo });

    return ok({
      year, quarter, desde: from, hasta: to,
      meta: { kg_cherry_equivalent: round2(target.kg), rotation_days: target.dias,
              meses_con_meta: target.meses_con_meta },
      produccion: { ...produccion, kg_cereza_equivalente: kgEq,
                    kg_calculado_de_baches: kgCalculado,
                    meses_cargados_a_mano: mesesManuales,
                    baches: entraron.length, peso: 60 },
      rotacion: { ...rotacion, dias_promedio: diasProm, baches: rot.lotes,
                  sin_fecha: rot.sin_fecha, peso: 40 },
      calidad: { ...calidad, humedad },
    });
  } catch (e) {
    return serverErr(e);
  }
});

function round2(n) { return Math.round(Number(n) * 100) / 100; }
