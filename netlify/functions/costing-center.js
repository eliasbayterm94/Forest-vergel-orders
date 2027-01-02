'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable } = require('./_lib/costingData');

/**
 * GET /costing-center  (admin)
 *
 * Todo lo que NO tiene costo, agrupado por POR QUÉ.
 *
 * Una lista de 292 baches no dice qué hacer. Cada causa se arregla
 * distinto, y algunas dependen de otras: una mezcla no se puede
 * costear hasta que sus componentes lo estén, y un bache sin materia
 * no se puede recostear por mucho que se insista.
 *
 * Por eso esto es UN endpoint y no cinco llamadas cuadradas en la
 * pantalla: las causas se excluyen entre sí, y decidir cuál aplica
 * necesita ver todo junto.
 *
 * Solo admin: es la foto de lo que está sin valorar.
 */
const CAUSAS = [
  { clave: 'sin_materia', orden: 1,
    titulo: 'Sin materia registrada',
    detalle: 'No se sabe de dónde salió el café. Ni el SQL puede adivinarlo.',
    accion: 'registrar_materia' },
  { clave: 'materia_corta', orden: 2,
    titulo: 'Materia corta',
    detalle: 'Tiene origen, pero por menos kg de los que entraron.',
    accion: 'corregir_materia' },
  { clave: 'sin_tarifa', orden: 3,
    titulo: 'Sin tarifa a su fecha',
    detalle: 'Hay materia, pero no hay T1/T2 vigente ese día.',
    accion: 'ver_tarifas' },
  { clave: 'listo_sin_costo', orden: 4,
    titulo: 'Listos sin costo cerrado',
    detalle: 'Salieron en seco sin costearse. Se pueden costear ya.',
    accion: 'costear' },
  { clave: 'mezcla_bloqueada', orden: 5,
    titulo: 'Mezclas con componente sin costear',
    detalle: 'No se pueden promediar a medias: primero sus componentes.',
    accion: null },
];

exports.handler = requireAuth(['admin'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  try {
    const sb = getSupabase();

    const { data: lots, error: le } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, blend_code, status, lot_kind, is_blend, '
        + 'kg_input_initial, kg_dried_output, start_date, ready_date, processing_stage')
      .neq('status', 'Cancelled');
    if (le) throw new Error(le.message);
    const todos = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');

    // ── Quién ya tiene costo cerrado ───────────────────────────
    // Un snapshot ANULADO no cuenta: ese bache vuelve a estar sin
    // costear, que es justo lo que esta pantalla busca.
    const costeados = new Set();
    {
      const { data, error } = await sb.from('lot_cost_snapshots')
        .select('production_lot_id').is('voided_at', null);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) costeados.add(r.production_lot_id);
    }

    // ── La materia de cada bache ───────────────────────────────
    const materiaKg = new Map();
    {
      const { data, error } = await sb.from('lot_input_sources')
        .select('production_lot_id, kg');
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        materiaKg.set(r.production_lot_id,
          (materiaKg.get(r.production_lot_id) || 0) + Number(r.kg || 0));
      }
    }

    // ── Las tarifas, para saber si alguna cubre su fecha ───────
    const tarifas = [];
    {
      const { data, error } = await sb.from('costing_parameters')
        .select('effective_from').order('effective_from', { ascending: true });
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) tarifas.push(r.effective_from);
    }
    // Una tarifa aplica a las salidas en seco DESDE su fecha. Para un
    // bache que aun no sale, vale la que este vigente hoy.
    const hoy = new Date().toISOString().slice(0, 10);
    const hayTarifaPara = (fecha) => {
      const f = fecha || hoy;
      return tarifas.some((t) => t <= f);
    };

    // ── Los componentes de cada mezcla ─────────────────────────
    const componentesDe = new Map();
    {
      const { data, error } = await sb.from('lot_blend_components')
        .select('blend_lot_id, source_lot_id');
      if (error && !isMissingTable(error)) throw new Error(error.message);
      for (const r of data || []) {
        if (!componentesDe.has(r.blend_lot_id)) componentesDe.set(r.blend_lot_id, []);
        componentesDe.get(r.blend_lot_id).push(r.source_lot_id);
      }
    }

    // ── Clasificar ─────────────────────────────────────────────
    const grupos = new Map(CAUSAS.map((c) => [c.clave, []]));
    for (const l of todos) {
      if (costeados.has(l.id)) continue;            // ya tiene costo

      const fila = {
        id: l.id,
        code: l.bache_code || l.blend_code || l.lot_code,
        status: l.status,
        is_blend: !!l.is_blend,
        start_date: l.start_date,
        ready_date: l.ready_date,
        processing_stage: l.processing_stage,
        kg_input_initial: num(l.kg_input_initial),
        kg_dried_output: num(l.kg_dried_output),
        kg_materia: round2(materiaKg.get(l.id) || 0),
      };

      // Una mezcla se costea desde sus componentes, no desde materia
      // propia: si alguno no tiene costo, esta bloqueada y punto.
      if (l.is_blend) {
        const comps = componentesDe.get(l.id) || [];
        const faltan = comps.filter((c) => !costeados.has(c));
        if (faltan.length > 0) {
          fila.componentes_sin_costear = faltan.length;
          grupos.get('mezcla_bloqueada').push(fila);
          continue;
        }
        grupos.get('listo_sin_costo').push(fila);
        continue;
      }

      if (fila.kg_materia <= 0) { grupos.get('sin_materia').push(fila); continue; }

      // La materia corta se mide contra los kg del bache: es lo que
      // de verdad entro, y el costo solo cubre la parte declarada.
      if (fila.kg_input_initial !== null
          && fila.kg_materia < fila.kg_input_initial - 0.5) {
        fila.kg_faltantes = round2(fila.kg_input_initial - fila.kg_materia);
        grupos.get('materia_corta').push(fila);
        continue;
      }

      if (!hayTarifaPara(l.ready_date)) { grupos.get('sin_tarifa').push(fila); continue; }

      // Tiene materia y tarifa: si ya salio en seco, se puede costear
      // ya. Si sigue en proceso, se costea solo al salir.
      if (l.status === 'Ready' || l.status === 'Delivered') {
        grupos.get('listo_sin_costo').push(fila);
      }
      // En proceso con todo en orden: no es un problema, no se lista.
    }

    const causas = CAUSAS.map((c) => {
      const filas = grupos.get(c.clave) || [];
      filas.sort((a, b) => String(a.code).localeCompare(String(b.code), 'es', { numeric: true }));
      return {
        ...c,
        baches: filas.length,
        // Los kg de un terminado son los secos; los de uno en proceso,
        // los de entrada. Sumarlos juntos seria mezclar dos cosas,
        // asi que se reportan aparte.
        kg_entrada: round2(filas.reduce((s, f) => s + (f.kg_input_initial || 0), 0)),
        kg_seco: round2(filas.reduce((s, f) => s + (f.kg_dried_output || 0), 0)),
        lotes: filas,
      };
    });

    const total = causas.reduce((s, c) => s + c.baches, 0);
    return ok({
      causas,
      total_sin_costear: total,
      hay_tarifas: tarifas.length > 0,
      tarifa_mas_antigua: tarifas[0] || null,
    });
  } catch (e) {
    return serverErr(e);
  }
});

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function round2(n) { return Math.round(Number(n) * 100) / 100; }
