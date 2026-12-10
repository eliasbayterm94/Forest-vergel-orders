'use strict';

// "Cereza por procesar": lo recibido que todavía no se ha mandado a
// procesar, y el balance de masas que lo cuadra.
//
// Puro y sin acceso a base de datos, para poder probar la aritmética
// sola. Nada acá necesita tabla nueva: el disponible es
//
//   kg de café − flotes separados − lo ya consumido
//
// El material se clasifica en tres cajas que NO se mezclan, porque cada
// una se costea distinto:
//
//   pool        promedio ponderado de lo pagado (regional, varietales)
//   identificada precio de ESA recepción
//   propia      sin precio; T2 en la salida en seco
//
// Una recepción propia nunca es de pool: un pool promedia lo pagado y
// el propio no tiene precio. Si aparece con pool_key es un dato mal
// capturado, y se reporta en vez de taparse.

const round2 = (n) => Math.round(n * 100) / 100;

// La cereza no aguanta. El pergamino seco sí, y el despulpado está en
// medio pero ya pasó lo urgente. Solo se vigila la cereza.
const AGING_HOURS = Object.freeze({ cereza: 24, despulpado: null, seco: null });

/** true cuando el valor crudo es un número usable (Number(null) es 0). */
function hasNum(v) {
  return v != null && v !== '' && Number.isFinite(Number(v));
}

/**
 * Horas que lleva una recepción sin procesarse, y si pasó el umbral de
 * su etapa. received_date es una fecha sin hora: se toma el inicio del
 * día en Bogotá (UTC−5), que es la lectura conservadora — nunca
 * reporta MENOS horas de las reales.
 */
function agingFor(reception, now) {
  const stage = reception.entry_stage;
  const limit = AGING_HOURS[stage] || null;
  const ymd = String(reception.received_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return { hours_waiting: null, aging: false, aging_limit: limit };

  const arrived = Date.parse(`${ymd}T00:00:00-05:00`);
  const hours = Math.max(0, Math.round(((now - arrived) / 3600000) * 10) / 10);
  return { hours_waiting: hours, aging: limit != null && hours > limit, aging_limit: limit };
}

/**
 * Lo que queda por procesar, clasificado, con el balance de masas.
 *
 * @param {object[]} receptions  filas de cherry-receptions-list, ya con
 *                               kg_net y byproduct_summary derivados
 * @param {object[]} draws       filas de lot_input_sources
 *                               ({ reception_id, pool_key, kg })
 * @param {object[]} pools       estados de getPoolState
 * @param {object[]} suppliers   para el nombre
 * @param {number}   now         epoch ms (inyectado para poder probarlo)
 */
function computeYard({ receptions = [], draws = [], pools = [], suppliers = [], now = Date.now() } = {}) {
  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));

  // Consumos agrupados por recepción. Los consumos de pool se cuentan
  // aparte, en el estado del pool, no acá.
  const drawnByReception = new Map();
  let drawnFromPools = 0;
  for (const d of draws) {
    const kg = Number(d.kg) || 0;
    if (kg <= 0) continue;
    if (d.reception_id) {
      drawnByReception.set(d.reception_id, (drawnByReception.get(d.reception_id) || 0) + kg);
    } else if (d.pool_key) {
      drawnFromPools += kg;
    }
  }

  const identified = [];
  const own = [];
  const misfiled = [];
  let grossTotal = 0;
  let byproductTotal = 0;
  let pooledNet = 0;

  for (const r of receptions) {
    const net = Number(r.kg_net);
    const gross = Number(r.kg_gross) || 0;
    const bpKg = Number((r.byproduct_summary && r.byproduct_summary.kg_byproduct) || 0);
    grossTotal += gross;
    byproductTotal += bpKg;
    if (!Number.isFinite(net) || net <= 0) continue;

    const priced = hasNum(r.price_per_kg) || hasNum(r.amount_paid_cop);

    // Mal capturada: propia pero marcada con pool. No entra a ninguna
    // caja de disponible, porque no se sabe cómo costearla.
    if (r.pool_key && !priced) {
      misfiled.push({
        reception_id: r.id, reception_code: r.reception_code,
        received_date: r.received_date, pool_key: r.pool_key, kg_net: round2(net),
        reason: 'own_in_pool',
      });
      continue;
    }

    // De pool: su saldo lo lleva el pool, no la recepción.
    if (r.pool_key) { pooledNet += net; continue; }

    const drawn = round2(drawnByReception.get(r.id) || 0);
    const available = round2(net - drawn);
    const row = {
      reception_id: r.id,
      reception_code: r.reception_code,
      received_date: r.received_date,
      entry_stage: r.entry_stage,
      supplier_id: r.supplier_id,
      supplier_name: supplierName.get(r.supplier_id) || null,
      kg_net: round2(net),
      kg_drawn: drawn,
      kg_available: available,
      // Negativo = se consumió más de lo que entró. No se recorta a 0:
      // taparlo es justamente lo que hacía que nadie lo viera.
      overdrawn: available < -0.005,
      ...agingFor(r, now),
    };

    if (priced) {
      // Costo por kg NETO: todo lo pagado sobre el café utilizable, así
      // el subproducto no carga nada.
      const paid = hasNum(r.amount_paid_cop) ? Number(r.amount_paid_cop) : null;
      row.cost_per_kg = paid != null && net > 0 ? Math.round((paid / net) * 10000) / 10000 : null;
      row.cost_basis = 'purchase_identified';
      identified.push(row);
    } else {
      row.cost_per_kg = null;      // T2 se resuelve en la salida en seco
      row.cost_basis = 'own';
      own.push(row);
    }
  }

  const poolRows = pools.map((p) => ({
    pool_key: p.pool_key,
    kg_available: round2(Number(p.kg_on_hand) || 0),
    total_received_kg: round2(Number(p.total_received_kg) || 0),
    total_drawn_kg: round2(Number(p.total_drawn_kg) || 0),
    cost_per_kg: p.avg_cost_per_kg != null ? Number(p.avg_cost_per_kg) : null,
    cost_basis: 'purchase_pool',
    is_short: !!p.is_short,
    went_negative: !!p.went_negative,
    excluded_kg: round2(Number(p.excluded_kg) || 0),
    excluded_receptions: p.excluded_receptions || [],
  }));

  const sentIdentified = round2([...drawnByReception.values()].reduce((t, v) => t + v, 0));
  const netReceived = round2(grossTotal - byproductTotal);

  const balance = {
    kg_gross_received: round2(grossTotal),
    kg_byproduct: round2(byproductTotal),
    kg_net_received: netReceived,
    kg_sent_to_production: round2(sentIdentified + drawnFromPools),
    kg_sent_identified: sentIdentified,
    kg_sent_from_pools: round2(drawnFromPools),
    // El saldo se calcula de la resta, no sumando los disponibles: así
    // un sobregiro arrastra el total y no queda escondido.
    kg_on_hand: round2(netReceived - (sentIdentified + drawnFromPools)),
    kg_pooled_net: round2(pooledNet),
    kg_misfiled: round2(misfiled.reduce((t, m) => t + m.kg_net, 0)),
  };

  const alerts = [];
  for (const r of [...identified, ...own]) {
    if (r.overdrawn) {
      alerts.push({
        kind: 'overdrawn', reception_code: r.reception_code,
        message: `${r.reception_code}: se consumieron ${round2(r.kg_drawn)} kg de ${r.kg_net} kg netos `
               + `(${round2(-r.kg_available)} kg de más).`,
      });
    }
    if (r.aging && r.kg_available > 0) {
      alerts.push({
        kind: 'aging', reception_code: r.reception_code,
        message: `${r.reception_code} lleva ${r.hours_waiting} h en ${r.entry_stage} sin procesar `
               + `(umbral ${r.aging_limit} h) y tiene ${r.kg_available} kg sin mandar.`,
      });
    }
  }
  for (const p of poolRows) {
    if (p.excluded_kg > 0) {
      alerts.push({
        kind: 'misfiled_pool', pool_key: p.pool_key,
        message: `El pool "${p.pool_key}" tiene ${p.excluded_kg} kg sin precio que quedaron fuera del `
               + 'promedio. El café propio no va a un pool.',
      });
    }
    if (p.went_negative) {
      alerts.push({
        kind: 'pool_negative', pool_key: p.pool_key,
        message: `El pool "${p.pool_key}" estuvo en negativo: probablemente falta cargar una recepción.`,
      });
    }
  }
  for (const m of misfiled) {
    alerts.push({
      kind: 'misfiled_reception', reception_code: m.reception_code,
      message: `${m.reception_code} es café propio pero está marcada con el pool "${m.pool_key}". `
             + 'No se puede costear así: córrigele el pool a "Identificado".',
    });
  }

  return { identified, own, pools: poolRows, misfiled, balance, alerts };
}

module.exports = { computeYard, agingFor, hasNum, AGING_HOURS };
