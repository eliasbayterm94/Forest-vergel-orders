'use strict';

const {
  driedLedger, sumShippedFromPartials, sumHeldFromPartials, round2,
} = require('./lotInventory');
const { isMissingTable } = require('./costingData');

/**
 * Los kg de pergamino seco que de VERDAD siguen en bodega, por bache.
 *
 * Esta cuenta vivía dentro de inventory-value. El conteo físico y el
 * balance de masas necesitan exactamente la misma, y copiarla por
 * tercera vez es la forma segura de que las tres se desincronicen:
 * una diferencia entre el inventario y el conteo tiene que venir del
 * café, no de dos cálculos distintos de lo mismo.
 *
 * Devuelve un Map de production_lot_id → {
 *   queda, producido, mezclado, despachado, apartado
 * }
 *
 * OJO con los nombres de columna: shipment_lots tiene
 * kg_dried_shipped y kg_dried_merma, NO kg_dried. Pedir la que no
 * existe devuelve un error de PostgREST, no una columna vacía.
 */
async function warehouseStock(sb, lots) {
  // Lo consumido por mezclas.
  const blended = new Map();
  {
    const { data, error } = await sb
      .from('lot_blend_components')
      .select('source_lot_id, kg_dried_used');
    if (error && !isMissingTable(error)) throw new Error(error.message);
    for (const r of data || []) {
      blended.set(r.source_lot_id,
        (blended.get(r.source_lot_id) || 0) + Number(r.kg_dried_used || 0));
    }
  }

  // Despachos de bache entero. Un borrador APARTA pero no saca: el
  // café sigue físicamente en bodega, así que lo cuenta el conteo.
  const shipWholeKg = new Map();
  const heldWholeKg = new Map();
  // Despachos confirmados SIN kg. El ledger no tiene qué restar, así
  // que el café se queda en bodega para siempre aunque ya se haya
  // ido. En la operación real eran 13.517 kg en cuatro baches de un
  // mismo día.
  const sinKg = new Set();
  {
    const { data, error } = await sb
      .from('shipment_lots')
      .select('production_lot_id, kg_dried_shipped, kg_dried_merma, shipments(status)')
      .is('lot_partial_id', null);
    if (error && !isMissingTable(error)) throw new Error(error.message);
    for (const r of data || []) {
      const sh = r.shipments || {};
      const confirmado = (sh.status || 'confirmed') !== 'draft';
      if (confirmado && r.kg_dried_shipped == null && r.kg_dried_merma == null) {
        sinKg.add(r.production_lot_id);
      }
      const kg = Number(r.kg_dried_shipped || 0) + Number(r.kg_dried_merma || 0);
      const bucket = sh.status === 'draft' ? heldWholeKg : shipWholeKg;
      bucket.set(r.production_lot_id, (bucket.get(r.production_lot_id) || 0) + kg);
    }
  }

  const partials = new Map();
  {
    const { data, error } = await sb
      .from('lot_partials')
      .select('production_lot_id, kg_dried, '
        + 'shipment_lots(kg_dried_shipped, shipment_id, shipments(status))');
    if (error && !isMissingTable(error)) throw new Error(error.message);
    for (const r of data || []) {
      const prev = partials.get(r.production_lot_id) || [];
      prev.push(r);
      partials.set(r.production_lot_id, prev);
    }
  }

  const out = new Map();
  for (const l of lots || []) {
    const ps = partials.get(l.id) || [];
    const dl = driedLedger({
      kgDriedOutput: Number(l.kg_dried_output || 0),
      blendedKg: blended.get(l.id) || 0,
      shippedPartialsKg: sumShippedFromPartials(ps),
      shippedWholeKg: shipWholeKg.get(l.id) || 0,
      heldKg: sumHeldFromPartials(ps) + (heldWholeKg.get(l.id) || 0),
    });
    const queda = round2(Math.max(0, dl.total - dl.out));
    // Café que el sistema dice tener pero cuyo despacho no cuadra.
    // No es que esté: es que no hay con qué restarlo.
    const despachoSinKg = sinKg.has(l.id);
    const entregadoSinDespacho = l.status === 'Delivered' && dl.shipped <= 0.009;
    out.set(l.id, {
      queda,
      producido: round2(dl.total),
      mezclado: round2(dl.blended),
      despachado: round2(dl.shipped),
      apartado: round2(dl.held),
      sin_respaldo: (despachoSinKg || entregadoSinDespacho) && queda > 0.009,
      motivo_sin_respaldo: despachoSinKg ? 'despacho registrado sin kg'
        : (entregadoSinDespacho ? 'marcado entregado sin línea de despacho' : null),
    });
  }
  return out;
}

module.exports = { warehouseStock };
