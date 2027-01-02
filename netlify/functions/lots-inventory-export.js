'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');
const {
  driedLedger, sumBlendedKg, sumShippedFromPartials, sumHeldFromPartials, round2,
} = require('./_lib/lotInventory');

/**
 * GET /lots-inventory-export  (admin, forest)
 *
 * Todos los baches que estan EN PROCESO o EN BODEGA, uno por fila, para
 * bajar como CSV y contrastar contra un conteo fisico.
 *
 *   ?include_shipped=true   agrega tambien los ya despachados
 *
 * No calcula nada: es el estado tal como esta guardado. Un contraste de
 * inventario necesita el dato crudo, no uno derivado — si el export
 * dedujera kg, una diferencia contra el conteo no diria si el problema
 * esta en la bodega o en la formula.
 *
 * Trae kg_dried_output Y kg_green_actual porque un conteo fisico puede
 * estar en cualquiera de los dos: pergamino en bodega, verde ya
 * trillado. Quien contrasta decide cual columna mira.
 */

const IN_PROCESS = ['InFermentation', 'Drying', 'Resting'];

exports.handler = requireAuth(['admin', 'forest'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed();
  const includeShipped = String(
    (event.queryStringParameters || {}).include_shipped || ''
  ).toLowerCase() === 'true';

  try {
    const sb = getSupabase();

    const { data: lots, error } = await sb
      .from('production_lots')
      .select('id, bache_code, lot_code, status, processing_stage, process_type, '
        + 'kg_input_initial, kg_cherry_input, kg_despulpado_input, kg_dried_output, '
        + 'kg_green_actual, kg_green_expected, factor_rendimiento, final_humidity, '
        + 'start_date, drying_start_date, resting_start_date, ready_date, delivered_date, '
        + 'is_blend, blend_code, sub_bache_number, reference_id, notes')
      .in('status', [...IN_PROCESS, 'Ready', 'Delivered'])
      .is('excluded_at', null)
      .order('bache_code', { ascending: true });
    if (error) throw new Error(error.message);

    const rows = lots || [];
    if (rows.length === 0) return ok({ lots: [], counts: emptyCounts() });

    const ids = rows.map((l) => l.id);

    // Que bache salio en que despacho. Un bache despachado no es
    // inventario de cierre, y marcarlo mal en cualquiera de los dos
    // sentidos mueve el total.
    // Lo despachado se SUMA, no se marca si/no. Un bache de 4.357 kg
    // que despacho 4.200 tiene 157 en bodega, no 4.357: tratar el
    // despacho como un booleano reporta como inventario cafe que ya
    // salio. La merma cuenta como kg salidos de bodega.
    const shipped = new Map();   // lot_id -> {code,date,kg,sacos}  (ultimo despacho)
    const shipKg = new Map();    // lot_id -> kg confirmados (whole/by-kg)
    const heldKg = new Map();    // lot_id -> kg apartados en borrador
    {
      const { data, error: e2 } = await sb
        .from('shipment_lots')
        .select('production_lot_id, kg_dried_shipped, kg_dried_merma, num_sacos, '
          + 'shipments(shipment_code, shipment_date, status)')
        .in('production_lot_id', ids)
        .is('lot_partial_id', null);
      if (e2) throw new Error(e2.message);
      for (const r of data || []) {
        const sh = r.shipments || {};
        const kg = Number(r.kg_dried_shipped || 0) + Number(r.kg_dried_merma || 0);
        const isDraft = sh.status === 'draft';
        const bucket = isDraft ? heldKg : shipKg;
        bucket.set(r.production_lot_id, (bucket.get(r.production_lot_id) || 0) + kg);
        if (!isDraft) {
          shipped.set(r.production_lot_id, {
            code: sh.shipment_code || '',
            date: sh.shipment_date || '',
            kg: r.kg_dried_shipped,
            sacos: r.num_sacos,
          });
        }
      }
    }

    // Lo que este bache aporto a mezclas: salio de bodega igual que un
    // despacho. Sin esto, el cafe mezclado se cuenta dos veces (en el
    // bache fuente y en la mezcla).
    const blended = new Map();
    {
      const { data, error: eb } = await sb
        .from('lot_blend_components')
        .select('source_lot_id, kg_dried_used')
        .in('source_lot_id', ids);
      if (eb) throw new Error(eb.message);
      for (const r of data || []) {
        blended.set(r.source_lot_id,
          (blended.get(r.source_lot_id) || 0) + Number(r.kg_dried_used || 0));
      }
    }

    // La variedad va en el export porque es lo que deja reconocer un
    // bache cuando el codigo del conteo no coincide con el del sistema.
    const varieties = new Map();
    {
      const { data, error: e3 } = await sb
        .from('production_lot_varieties')
        .select('production_lot_id, coffee_varieties(name)')
        .in('production_lot_id', ids);
      if (e3) throw new Error(e3.message);
      for (const r of data || []) {
        const n = r.coffee_varieties && r.coffee_varieties.name;
        if (!n) continue;
        const prev = varieties.get(r.production_lot_id) || [];
        if (!prev.includes(n)) prev.push(n);
        varieties.set(r.production_lot_id, prev);
      }
    }

    // Los parciales: un bache puede salir en seco por partes (A, B, C) y
    // un conteo fisico las ve como filas distintas. Van como filas
    // aparte, marcadas, porque sus kg YA estan dentro de los del bache
    // padre: sumarlas sin mirar la columna 'tipo' duplica el inventario.
    const partials = new Map();
    {
      const { data, error: e5 } = await sb
        .from('lot_partials')
        .select('production_lot_id, parcial_letter, kg_dried, kg_green_yield, '
          + 'factor_rendimiento, completed_at, rejected_at, notes, '
          // Sin este embed, sumShippedFromPartials no ve nada y un
          // despacho hecho via parciales (P1, P2) no se resta: el bache
          // sale con saldo que ya no tiene.
          + 'shipment_lots(kg_dried_shipped, shipment_id, shipments(status))')
        .in('production_lot_id', ids);
      if (e5) throw new Error(e5.message);
      for (const r of data || []) {
        const prev = partials.get(r.production_lot_id) || [];
        prev.push(r);
        partials.set(r.production_lot_id, prev);
      }
    }

    const refs = new Map();
    {
      const refIds = [...new Set(rows.map((l) => l.reference_id).filter(Boolean))];
      if (refIds.length) {
        const { data, error: e4 } = await sb
          .from('coffee_references').select('id, name').in('id', refIds);
        if (e4) throw new Error(e4.message);
        for (const r of data || []) refs.set(r.id, r.name);
      }
    }

    const out = [];
    for (const l of rows) {
      const sh = shipped.get(l.id) || null;
      const ps = partials.get(l.id) || [];

      // La MISMA matematica que /finca/punto-final: disponible =
      // producido - mezclado - despachado - apartado. Una segunda
      // formula aqui seria como la pantalla y el CSV dejan de cuadrar.
      const dl = driedLedger({
        kgDriedOutput: l.kg_dried_output,
        blendedKg: blended.get(l.id) || 0,
        shippedPartialsKg: sumShippedFromPartials(ps),
        shippedWholeKg: shipKg.get(l.id) || 0,
        heldKg: sumHeldFromPartials(ps) + (heldKg.get(l.id) || 0),
      });

      // "En bodega" es tener saldo, no el estado del bache. Un bache
      // Ready que ya se despacho entero sigue siendo Ready y no queda
      // ni un kg: contarlo como inventario infla el total.
      const quedaSaldo = dl.available > 0.01 || dl.held > 0.01;
      const etapa = (l.status === 'Delivered' || (dl.out > 0.01 && !quedaSaldo))
          ? 'despachado'
        : (l.status === 'Ready') ? (quedaSaldo ? 'en bodega' : 'despachado')
        : 'en proceso';
      if (!includeShipped && etapa === 'despachado') continue;
      const code = l.bache_code || l.lot_code || '';
      out.push({
        tipo: 'bache',
        parcial: '',
        bache: code,
        etapa,
        estado: l.status,
        sub_etapa: l.processing_stage || '',
        proceso: l.process_type || '',
        variedad: (varieties.get(l.id) || []).join('/'),
        referencia: refs.get(l.reference_id) || '',
        kg_entrada: num(l.kg_input_initial != null ? l.kg_input_initial : l.kg_cherry_input),
        kg_despulpado: num(l.kg_despulpado_input),
        kg_seco: num(l.kg_dried_output),
        kg_en_bodega: round2(dl.available),
        kg_mezclado: round2(dl.blended),
        kg_salido: round2(dl.shipped),
        kg_apartado: round2(dl.held),
        kg_verde: num(l.kg_green_actual),
        kg_verde_esperado: num(l.kg_green_expected),
        factor: num(l.factor_rendimiento),
        humedad_final: num(l.final_humidity),
        inicio: l.start_date || '',
        inicio_secado: l.drying_start_date || '',
        inicio_reposo: l.resting_start_date || '',
        salio_seco: l.ready_date || '',
        entregado: l.delivered_date || '',
        despacho: sh ? sh.code : '',
        fecha_despacho: sh ? sh.date : '',
        kg_despachados: sh ? num(sh.kg) : null,
        sacos_despachados: sh && sh.sacos != null ? String(sh.sacos) : '',
        es_mezcla: l.is_blend ? 'si' : '',
        mezcla_codigo: l.blend_code || '',
        sub_bache: l.sub_bache_number != null ? String(l.sub_bache_number) : '',
        notas: l.notes || '',
      });

      for (const p of (partials.get(l.id) || []).slice()
             .sort((a, b) => String(a.parcial_letter).localeCompare(String(b.parcial_letter)))) {
        if (p.rejected_at) continue;
        out.push({
          tipo: 'parcial',
          parcial: p.parcial_letter || '',
          bache: code + (p.parcial_letter || ''),
          etapa,
          estado: l.status,
          sub_etapa: '',
          proceso: l.process_type || '',
          variedad: (varieties.get(l.id) || []).join('/'),
          referencia: refs.get(l.reference_id) || '',
          kg_entrada: null,
          kg_despulpado: null,
          kg_seco: num(p.kg_dried),
          kg_en_bodega: null,
          kg_mezclado: null,
          kg_salido: null,
          kg_apartado: null,
          kg_verde: num(p.kg_green_yield),
          kg_verde_esperado: null,
          factor: num(p.factor_rendimiento),
          humedad_final: null,
          inicio: '',
          inicio_secado: '',
          inicio_reposo: '',
          salio_seco: (p.completed_at || '').slice(0, 10),
          entregado: '',
          despacho: sh ? sh.code : '',
          fecha_despacho: sh ? sh.date : '',
          kg_despachados: null,
          sacos_despachados: '',
          es_mezcla: '',
          mezcla_codigo: '',
          sub_bache: '',
          notas: p.notes || '',
        });
      }
    }

    const counts = emptyCounts();
    for (const r of out) {
      if (r.tipo !== 'bache') continue;
      const k = r.etapa === 'en proceso' ? 'en_proceso'
        : r.etapa === 'en bodega' ? 'en_bodega' : 'despachado';
      counts[k].baches += 1;
      counts[k].kg_seco = round2(counts[k].kg_seco
        + (k === 'en_bodega' ? (r.kg_en_bodega || 0) : (r.kg_seco || 0)));
      counts[k].kg_verde = round2(counts[k].kg_verde + (r.kg_verde || 0));
    }

    return ok({ lots: out, counts, include_shipped: includeShipped });
  } catch (e) {
    return serverErr(e);
  }
});

function emptyCounts() {
  const z = () => ({ baches: 0, kg_seco: 0, kg_verde: 0 });
  return { en_proceso: z(), en_bodega: z(), despachado: z() };
}
function num(v) {
  // Number(null) es 0, no NaN. Un bache sin kg secos saldria como 0, y
  // en una conciliacion un 0 se lee como "se conto cero" cuando lo
  // cierto es "todavia no ha salido en seco". Son cosas distintas.
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
