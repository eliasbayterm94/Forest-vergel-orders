'use strict';

// "Cereza por procesar": el disponible y el balance de masas.
//
// Puro, así que se prueba la aritmética sola. Lo que estas pruebas
// protegen sobre todo: que el balance CUADRE siempre, que un sobregiro
// arrastre el total en vez de quedar escondido, y que las tres cajas
// (pool / identificada / propia) no se mezclen — cada una se costea
// distinto.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeYard, agingFor, AGING_HOURS } = require('../netlify/functions/_lib/yard');

const SUPS = [
  { id: 'sup-mz', name: 'Manzanares' },
  { id: 'sup-own', name: 'El Vergel' },
];
// 10-12-2026 08:00 Bogotá
const NOW = Date.parse('2026-12-10T08:00:00-05:00');

const rec = (over = {}) => ({
  id: 'r1', reception_code: 'REC-0001', received_date: '2026-12-10',
  entry_stage: 'cereza', supplier_id: 'sup-mz', kg_gross: 1000, kg_net: 900,
  price_per_kg: 3900, amount_paid_cop: 3900000,
  byproduct_summary: { kg_byproduct: 100 }, pool_key: null, ...over,
});

test('yard: una recepción identificada sin consumos está toda disponible', () => {
  const y = computeYard({ receptions: [rec()], suppliers: SUPS, now: NOW });
  assert.equal(y.identified.length, 1);
  const row = y.identified[0];
  assert.equal(row.kg_net, 900);
  assert.equal(row.kg_drawn, 0);
  assert.equal(row.kg_available, 900);
  assert.equal(row.supplier_name, 'Manzanares');
  assert.equal(row.cost_basis, 'purchase_identified');
  // Costo por kg NETO: lo pagado sobre el café utilizable, así el
  // subproducto no carga nada.
  assert.equal(row.cost_per_kg, 4333.3333);
});

test('yard: el consumo parcial deja saldo', () => {
  const y = computeYard({
    receptions: [rec()],
    draws: [{ reception_id: 'r1', kg: 400 }],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified[0].kg_drawn, 400);
  assert.equal(y.identified[0].kg_available, 500);
  assert.equal(y.identified[0].overdrawn, false);
});

test('yard: el BALANCE cuadra', () => {
  const y = computeYard({
    receptions: [rec(), rec({ id: 'r2', reception_code: 'REC-0002', kg_gross: 500, kg_net: 480,
                              byproduct_summary: { kg_byproduct: 20 } })],
    draws: [{ reception_id: 'r1', kg: 400 }],
    suppliers: SUPS, now: NOW,
  });
  const b = y.balance;
  assert.equal(b.kg_gross_received, 1500);
  assert.equal(b.kg_byproduct, 120);
  assert.equal(b.kg_net_received, 1380);
  assert.equal(b.kg_sent_to_production, 400);
  assert.equal(b.kg_on_hand, 980);
  // La identidad que nunca se puede romper.
  assert.equal(b.kg_net_received, b.kg_gross_received - b.kg_byproduct);
  assert.equal(b.kg_on_hand, b.kg_net_received - b.kg_sent_to_production);
});

test('yard: un sobregiro arrastra el total, no se esconde', () => {
  // 900 kg netos y se consumieron 1.000: el disponible queda NEGATIVO
  // a propósito. Recortarlo a cero es justo lo que hacía que nadie lo
  // viera, y el sobregiro inventa costo.
  const y = computeYard({
    receptions: [rec()],
    draws: [{ reception_id: 'r1', kg: 1000 }],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified[0].kg_available, -100);
  assert.equal(y.identified[0].overdrawn, true);
  assert.equal(y.balance.kg_on_hand, -100);
  const al = y.alerts.find((a) => a.kind === 'overdrawn');
  assert.ok(al, 'tiene que haber alerta de sobregiro');
  assert.match(al.message, /100 kg de más/);
});

test('yard: el café propio va a su propia caja, sin costo por kg', () => {
  const y = computeYard({
    receptions: [rec({ id: 'r9', reception_code: 'REC-0009', supplier_id: 'sup-own',
                       price_per_kg: null, amount_paid_cop: null })],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified.length, 0);
  assert.equal(y.own.length, 1);
  assert.equal(y.own[0].cost_basis, 'own');
  assert.equal(y.own[0].cost_per_kg, null, 'T2 se resuelve en la salida en seco');
  assert.equal(y.own[0].kg_available, 900);
});

test('yard: una recepción de pool NO aparece como fila individual', () => {
  // El pool existe justamente porque no hay certeza por proveedor: su
  // saldo lo lleva el pool, no la recepción.
  const y = computeYard({
    receptions: [rec({ pool_key: 'regional' })],
    pools: [{ pool_key: 'regional', kg_on_hand: 900, total_received_kg: 900,
              total_drawn_kg: 0, avg_cost_per_kg: 4333.3333 }],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified.length, 0);
  assert.equal(y.own.length, 0);
  assert.equal(y.pools.length, 1);
  assert.equal(y.pools[0].kg_available, 900);
  assert.equal(y.balance.kg_pooled_net, 900);
});

test('yard: propia marcada con pool se reporta, no se costea', () => {
  // Dato mal capturado. No entra a ninguna caja de disponible porque
  // no se sabe cómo costearla, y sale nombrada para corregirla.
  const y = computeYard({
    receptions: [rec({ id: 'rx', reception_code: 'REC-0099', supplier_id: 'sup-own',
                       price_per_kg: null, amount_paid_cop: null, pool_key: 'regional' })],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified.length, 0);
  assert.equal(y.own.length, 0);
  assert.equal(y.misfiled.length, 1);
  assert.equal(y.misfiled[0].reason, 'own_in_pool');
  assert.equal(y.balance.kg_misfiled, 900);
  assert.ok(y.alerts.some((a) => a.kind === 'misfiled_reception'));
});

test('yard: los consumos de pool entran al balance pero no a una recepción', () => {
  const y = computeYard({
    receptions: [rec({ pool_key: 'regional' })],
    draws: [{ pool_key: 'regional', kg: 300 }],
    pools: [{ pool_key: 'regional', kg_on_hand: 600, total_received_kg: 900, total_drawn_kg: 300 }],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.balance.kg_sent_from_pools, 300);
  assert.equal(y.balance.kg_sent_identified, 0);
  assert.equal(y.balance.kg_sent_to_production, 300);
  assert.equal(y.balance.kg_on_hand, 600);
});

test('yard: la cereza envejecida avisa; el seco no', () => {
  // La cereza no aguanta. El pergamino seco sí.
  const vieja = computeYard({
    receptions: [rec({ received_date: '2026-12-08' })],   // ~57 h
    suppliers: SUPS, now: NOW,
  });
  assert.equal(vieja.identified[0].aging, true);
  assert.equal(vieja.identified[0].aging_limit, AGING_HOURS.cereza);
  assert.ok(vieja.identified[0].hours_waiting > 24);
  assert.ok(vieja.alerts.some((a) => a.kind === 'aging'));

  const seco = computeYard({
    receptions: [rec({ received_date: '2026-06-01', entry_stage: 'seco' })],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(seco.identified[0].aging, false);
  assert.equal(seco.identified[0].aging_limit, null);
  assert.equal(seco.alerts.filter((a) => a.kind === 'aging').length, 0);
});

test('yard: no avisa de envejecida si ya se mandó toda', () => {
  const y = computeYard({
    receptions: [rec({ received_date: '2026-12-08' })],
    draws: [{ reception_id: 'r1', kg: 900 }],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified[0].kg_available, 0);
  assert.equal(y.alerts.filter((a) => a.kind === 'aging').length, 0,
    'sin saldo no hay nada que apurar');
});

test('yard: una recepción sin neto utilizable no aparece', () => {
  const y = computeYard({
    receptions: [rec({ kg_net: 0, byproduct_summary: { kg_byproduct: 1000 } })],
    suppliers: SUPS, now: NOW,
  });
  assert.equal(y.identified.length, 0);
  // Pero sus kg SÍ cuentan en el balance: entraron y se separaron.
  assert.equal(y.balance.kg_gross_received, 1000);
  assert.equal(y.balance.kg_byproduct, 1000);
  assert.equal(y.balance.kg_net_received, 0);
});

test('yard: las horas se cuentan desde el inicio del día en Bogotá', () => {
  // received_date no trae hora. Tomar el inicio del día es la lectura
  // conservadora: nunca reporta MENOS horas de las reales.
  const a = agingFor({ received_date: '2026-12-10', entry_stage: 'cereza' },
    Date.parse('2026-12-10T08:00:00-05:00'));
  assert.equal(a.hours_waiting, 8);
  assert.equal(a.aging, false);

  const b = agingFor({ received_date: '2026-12-09', entry_stage: 'cereza' },
    Date.parse('2026-12-10T08:00:00-05:00'));
  assert.equal(b.hours_waiting, 32);
  assert.equal(b.aging, true);
});

test('yard: una fecha inválida no revienta ni inventa horas', () => {
  const a = agingFor({ received_date: null, entry_stage: 'cereza' }, NOW);
  assert.equal(a.hours_waiting, null);
  assert.equal(a.aging, false);
});

test('yard: vacío devuelve un balance en ceros, no undefined', () => {
  const y = computeYard({});
  assert.deepEqual(y.identified, []);
  assert.equal(y.balance.kg_on_hand, 0);
  assert.equal(y.balance.kg_net_received, 0);
  assert.deepEqual(y.alerts, []);
});
