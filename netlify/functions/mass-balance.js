'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');
const { isMissingTable, listReceptions, listAllDraws } = require('./_lib/costingData');
const { computeYard } = require('./_lib/yard');
const { warehouseStock } = require('./_lib/warehouseStock');
const { CONVERSION_BANDS } = require('./_lib/plausibility');

/**
 * GET /mass-balance   (admin)
 *
 * TRES balances, no uno. La cereza pierde ~75 % de su peso al
 * secarse: un solo "entró = salió" nunca cuadra y no sirve de
 * control. Cada balance compara cosas del mismo peso.
 *
 *   1 · Cereza   recibido − consumido = patio
 *   2 · Secado   el rendimiento de cada bache contra su cohorte
 *   3 · Bodega   producido − mezclas − despachos = bodega
 *
 * Los balances 1 y 3 comparan contra un conteo físico, así que ven
 * faltante en patio o en bodega. El 2 es el único que puede ver
 * pérdida DENTRO del proceso: café que se va entre el despulpado y
 * el secado no aparece en ninguno de los otros dos.
 *
 * SOBRE EL BALANCE 2, que es fácil de malinterpretar: el rendimiento
 * "esperado" sale de la mediana de los baches del mismo proceso y
 * etapa. Como se deriva de los mismos datos, el TOTAL siempre va a
 * dar cerca de cero y no prueba nada. Lo que sí significa algo son
 * los baches que se apartan de su cohorte, y esos son los que se
 * listan.
 */
const DESVIACION_ALERTA = 0.15;   // 15 % contra la mediana de su cohorte

exports.handler = requireAuth(['admin'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);
  try {
    const sb = getSupabase();

    // ── 1 · Cereza ────────────────────────────────────────────
    let cereza = null;
    try {
      const { receptions } = await listReceptions(sb, {});
      const { draws } = await listAllDraws(sb);
      const { data: poolRows } = await sb.from('cost_pools').select('*');
      const { data: suppliers } = await sb.from('suppliers').select('id, name');
      const yard = computeYard({
        receptions: receptions || [], draws: draws || [],
        pools: poolRows || [], suppliers: suppliers || [],
      });
      const b = yard.balance || {};
      cereza = {
        recibido: b.kg_net_received ?? 0,
        consumido: b.kg_sent_to_production ?? 0,
        debe_quedar: b.kg_on_hand ?? 0,
        // El patio todavía no se cuenta físicamente: el conteo de
        // hoy es solo de bodega. Decir "cuadra" sin haber contado
        // sería afirmar algo que nadie verificó.
        contado: null,
        diferencia: null,
        estado: 'sin_conteo',
      };
    } catch (e) {
      cereza = { error: e.message, estado: 'error' };
    }

    // ── Los baches ────────────────────────────────────────────
    const { data: lots, error: le } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, blend_code, status, lot_kind, is_blend, '
        + 'process_type, processing_stage, kg_input_initial, kg_dried_output, ready_date')
      .is('excluded_at', null);
    if (le) throw new Error(le.message);
    const principales = (lots || []).filter((l) => (l.lot_kind || 'main') === 'main');

    // ── 2 · Secado ────────────────────────────────────────────
    // Solo baches propios ya secos: una mezcla no tiene rendimiento
    // de secado, su peso de entrada es una copia del seco.
    const secos = principales.filter((l) => !l.is_blend
      && num(l.kg_input_initial) > 0 && num(l.kg_dried_output) > 0);

    const cohortes = new Map();
    for (const l of secos) {
      const k = `${l.process_type || '?'}·${l.processing_stage || '?'}`;
      if (!cohortes.has(k)) cohortes.set(k, []);
      cohortes.get(k).push(num(l.kg_input_initial) / num(l.kg_dried_output));
    }
    const medianas = new Map();
    for (const [k, vals] of cohortes) medianas.set(k, mediana(vals));

    const fuera = [];
    // El NETO en kg sobre TODOS los baches, no solo los que se pasan
    // del umbral.
    //
    // Es la lectura que distingue las dos causas. Cuando no se sabe
    // exacto cuánto era cada bache —se mezcló un poco al despulpar,
    // se repartió un patio entre dos— el café de uno aparece en el
    // otro: a uno le sobra lo que al otro le falta, y el neto se va
    // a cero. Contar alertas no distingue ese caso de una pérdida
    // real, y son cosas muy distintas.
    let exceso = 0, faltante = 0, bachesComparables = 0;
    for (const l of secos) {
      const k = `${l.process_type || '?'}·${l.processing_stage || '?'}`;
      const med = medianas.get(k);
      const conv = num(l.kg_input_initial) / num(l.kg_dried_output);
      // Una cohorte de uno no tiene contra qué comparar: su propia
      // mediana es él mismo y la desviación siempre daría cero.
      if (!med || cohortes.get(k).length < 4) continue;
      const desv = (conv - med) / med;
      const difKg = num(l.kg_dried_output) - num(l.kg_input_initial) / med;
      bachesComparables += 1;
      if (difKg > 0) exceso += difKg; else faltante += -difKg;
      const banda = CONVERSION_BANDS[l.processing_stage || ''] || null;
      const fueraDeBanda = banda && (conv < banda.min || conv > banda.max);
      if (Math.abs(desv) < DESVIACION_ALERTA && !fueraDeBanda) continue;
      fuera.push({
        code: l.bache_code || l.lot_code,
        process_type: l.process_type, processing_stage: l.processing_stage,
        ready_date: l.ready_date,
        kg_entrada: round2(l.kg_input_initial),
        kg_seco: round2(l.kg_dried_output),
        conversion: round4(conv),
        conversion_cohorte: round4(med),
        // Una conversión ALTA significa menos seco del esperado.
        kg_seco_esperado: round2(num(l.kg_input_initial) / med),
        kg_diferencia: round2(num(l.kg_dried_output) - num(l.kg_input_initial) / med),
        desviacion_pct: round2(desv * 100),
        fuera_de_banda: !!fueraDeBanda,
      });
    }
    fuera.sort((a, b) => a.kg_diferencia - b.kg_diferencia);

    const neto = exceso - faltante;
    const bruto = exceso + faltante;
    // Si lo que sobra y lo que falta son del mismo tamaño, el café
    // no se perdió: cambió de bache. Ese es el caso de atribución.
    const seCompensan = bruto > 0 && Math.abs(neto) < bruto * 0.20;

    const secado = {
      baches: secos.length,
      baches_comparables: bachesComparables,
      kg_entrada: round2(secos.reduce((t, l) => t + num(l.kg_input_initial), 0)),
      kg_seco: round2(secos.reduce((t, l) => t + num(l.kg_dried_output), 0)),
      neto_kg: round2(neto),
      exceso_kg: round2(exceso),
      faltante_kg: round2(faltante),
      se_compensan: seCompensan,
      cohortes: [...medianas.entries()]
        .map(([k, m]) => ({ cohorte: k, baches: cohortes.get(k).length, conversion_mediana: round4(m) }))
        .filter((c) => c.baches >= 4)
        .sort((a, b) => b.baches - a.baches),
      fuera_de_rango: fuera,
      umbral_pct: DESVIACION_ALERTA * 100,
      // Sin esto el número de arriba se lee como un control y no lo es.
      nota: seCompensan
        ? 'Lo que le sobra a unos es casi lo mismo que le falta a otros, así que el café '
          + 'no se perdió: se atribuyó al bache equivocado. Pasa cuando no se sabe exacto '
          + 'cuánto era cada uno — un patio repartido entre dos, o una mezcla al despulpar.'
        : 'Lo que falta NO se compensa con lo que sobra: la diferencia no se explica por '
          + 'atribución entre baches. Vale mirar si los faltantes se concentran en una '
          + 'semana o un proceso.',
      nota_metodo: 'El rendimiento esperado sale de la mediana de los baches del mismo '
          + 'proceso y etapa. Por eso el neto detecta si las diferencias se compensan, '
          + 'pero NO vería una pérdida pareja en toda la cohorte: esa se la tragaría la '
          + 'mediana.',
    };

    // ── 3 · Bodega ────────────────────────────────────────────
    const conCafe = principales.filter((l) => l.status === 'Ready' || l.status === 'Delivered');
    const stock = await warehouseStock(sb, conCafe);
    let producido = 0, mezclado = 0, despachado = 0, apartado = 0, queda = 0;
    let sinRespaldoKg = 0;
    const sinRespaldo = [];
    for (const l of conCafe) {
      const s = stock.get(l.id) || {};
      producido += s.producido || 0;
      mezclado += s.mezclado || 0;
      despachado += s.despachado || 0;
      apartado += s.apartado || 0;
      queda += s.queda || 0;
      // Sin esto, café cuyo despacho nunca se registró bien infla el
      // "debe quedar" mes tras mes y el faltante se lee como pérdida.
      if (s.sin_respaldo) {
        sinRespaldoKg += s.queda || 0;
        sinRespaldo.push({
          code: l.bache_code || l.blend_code || l.lot_code,
          kg: round2(s.queda), motivo: s.motivo_sin_respaldo,
          ready_date: l.ready_date,
        });
      }
    }
    sinRespaldo.sort((a, b) => b.kg - a.kg);

    // El último conteo APROBADO: uno cerrado sin aprobar todavía no
    // es una verdad que nadie haya revisado.
    let conteo = null;
    {
      const { data, error } = await sb.from('inventory_counts')
        .select('id, count_date, status, approved_at, approved_by')
        .eq('scope', 'warehouse').eq('status', 'approved')
        .order('count_date', { ascending: false }).limit(1);
      if (error && !isMissingTable(error)) throw new Error(error.message);
      conteo = (data || [])[0] || null;
    }
    let contado = null, sinContar = 0;
    if (conteo) {
      const { data, error } = await sb.from('inventory_count_lines')
        .select('kg_counted').eq('count_id', conteo.id);
      if (error) throw new Error(error.message);
      const filas = data || [];
      // Sin contar no es cero: esas líneas quedan fuera de la suma.
      const conValor = filas.filter((f) => f.kg_counted != null);
      sinContar = filas.length - conValor.length;
      contado = round2(conValor.reduce((t, f) => t + Number(f.kg_counted), 0));
    }

    const bodega = {
      producido: round2(producido),
      mezclado: round2(mezclado),
      despachado: round2(despachado),
      apartado: round2(apartado),
      debe_quedar: round2(queda),
      // Lo que el sistema dice tener pero cuyo despacho no cuadra: no
      // es café, es registro faltante. Se nombra y se descuenta, en
      // vez de dejar que infle el total.
      sin_respaldo_kg: round2(sinRespaldoKg),
      sin_respaldo: sinRespaldo.slice(0, 30),
      debe_quedar_confiable: round2(queda - sinRespaldoKg),
      contado,
      // La comparación va contra lo CONFIABLE: comparar contra el
      // total inflado haría ver un faltante que no existe.
      diferencia: contado != null ? round2(contado - (queda - sinRespaldoKg)) : null,
      conteo: conteo ? {
        fecha: conteo.count_date, aprobado_por: conteo.approved_by,
        aprobado_en: conteo.approved_at, sin_contar: sinContar,
      } : null,
      // Un conteo parcial no puede juzgar el total: lo no pesado no
      // es faltante.
      estado: contado == null ? 'sin_conteo' : (sinContar > 0 ? 'parcial' : 'completo'),
    };

    return ok({ cereza, secado, bodega });
  } catch (e) {
    return serverErr(e);
  }
});

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function round2(n) { return Math.round(Number(n) * 100) / 100; }
function round4(n) { return Math.round(Number(n) * 10000) / 10000; }
function mediana(vals) {
  const v = vals.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
