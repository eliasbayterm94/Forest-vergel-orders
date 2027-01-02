'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');
const {
  cherryEquivalent, productionScore, rotationScore,
  qualityScore, humidityPenalty, bonusSalaries, num,
} = require('./_lib/plantKpi');

/**
 * GET /plant-kpi-report?year=2027[&quarter=1][&process=Natural]
 *   (admin, forest, finca)
 *
 * Los tres KPI. Mide, no paga.
 *
 * Qué entra en cada uno:
 *   · Producción — baches que ENTRARON a planta en el periodo, en kg
 *     de cereza equivalente (despulpado x2, seco x5).
 *   · Rotación   — baches DESPACHADOS en el periodo, del día que
 *     entraron al día del despacho. Se mide sobre los lotes, no
 *     promediando meses: un mes con 3 lotes no puede pesar igual que
 *     uno con 80.
 *   · Calidad    — volumen seco de los baches que salieron en seco en
 *     el periodo, por umbral de puntaje de FOREST.
 *
 * Sin `quarter` el periodo es el AÑO entero.
 *
 * La respuesta trae SIEMPRE los cuatro trimestres (`trimestres`), para
 * que el tablero pinte el año sin pedir cuatro veces, y el detalle
 * bache por bache del periodo elegido (`baches`), para la tabla.
 *
 * El filtro `process` recorta QUÉ BACHES entran. Ojo: la meta no se
 * recorta con él — es del total —, así que con el filtro puesto el %
 * contra meta deja de ser el del bono. La respuesta lo marca en
 * `filtrado`.
 */
const QUARTER_MONTHS = { 1: [1, 2, 3], 2: [4, 5, 6], 3: [7, 8, 9], 4: [10, 11, 12] };

exports.handler = requireAuth(['admin', 'forest', 'finca'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  const q = event.queryStringParameters || {};
  const year = Number(q.year);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    return badReq('year inválido', 'INVALID_YEAR');
  }
  // Sin quarter el periodo es el año. Con uno, tiene que ser 1 a 4.
  const tieneQ = q.quarter !== undefined && q.quarter !== null && q.quarter !== '';
  const quarter = tieneQ ? Number(q.quarter) : null;
  if (tieneQ && !QUARTER_MONTHS[quarter]) return badReq('quarter debe ser 1 a 4', 'INVALID_QUARTER');

  const proceso = (q.process || '').trim() || null;

  try {
    const sb = getSupabase();

    // ── Metas y cifras a mano: los doce meses de una ───────────
    const metaMes = new Map();      // mes -> { kg, dias, manual, motivo }
    {
      const { data, error } = await sb.from('monthly_kpi_targets')
        .select('month, kg_cherry_equivalent, rotation_days, kg_manual_override, manual_reason')
        .eq('year', year);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        metaMes.set(Number(r.month), {
          kg: num(r.kg_cherry_equivalent),
          dias: num(r.rotation_days),
          manual: num(r.kg_manual_override),
          motivo: r.manual_reason || null,
        });
      }
    }

    // ── Los baches ─────────────────────────────────────────────
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, process_type, processing_stage, kg_input_initial, '
        + 'kg_dried_output, final_humidity, start_date, ready_date, status')
      .in('status', ['InFermentation', 'Drying', 'Resting', 'Ready', 'Delivered'])
      .eq('is_blend', false);
    if (lotErr) throw new Error(lotErr.message);
    let all = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');

    if (proceso) {
      all = all.filter((l) => String(l.process_type || '').toLowerCase() === proceso.toLowerCase());
    }
    const byId = new Map(all.map((l) => [l.id, l]));

    // ── El primer despacho confirmado de cada bache ────────────
    // Un bache despachado en varios envíos cierra con el PRIMERO: es
    // el día en que el café empezó a salir de planta.
    const despacho = new Map();
    {
      const { data: links, error } = await sb
        .from('shipment_lots')
        .select('production_lot_id, shipments(shipment_date, status)');
      if (error) throw new Error(error.message);
      for (const r of links || []) {
        const sh = r.shipments || {};
        if (sh.status && sh.status !== 'confirmed') continue;
        if (!sh.shipment_date) continue;
        const prev = despacho.get(r.production_lot_id);
        if (!prev || sh.shipment_date < prev) despacho.set(r.production_lot_id, sh.shipment_date);
      }
    }

    // ── Los puntajes de Forest ─────────────────────────────────
    const scores = new Map();
    if (all.length > 0) {
      const { data, error } = await sb
        .from('lot_quality_scores')
        .select('production_lot_id, source, score, cupped_on')
        .in('production_lot_id', all.map((l) => l.id))
        .eq('source', 'forest')              // el de Forest es el que cuenta
        .is('lot_partial_id', null);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) scores.set(r.production_lot_id, num(r.score));
    }

    const ctx = { year, all, byId, despacho, scores, metaMes };

    // ── Los cuatro trimestres, para la franja del año ──────────
    const trimestres = [1, 2, 3, 4].map((n) => {
      const r = periodo(ctx, QUARTER_MONTHS[n]);
      return {
        quarter: n,
        bono: r.bono,
        // La meta va junto al logro: "521.818" sin su meta al lado no
        // dice si el trimestre cumplio. Era el dato que faltaba.
        meta: r.meta,
        produccion: { pct: r.produccion.pct, cumple: r.produccion.cumple,
                      kg_cereza_equivalente: r.produccion.kg_cereza_equivalente },
        rotacion: { pct: r.rotacion.pct, cumple: r.rotacion.cumple,
                    dias_promedio: r.rotacion.dias_promedio, baches: r.rotacion.baches },
        calidad: { nivel: r.premio.nivel, etiqueta: r.premio.nivel_etiqueta,
                   sin_medir: r.premio.sin_calidad_medida },
        premio: r.premio,
      };
    });
    const conBono = trimestres.filter((t) => t.bono !== null);
    const bonoAnual = conBono.length > 0
      ? round2(conBono.reduce((s, t) => s + t.bono, 0) / conBono.length)
      : null;
    // Lo que de verdad se gana en el año son los salarios SUMADOS,
    // no el promedio de porcentajes: un trimestre sin nivel aporta
    // cero por mucho que su cumplimiento diga 40 %.
    const salariosAnual = round2(trimestres.reduce((s, t) => s + (t.premio?.salarios || 0), 0));

    // El AÑO entero, aunque el periodo elegido sea un trimestre: es
    // el numero con el que se cierra, y sumarlo a mano desde cuatro
    // tarjetas no es ver una meta.
    const anual = periodo(ctx, [1,2,3,4,5,6,7,8,9,10,11,12]);
    const resumenAnual = {
      meta: anual.meta,
      produccion: {
        kg_cereza_equivalente: anual.produccion.kg_cereza_equivalente,
        pct: anual.produccion.pct,
        cumple: anual.produccion.cumple,
        // Cuanto falta, que es lo accionable. Nunca negativo: pasarse
        // de la meta no es "faltan -50.000 kg".
        falta: anual.meta.kg_cherry_equivalent > 0
          ? Math.max(0, round2(anual.meta.kg_cherry_equivalent - anual.produccion.kg_cereza_equivalente))
          : null,
      },
      rotacion: {
        dias_promedio: anual.rotacion.dias_promedio,
        pct: anual.rotacion.pct,
        cumple: anual.rotacion.cumple,
        baches: anual.rotacion.baches,
      },
      trimestres_que_pagaron_produccion: trimestres.filter((t) => t.produccion.cumple > 0).length,
    };

    // ── El periodo elegido, con detalle ────────────────────────
    const meses = quarter ? QUARTER_MONTHS[quarter] : [1,2,3,4,5,6,7,8,9,10,11,12];
    const sel = periodo(ctx, meses, { detalle: true });

    return ok({
      year, quarter, desde: sel.desde, hasta: sel.hasta,
      filtrado: proceso
        ? { process: proceso,
            aviso: 'La meta es del total y no se recorta con el filtro: '
                 + 'el % contra meta deja de ser el del bono.' }
        : null,
      anio: { trimestres, bono_promedio: bonoAnual, salarios: salariosAnual, ...resumenAnual },
      meta: sel.meta,
      produccion: sel.produccion,
      rotacion: sel.rotacion,
      calidad: sel.calidad,
      bono: sel.bono,
      premio: sel.premio,
      baches: sel.baches,
    });
  } catch (e) {
    return serverErr(e);
  }
});

/**
 * Los tres indicadores de un periodo, desde lo que ya está en memoria.
 * No toca la base: el endpoint lee una vez y esto se llama cinco veces.
 */
function periodo(ctx, meses, { detalle = false } = {}) {
  const { year, all, byId, despacho, scores, metaMes } = ctx;
  const from = `${year}-${String(meses[0]).padStart(2, '0')}-01`;
  const ultimo = meses[meses.length - 1];
  const to = ultimo === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(ultimo + 1).padStart(2, '0')}-01`;

  // ── Metas ──
  const meta = { kg_cherry_equivalent: 0, rotation_days: null, meses_con_meta: 0 };
  for (const m of meses) {
    const t = metaMes.get(m);
    if (!t) continue;
    if (t.kg !== null) { meta.kg_cherry_equivalent += t.kg; meta.meses_con_meta += 1; }
    // La meta de rotación es un techo de días: no se suma. Si los
    // meses traen distinta, manda la más exigente.
    if (t.dias !== null) {
      meta.rotation_days = meta.rotation_days === null ? t.dias : Math.min(meta.rotation_days, t.dias);
    }
  }
  meta.kg_cherry_equivalent = round2(meta.kg_cherry_equivalent);

  // ── Producción: los que ENTRARON ──
  const entraron = all.filter((l) => l.start_date >= from && l.start_date < to);
  const calcPorMes = new Map(meses.map((m) => [m, 0]));
  for (const l of entraron) {
    const m = Number(String(l.start_date).slice(5, 7));
    if (!calcPorMes.has(m)) continue;
    calcPorMes.set(m, calcPorMes.get(m) + cherryEquivalent(l.kg_input_initial, l.processing_stage));
  }
  let kgEq = 0;
  const mesesManuales = [];
  for (const m of meses) {
    const t = metaMes.get(m);
    if (t && t.manual !== null) { kgEq += t.manual; mesesManuales.push({ mes: m, kg: t.manual, motivo: t.motivo }); }
    else kgEq += (calcPorMes.get(m) || 0);
  }
  kgEq = round2(kgEq);
  const kgCalculado = round2([...calcPorMes.values()].reduce((a, b) => a + b, 0));
  const produccion = {
    ...productionScore(kgEq, meta.kg_cherry_equivalent),
    kg_cereza_equivalente: kgEq,
    kg_calculado_de_baches: kgCalculado,
    meses_cargados_a_mano: mesesManuales,
    baches: entraron.length,
    peso: 60,
  };

  // ── Rotación: los DESPACHADOS ──
  const rot = { lotes: 0, dias_total: 0, sin_fecha: 0 };
  const diasPorLote = new Map();
  for (const [lotId, fecha] of despacho) {
    if (!(fecha >= from && fecha < to)) continue;
    const l = byId.get(lotId);
    if (!l) continue;                      // filtrado fuera, no es "sin fecha"
    if (!l.start_date) { rot.sin_fecha += 1; continue; }
    const dias = Math.round((Date.parse(fecha) - Date.parse(l.start_date)) / 86400000);
    if (!Number.isFinite(dias) || dias < 0) { rot.sin_fecha += 1; continue; }
    rot.lotes += 1; rot.dias_total += dias;
    diasPorLote.set(lotId, { dias, salida: fecha });
  }
  const diasProm = rot.lotes > 0 ? round2(rot.dias_total / rot.lotes) : null;
  const rotacion = {
    ...rotationScore(diasProm, meta.rotation_days),
    dias_promedio: diasProm, baches: rot.lotes, sin_fecha: rot.sin_fecha, peso: 40,
  };

  // ── Calidad: los que SALIERON EN SECO ──
  const salieron = all.filter((l) => l.ready_date >= from && l.ready_date < to);
  const paraCalidad = salieron.map((l) => ({
    bache: l.bache_code,
    kg: num(l.kg_dried_output) || 0,
    score: scores.has(l.id) ? scores.get(l.id) : null,
    humidity: num(l.final_humidity),
  }));
  const humedad = humidityPenalty(paraCalidad);
  const calidad = { ...qualityScore(paraCalidad, { humidityPenalty: humedad.castigo }), humedad };

  // ── El bono, EN SALARIOS ──
  // La calidad no suma: define cuantos salarios hay en juego.
  // Produccion y rotacion dicen que fraccion se gana. Sin nivel, el
  // bono es CERO por mucho que se haya producido.
  const premio = bonusSalaries({ produccion, rotacion, calidad });
  const bono = (produccion.cumple === null && rotacion.cumple === null)
    ? null
    : premio.pct_cumplimiento;

  const out = { desde: from, hasta: to, meta, produccion, rotacion, calidad, bono, premio };

  if (detalle) {
    // Una fila por bache que toque CUALQUIERA de los tres: entro,
    // salio en seco o se despacho en el periodo.
    const vistos = new Map();
    const sumar = (l) => { if (l && !vistos.has(l.id)) vistos.set(l.id, l); };
    entraron.forEach(sumar);
    salieron.forEach(sumar);
    for (const lotId of diasPorLote.keys()) sumar(byId.get(lotId));
    out.baches = [...vistos.values()].map((l) => {
      const d = diasPorLote.get(l.id);
      const score = scores.has(l.id) ? scores.get(l.id) : null;
      const ajustado = score === null ? null : round2(score - humedad.castigo);
      return {
        id: l.id,
        bache_code: l.bache_code,
        process_type: l.process_type,
        processing_stage: l.processing_stage,
        start_date: l.start_date,
        ready_date: l.ready_date,
        shipped_date: d ? d.salida : null,
        dias: d ? d.dias : null,
        kg_cereza_equivalente: round2(cherryEquivalent(l.kg_input_initial, l.processing_stage)),
        kg_dried_output: num(l.kg_dried_output),
        final_humidity: num(l.final_humidity),
        score,
        banda: bandaDe(ajustado),
        status: l.status,
      };
    }).sort((a, b) => String(a.bache_code).localeCompare(String(b.bache_code), 'es', { numeric: true }));
  }
  return out;
}

/** En qué banda cae un puntaje ya ajustado por humedad. */
function bandaDe(score) {
  if (score === null) return null;
  if (score >= 88) return 'n3';
  if (score >= 87) return 'n2';
  if (score >= 86) return 'n1';
  return 'bajo';
}

function round2(n) { return Math.round(Number(n) * 100) / 100; }
