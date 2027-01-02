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
    // Acotados al año pedido y al anterior. Sin este filtro se traia
    // la historia completa en cada clic, y crece todos los dias.
    //
    // El año anterior entra porque la rotacion cuenta los baches
    // DESPACHADOS en el periodo, y uno puede haber entrado antes de
    // enero. Doce meses de margen sobre un proceso de ~30 dias es
    // holgado de sobra.
    const desdeLotes = `${year - 1}-01-01`;
    const hastaLotes = `${year + 1}-01-01`;
    const { data: lots, error: lotErr } = await sb
      .from('production_lots')
      .select('id, bache_code, process_type, processing_stage, kg_input_initial, '
        + 'kg_dried_output, final_humidity, start_date, ready_date, status')
      .in('status', ['InFermentation', 'Drying', 'Resting', 'Ready', 'Delivered'])
      .is('excluded_at', null)
      .eq('is_blend', false)
      .gte('start_date', desdeLotes)
      .lt('start_date', hastaLotes);
    if (lotErr) throw new Error(lotErr.message);
    let all = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');

    if (proceso) {
      all = all.filter((l) => String(l.process_type || '').toLowerCase() === proceso.toLowerCase());
    }
    const byId = new Map(all.map((l) => [l.id, l]));

    // ── El primer despacho confirmado de cada bache ────────────
    // Un bache despachado en varios envíos cierra con el PRIMERO: es
    // el día en que el café empezó a salir de planta.
    //
    // Se piden primero los ENVIOS del año y despues sus lineas. Traer
    // shipment_lots entero con su join era lo mas caro del endpoint:
    // cada vinculo de despacho jamas creado, en cada clic.
    const despacho = new Map();
    {
      const { data: envios, error: e1 } = await sb
        .from('shipments')
        .select('id, shipment_date')
        .eq('status', 'confirmed')
        .gte('shipment_date', `${year}-01-01`)
        .lt('shipment_date', `${year + 1}-01-01`);
      if (e1) throw new Error(e1.message);
      const fechaDe = new Map((envios || []).map((e) => [e.id, e.shipment_date]));

      if (fechaDe.size > 0) {
        const { data: links, error: e2 } = await sb
          .from('shipment_lots')
          .select('production_lot_id, shipment_id')
          .in('shipment_id', [...fechaDe.keys()]);
        if (e2) throw new Error(e2.message);
        for (const r of links || []) {
          const fecha = fechaDe.get(r.shipment_id);
          if (!fecha) continue;
          const prev = despacho.get(r.production_lot_id);
          if (!prev || fecha < prev) despacho.set(r.production_lot_id, fecha);
        }
      }
    }

    // ── Los puntajes de Forest ─────────────────────────────────
    // Sin .in(ids): con 600 baches eso manda 22 KB de UUID en la
    // URL. Se traen todos los de Forest (unos cientos) y se filtran
    // aca, que es mas barato que la URL gigante.
    const scores = new Map();
    if (all.length > 0) {
      const vivos = new Set(all.map((l) => l.id));
      const { data, error } = await sb
        .from('lot_quality_scores')
        .select('production_lot_id, source, score, cupped_on')
        .eq('source', 'forest')              // el de Forest es el que cuenta
        .is('lot_partial_id', null);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        if (vivos.has(r.production_lot_id)) scores.set(r.production_lot_id, num(r.score));
      }
    }

    const ctx = { year, all, byId, despacho, scores, metaMes };

    // ── Los cuatro trimestres, para la franja del año ──────────
    // Se guarda el calculo crudo: el trimestre elegido es uno de
    // estos cuatro, y calcularlo otra vez era un sexto recorrido de
    // todos los baches en cada clic.
    const crudos = {};
    const trimestres = [1, 2, 3, 4].map((n) => {
      const r = periodo(ctx, QUARTER_MONTHS[n]);
      crudos[n] = r;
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
    crudos.anio = anual;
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
    // El detalle es lo unico que falta del periodo elegido: lo demas
    // ya se calculo arriba.
    const meses = quarter ? QUARTER_MONTHS[quarter] : [1,2,3,4,5,6,7,8,9,10,11,12];
    const base = crudos[quarter || 'anio'];
    const hoy = new Date().toISOString().slice(0, 10);
    const sel = {
      ...base,
      baches: detalleDe(ctx, meses, base),
      pendientes: pendientesDe(ctx, base, hoy),
    };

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
      pendientes: sel.pendientes,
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
function periodo(ctx, meses) {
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

  return out;
}

/**
 * Los nueve indicadores de "qué falta".
 *
 * Son FIJOS: aparecen siempre, aunque esten en verde. Si los que
 * cumplen desaparecieran, la lista cambiaria de forma cada trimestre
 * y habria que releerla entera en vez de escanearla.
 *
 * Solo se calcula para el periodo ELEGIDO: los cuatro trimestres de
 * la franja no lo muestran.
 */
function pendientesDe(ctx, base, hoy) {
  const { all, despacho, scores } = ctx;
  const from = base.desde, to = base.hasta;
  const cal = base.calidad || {};
  const castigo = (cal.humedad && cal.humedad.castigo) || 0;

  // ── Dias que quedan: solo si el periodo esta EN CURSO ──
  // Un trimestre cerrado no tiene dias por delante, y decir "quedan
  // 0" invita a creer que hay algo por hacer hoy.
  let diasRestantes = null, diasCorridos = null;
  if (hoy >= from && hoy < to) {
    diasRestantes = Math.max(0, Math.round((Date.parse(to) - Date.parse(hoy)) / 86400000));
    diasCorridos = Math.max(1, Math.round((Date.parse(hoy) - Date.parse(from)) / 86400000));
  }

  // ── Calidad ──
  const salieron = all.filter((l) => l.ready_date >= from && l.ready_date < to);
  const sinCatar = salieron.filter((l) => !scores.has(l.id));
  const kgSalieron = round2(salieron.reduce((a, l) => a + (num(l.kg_dried_output) || 0), 0));
  const kgSinCatar = round2(sinCatar.reduce((a, l) => a + (num(l.kg_dried_output) || 0), 0));
  const kgCatado = cal.kg_con_puntaje || 0;

  const niveles = (cal.niveles || []).filter((n) => n.salarios > 0).map((n) => ({
    nivel: n.nivel,
    etiqueta: n.etiqueta,
    salarios: n.salarios,
    minScore: n.minScore,
    share_pedido: n.minShare,
    share_actual: n.share,
    cumple: !!n.cumple,
    // Cuanto cafe mas tendria que estar sobre el puntaje, con el
    // volumen catado de HOY. Si se catan mas lotes el denominador
    // crece y esta cifra cambia: por eso el indicador de "sin catar"
    // va primero.
    kg_faltantes: kgCatado > 0 && !n.cumple
      ? round2(Math.max(0, (n.minShare / 100) * kgCatado - (n.kg || 0)))
      : 0,
  }));

  // ── Produccion ──
  const metaKg = base.meta.kg_cherry_equivalent || 0;
  const logrado = base.produccion.kg_cereza_equivalente || 0;
  const UMBRAL = 90;
  const kgParaUmbral = metaKg > 0
    ? round2(Math.max(0, (UMBRAL / 100) * metaKg - logrado))
    : null;
  // Los que siguen en planta: kg que todavia pueden entrar al periodo.
  const enProceso = all.filter((l) =>
    ['InFermentation', 'Drying', 'Resting'].includes(l.status)
    && l.start_date >= from && l.start_date < to);
  const kgEnProceso = round2(enProceso.reduce(
    (a, l) => a + cherryEquivalent(l.kg_input_initial, l.processing_stage), 0));

  // ── Rotacion ──
  const metaDias = base.meta.rotation_days;
  const prom = base.rotacion.dias_promedio;
  const margen = (metaDias !== null && prom !== null) ? round2(metaDias - prom) : null;
  // Listos que aun no salen: cuando salgan entran al promedio con
  // los dias que lleven, asi que son riesgo, no inventario quieto.
  const sinDespachar = all.filter((l) =>
    l.status === 'Ready' && l.ready_date && l.ready_date < to && !despacho.has(l.id));
  const kgSinDespachar = round2(sinDespachar.reduce((a, l) => a + (num(l.kg_dried_output) || 0), 0));
  let masViejo = null;
  for (const l of sinDespachar) {
    if (!l.start_date) continue;
    const d = Math.round((Date.parse(hoy) - Date.parse(l.start_date)) / 86400000);
    if (Number.isFinite(d) && (masViejo === null || d > masViejo)) masViejo = d;
  }

  return {
    dias_restantes: diasRestantes,
    dias_corridos: diasCorridos,
    calidad: {
      sin_catar: {
        baches: sinCatar.length,
        kg: kgSinCatar,
        pct_del_volumen: kgSalieron > 0 ? round2((kgSinCatar / kgSalieron) * 100) : null,
      },
      niveles,
    },
    produccion: {
      umbral_pct: UMBRAL,
      kg_para_umbral: kgParaUmbral,
      ritmo_necesario: (kgParaUmbral !== null && diasRestantes)
        ? round2(kgParaUmbral / diasRestantes) : null,
      ritmo_actual: diasCorridos ? round2(logrado / diasCorridos) : null,
      en_proceso: { baches: enProceso.length, kg_cereza_equivalente: kgEnProceso },
    },
    rotacion: {
      margen_dias: margen,
      sin_despachar: { baches: sinDespachar.length, kg: kgSinDespachar, dias_mas_viejo: masViejo },
    },
  };
}

/**
 * El detalle bache por bache del periodo.
 *
 * Vive aparte de periodo() porque solo el periodo ELEGIDO lo
 * necesita: calcularlo para los cuatro trimestres seria cuatro
 * veces el trabajo para tres listas que nadie mira.
 *
 * Recalcula tres filtros sobre los baches ya cargados, que es un
 * recorrido barato — no vuelve a la base.
 */
function detalleDe(ctx, meses, base) {
  const { all, byId, despacho, scores } = ctx;
  const from = base.desde;
  const to = base.hasta;
  const castigo = (base.calidad && base.calidad.humedad && base.calidad.humedad.castigo) || 0;

  // Una fila por bache que toque CUALQUIERA de los tres: entro,
  // salio en seco o se despacho en el periodo.
  const vistos = new Map();
  const sumar = (l) => { if (l && !vistos.has(l.id)) vistos.set(l.id, l); };
  for (const l of all) {
    if (l.start_date >= from && l.start_date < to) sumar(l);
    if (l.ready_date >= from && l.ready_date < to) sumar(l);
  }
  const salida = new Map();
  for (const [lotId, fecha] of despacho) {
    if (!(fecha >= from && fecha < to)) continue;
    const l = byId.get(lotId);
    if (!l) continue;
    sumar(l);
    if (l.start_date) {
      const dias = Math.round((Date.parse(fecha) - Date.parse(l.start_date)) / 86400000);
      salida.set(lotId, { fecha, dias: Number.isFinite(dias) && dias >= 0 ? dias : null });
    } else salida.set(lotId, { fecha, dias: null });
  }

  return [...vistos.values()].map((l) => {
    const d = salida.get(l.id);
    const score = scores.has(l.id) ? scores.get(l.id) : null;
    const ajustado = score === null ? null : round2(score - castigo);
    return {
      id: l.id,
      bache_code: l.bache_code,
      process_type: l.process_type,
      processing_stage: l.processing_stage,
      start_date: l.start_date,
      ready_date: l.ready_date,
      shipped_date: d ? d.fecha : null,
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

/** En qué banda cae un puntaje ya ajustado por humedad. */
function bandaDe(score) {
  if (score === null) return null;
  if (score >= 88) return 'n3';
  if (score >= 87) return 'n2';
  if (score >= 86) return 'n1';
  return 'bajo';
}

function round2(n) { return Math.round(Number(n) * 100) / 100; }
