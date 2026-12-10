'use strict';

// Resolver de una fuente de materia: decide el precio CONGELADO y las
// alertas de un consumo, sin insertar nada.
//
// Vive aparte porque lo usan dos endpoints — el consumo suelto y el
// envío múltiple desde "Cereza por procesar" — y tener el cálculo del
// costo en dos lugares es como terminan costeando distinto.
//
// El precio de compra es un HECHO y se congela en el momento del
// consumo. T1 y T2 no: son tarifas que se resuelven en la salida en
// seco, con la versión vigente a esa fecha.

const { getPoolState } = require('./costingData');
const { quoteDraw, receptionNetKg, receptionAmountPaid } = require('./costPool');

const BASES = new Set(['purchase_identified', 'purchase_pool', 'own', 'byproduct']);
const STAGES = new Set(['cereza', 'despulpado', 'seco']);

const r2 = (n) => Math.round(n * 100) / 100;
const cop = (n) => Number(n).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * @returns {{ok:true, fields:object, warning:string|null}}
 *        | {ok:false, status:number, message:string, code:string}
 */
async function resolveInputSource(sb, { cost_basis, reception_id, pool_key, kg }) {
  if (!BASES.has(cost_basis)) {
    return { ok: false, status: 400, code: 'INVALID_BASIS',
             message: `cost_basis debe ser uno de: ${[...BASES].join(', ')}` };
  }
  const kgNum = Number(kg);
  if (!Number.isFinite(kgNum) || kgNum <= 0) {
    return { ok: false, status: 400, code: 'INVALID_KG', message: 'kg debe ser > 0' };
  }

  if (cost_basis === 'own' || cost_basis === 'byproduct') {
    // Sin precio de compra a propósito: el propio lo paga T2 en la
    // salida en seco, y el subproducto es costo cero por política.
    return { ok: true, warning: null,
             fields: { reception_id: null, pool_key: null, purchase_cost_per_kg: null } };
  }

  if (cost_basis === 'purchase_identified') {
    if (!reception_id) {
      return { ok: false, status: 400, code: 'RECEPTION_REQUIRED',
               message: 'reception_id requerido para compra identificada' };
    }
    const { data: rec, error: recErr } = await sb
      .from('cherry_receptions')
      .select('id, reception_code, kg_gross, amount_paid_cop, price_per_kg, discount_pct')
      .eq('id', reception_id).maybeSingle();
    if (recErr) return { ok: false, status: 500, code: 'LOOKUP_FAILED', message: recErr.message };
    if (!rec) {
      return { ok: false, status: 400, code: 'RECEPTION_NOT_FOUND', message: 'Recepción no encontrada' };
    }

    const paid = receptionAmountPaid(rec);
    if (paid == null) {
      return { ok: false, status: 400, code: 'RECEPTION_HAS_NO_PRICE',
               message: `La recepción ${rec.reception_code} no tiene precio: es café propio, usa cost_basis "own".` };
    }

    const { data: bps, error: bpErr } = await sb
      .from('lot_byproducts').select('kg').eq('source_reception_id', reception_id);
    if (bpErr) return { ok: false, status: 500, code: 'LOOKUP_FAILED', message: bpErr.message };

    // Costo por kg NETO: todo lo pagado sobre el café utilizable, para
    // que el subproducto no cargue nada.
    const net = receptionNetKg(rec, bps || []);
    if (!(net > 0)) {
      return { ok: false, status: 400, code: 'RECEPTION_NO_NET',
               message: `La recepción ${rec.reception_code} no tiene kg netos utilizables.` };
    }
    const perKg = Math.round((Number(paid) / net) * 10000) / 10000;

    // Sobregiro: pasa con alerta, como el pool en negativo. Pero acá se
    // nombra el monto, porque costo/kg es pagado/neto y consumir más kg
    // de los que entraron carga más de lo que se pagó.
    const { data: prior, error: priorErr } = await sb
      .from('lot_input_sources').select('kg').eq('reception_id', reception_id);
    if (priorErr && !/does not exist|could not find/i.test(priorErr.message || '')) {
      return { ok: false, status: 500, code: 'LOOKUP_FAILED', message: priorErr.message };
    }
    const drawnBefore = (prior || []).reduce((t, d) => t + (Number(d.kg) || 0), 0);
    const availableBefore = r2(net - drawnBefore);

    let warning = null;
    if (kgNum > availableBefore + 0.005) {
      const over = r2(kgNum - availableBefore);
      warning = `Sobregiro en ${rec.reception_code}: quedaban ${availableBefore} kg de ${r2(net)} kg `
              + `netos y se consumieron ${kgNum} kg (${over} kg de más). Eso carga `
              + `${cop(r2(over * perKg))} COP de costo que no se pagaron. `
              + 'Revisa los kg o si falta registrar otra recepción.';
    }

    return { ok: true, warning,
             fields: { reception_id, pool_key: null, purchase_cost_per_kg: perKg } };
  }

  // purchase_pool
  const key = pool_key ? String(pool_key).trim().toLowerCase() : '';
  if (!key) {
    return { ok: false, status: 400, code: 'POOL_KEY_REQUIRED',
             message: 'pool_key requerido para compra por pool' };
  }
  let state;
  try { state = await getPoolState(sb, key); }
  catch (e) { return { ok: false, status: 500, code: 'POOL_LOOKUP_FAILED', message: e.message }; }

  if (!(Number(state.total_received_kg) > 0)) {
    return { ok: false, status: 400, code: 'POOL_EMPTY',
             message: `El pool "${key}" no tiene ninguna recepción registrada. Registra la recepción primero.` };
  }

  const quote = quoteDraw(state, kgNum);
  let warning = null;
  if (quote.short) {
    warning = `El pool "${key}" queda en negativo: tiene ${state.kg_on_hand} kg registrados y se `
            + `consumieron ${kgNum} kg. Se cobró al último promedio conocido (${quote.cost_per_kg} COP/kg). `
            + 'Revisa si falta cargar una recepción.';
  }
  return { ok: true, warning,
           fields: { reception_id: null, pool_key: key, purchase_cost_per_kg: quote.cost_per_kg } };
}

module.exports = { resolveInputSource, BASES, STAGES };
