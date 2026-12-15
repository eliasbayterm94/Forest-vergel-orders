'use strict';

// El lado ABSORBIDO de un cierre mensual, en un solo lugar.
//
// Lo usan el cierre de un mes y la carga de varios meses de una. Se
// recalcula siempre desde los snapshots y nunca se toma de la pantalla:
// una cifra que llega del navegador puede estar vieja, y el cierre es
// justo donde eso no se puede permitir.
//
// Suma los montos COP que los snapshots tienen GRABADOS, no los
// recalcula desde la tarifa: así una tarifa nueva no mueve un mes que
// ya pasó.

const r2 = (n) => Math.round(n * 100) / 100;

function monthBounds(year, month) {
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const to = month === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return { from, to };
}

/**
 * @returns {{ok:true, totals:object} | {ok:false, message:string}}
 */
async function computeMonthAbsorbed(sb, year, month) {
  const { from, to } = monthBounds(year, month);

  const { data: snaps, error } = await sb
    .from('lot_cost_snapshots')
    .select('t1_cost_cop, t2_cost_cop, kg_input_net_total, kg_dried_output')
    .is('voided_at', null)
    .gte('snapshot_date', from)
    .lt('snapshot_date', to);
  if (error) return { ok: false, message: error.message };

  const rows = snaps || [];
  const sum = (f) => rows.reduce((s, r) => s + Number(r[f] || 0), 0);

  return {
    ok: true,
    totals: {
      absorbed_t1_cop: r2(sum('t1_cost_cop')),
      absorbed_t2_cop: r2(sum('t2_cost_cop')),
      snapshot_count: rows.length,
      kg_net_processed: r2(sum('kg_input_net_total')),
      kg_dried_produced: r2(sum('kg_dried_output')),
    },
  };
}

module.exports = { computeMonthAbsorbed, monthBounds };
