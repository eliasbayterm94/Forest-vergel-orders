'use strict';

// Valor del inventario por etapa.
//
// Lo que estas pruebas protegen:
//  · que lo congelado y lo estimado NO se mezclen — el costo de un
//    bache se congela al salir en seco, no antes
//  · que nada se cuente dos veces entre etapas
//  · que la cereza PROPIA no aparezca valorada en cero: no lleva precio
//    de compra, y un cero se lee como "gratis"
//  · que lo despachado NO sume al inventario: ya salió de la casa

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeInventoryValue } = require('../netlify/functions/_lib/inventoryValue');

test('inventario: las cuatro cajas suman lo suyo', () => {
  const v = computeInventoryValue({
    yardIdentified: [{ reception_code: 'REC-0001', kg_available: 500, cost_per_kg: 4000 }],
    yardPools: [{ pool_key: 'regional', kg_available: 1000, cost_per_kg: 3400 }],
    inProcess: [{ code: '26-100', status: 'Drying', kg: 1000, frozen_cop: 3800000, estimated_cop: 630000 }],
    closed: [
      { code: '26-200', kg: 200, total_cop: 4430000, shipped: false },
      // Despachado ENTERO: nada en bodega, 180 kg de costo de ventas.
      { code: '26-300', kg: 0, kg_despachado: 180, total_cop: 0,
        costo_despachado_cop: 3900000, shipped: true, shipment_code: 'DSP-0012' },
    ],
  });

  assert.equal(v.sin_procesar.total_cop, 500 * 4000 + 1000 * 3400);  // 5.400.000
  assert.equal(v.en_proceso.frozen_cop, 3800000);
  assert.equal(v.en_proceso.estimated_cop, 630000);
  assert.equal(v.en_proceso.total_cop, 4430000);
  assert.equal(v.terminado.total_cop, 4430000);
  assert.equal(v.despachado.total_cop, 3900000);

  // El inventario es lo que sigue en la casa: lo despachado NO suma.
  assert.equal(v.totals.inventory_cop, 5400000 + 4430000 + 4430000);
  assert.equal(v.totals.cost_of_sales_cop, 3900000);
});

test('inventario: lo congelado y lo estimado se reportan aparte', () => {
  const v = computeInventoryValue({
    inProcess: [{ code: '26-100', kg: 1000, frozen_cop: 3800000, estimated_cop: 630000 }],
  });
  assert.equal(v.totals.inventory_frozen_cop, 3800000);
  assert.equal(v.totals.inventory_estimated_cop, 630000);
  // Y se avisa qué parte es estimación, no un hecho.
  const al = v.alerts.find((a) => a.kind === 'estimated_share');
  assert.ok(al);
  assert.match(al.message, /14\.22% del valor en proceso es ESTIMADO/);
});

test('inventario: un bache PROPIO en proceso es casi todo estimación', () => {
  // El propio no lleva precio de compra: antes de salir en seco se
  // conoce el 0% de su costo.
  const v = computeInventoryValue({
    inProcess: [{ code: '26-150', kg: 1000, frozen_cop: 0, estimated_cop: 6630000 }],
  });
  assert.equal(v.en_proceso.frozen_cop, 0);
  assert.equal(v.en_proceso.total_cop, 6630000);
  const al = v.alerts.find((a) => a.kind === 'estimated_share');
  assert.match(al.message, /100% del valor en proceso es ESTIMADO/);
});

test('inventario: la cereza propia en patio NO se valora en cero', () => {
  // Se reporta en kg para que no desaparezca, pero no suma pesos: no
  // hay pesos que sumar hasta que T2 se aplique.
  const v = computeInventoryValue({
    yardOwn: [{ reception_code: 'REC-0009', kg_available: 300, cost_per_kg: null }],
  });
  assert.equal(v.own_in_yard.kg, 300);
  assert.equal(v.sin_procesar.total_cop, 0);
  assert.equal(v.sin_procesar.count, 0, 'no entra como una fila valorada en cero');
  const al = v.alerts.find((a) => a.kind === 'own_in_yard');
  assert.ok(al);
  assert.match(al.message, /no suman pesos/);
});

test('un bache en proceso sin materia cuenta sus KG, pero no su valor', () => {
  // Los kg son un hecho fisico: el cafe esta en la planta. Lo que no
  // se puede saber sin materia registrada es cuanto costo. Dejarlos
  // fuera hacia que la pantalla mostrara una fraccion de lo que hay.
  const v = computeInventoryValue({
    inProcess: [
      { code: '26-100', kg: 1000, frozen_cop: 3800000, estimated_cop: 630000 },
      { code: '26-999', kg: 500, uncostable: true },
    ],
  });
  assert.equal(v.en_proceso.count, 2, 'los dos cuentan');
  assert.equal(v.en_proceso.kg, 1500, 'y sus kg se suman');
  assert.equal(v.en_proceso.total_cop, 4430000, 'pero el sin valorar no suma plata');
  assert.equal(v.en_proceso.kg_sin_valorar, 500, 'y se dice cuántos kg son');
  assert.equal(v.uncostable_in_process.length, 1, 'se sigue nombrando');
  const al = v.alerts.find((a) => a.kind === 'uncostable_in_process');
  assert.match(al.message, /26-999/);
  assert.match(al.message, /kg SI cuentan/, 'la alerta lo aclara');
});

test('inventario: un terminado SIN costo cerrado se nombra y no suma', () => {
  const v = computeInventoryValue({
    closed: [{ code: '26-200', kg: 200, total_cop: 4430000, shipped: false }],
    unclosed: [{ code: '26-250', kg: 190 }],
  });
  assert.equal(v.terminado.total_cop, 4430000, 'solo suma el que tiene costo cerrado');
  const al = v.alerts.find((a) => a.kind === 'finished_uncosted');
  assert.match(al.message, /26-250/);
  assert.match(al.message, /no suman/);
});

test('inventario: lo cerrado no tiene estimación, es todo congelado', () => {
  const v = computeInventoryValue({
    closed: [{ code: '26-200', kg: 200, total_cop: 4430000, shipped: false }],
  });
  assert.equal(v.terminado.frozen_cop, 4430000);
  assert.equal(v.terminado.estimated_cop, 0);
});

test('inventario: un saldo en cero o negativo no entra al patio', () => {
  const v = computeInventoryValue({
    yardIdentified: [
      { reception_code: 'REC-A', kg_available: 0, cost_per_kg: 4000 },
      { reception_code: 'REC-B', kg_available: -100, cost_per_kg: 4000 },
      { reception_code: 'REC-C', kg_available: 50, cost_per_kg: 4000 },
    ],
  });
  assert.equal(v.sin_procesar.count, 1);
  assert.equal(v.sin_procesar.total_cop, 200000);
});

test('inventario: vacío da ceros, no undefined', () => {
  const v = computeInventoryValue({});
  assert.equal(v.totals.inventory_cop, 0);
  assert.equal(v.totals.cost_of_sales_cop, 0);
  assert.equal(v.totals.inventory_kg, 0);
  assert.deepEqual(v.alerts, []);
  for (const k of ['sin_procesar', 'en_proceso', 'terminado', 'despachado']) {
    assert.equal(v[k].total_cop, 0, k);
    assert.deepEqual(v[k].items, [], k);
  }
});

test('un bache con materia CORTA cuenta sus kg, y dice cuánto cubre el costo', () => {
  // El formulario tuvo un bug que copiaba solo el primer digito de
  // los kg consumidos: un bache de 1.800 kg quedaba con 1 kg de
  // materia. El inventario mostraba ese 1 kg como si fuera todo el
  // cafe que hay en planta.
  const v = computeInventoryValue({
    inProcess: [
      { code: '26-700', kg: 1800, kg_valorado: 1, frozen_cop: 3800, estimated_cop: 630 },
    ],
  });
  assert.equal(v.en_proceso.kg, 1800, 'los kg son los del bache');
  assert.equal(v.en_proceso.kg_sin_valorar, 1799, 'y se dice cuánto no cubre el costo');
  assert.equal(v.en_proceso.total_cop, 4430, 'el costo es el de la materia que hay');
});

test('con la materia completa, no hay nada sin valorar', () => {
  const v = computeInventoryValue({
    inProcess: [
      { code: '26-700', kg: 1000, kg_valorado: 1000, frozen_cop: 3800, estimated_cop: 630 },
    ],
  });
  assert.equal(v.en_proceso.kg_sin_valorar, 0);
});

test('sin kg_valorado se asume completo: no inventa un hueco', () => {
  // Las llamadas viejas no mandan el campo; asumir cero haria que
  // todo apareciera sin valorar de golpe.
  const v = computeInventoryValue({
    inProcess: [{ code: '26-700', kg: 500, frozen_cop: 1000, estimated_cop: 0 }],
  });
  assert.equal(v.en_proceso.kg_sin_valorar, 0);
});

// ── Los baches en cero ──────────────────────────────────────────

test('un bache sin nada en bodega NO se lista en terminado', () => {
  // Su café se fue entero a una mezcla. Listarlo en cero es ruido:
  // decenas de filas vacías entre las que sí tienen café.
  const r = computeInventoryValue({
    closed: [
      { code: '26-100', kg: 0, kg_mezclado: 230, total_cop: 0, shipped: false },
      { code: '26-200', kg: 150, kg_mezclado: 0, total_cop: 500000, shipped: false },
    ],
  });
  assert.equal(r.terminado.items.length, 1, 'solo el que tiene café');
  assert.equal(r.terminado.items[0].code, '26-200');
  assert.equal(r.terminado.kg, 150);
});

test('pero se CUENTAN: el café no desapareció, pasó a una mezcla', () => {
  // Esconderlos sin decir a dónde fueron rompe el balance de masas.
  const r = computeInventoryValue({
    closed: [
      { code: '26-100', kg: 0, kg_mezclado: 230, total_cop: 0, shipped: false },
      { code: '26-101', kg: 0, kg_mezclado: 170, total_cop: 0, shipped: false },
    ],
  });
  assert.equal(r.vaciados_en_mezclas.baches, 2);
  assert.equal(r.vaciados_en_mezclas.kg_a_mezclas, 400);
});

test('un bache DESPACHADO en cero sí se lista: es el registro de lo que salió', () => {
  const r = computeInventoryValue({
    closed: [{ code: '26-300', kg: 0, kg_despachado: 150, total_cop: 0,
      costo_despachado_cop: 0, shipped: true, shipment_code: 'DSP-1' }],
  });
  assert.equal(r.despachado.items.length, 1);
  assert.equal(r.vaciados_en_mezclas.baches, 0, 'no cuenta como vaciado a mezcla');
});

test('los terminados sin costo también se limpian', () => {
  const r = computeInventoryValue({
    unclosed: [
      { code: '26-400', kg: 0, kg_mezclado: 90, shipped: false },
      { code: '26-401', kg: 60, kg_mezclado: 0, shipped: false },
    ],
  });
  assert.equal(r.terminado.items.length, 1);
  assert.equal(r.vaciados_en_mezclas.baches, 1);
  assert.equal(r.terminado.kg_sin_valorar, 60, 'solo cuenta el que tiene café');
});

// ── El bache despachado A MEDIAS ────────────────────────────────

test('un bache despachado a medias cuenta en LAS DOS cajas', () => {
  // Era un sí/no: un bache que despachó 40 de 100 kg se marcaba como
  // "despachado" y sus 60 kg restantes se iban enteros al balde de
  // despachado. Desaparecían del inventario Y se reportaban como
  // vendidos. En la operación real eran trece toneladas.
  const v = computeInventoryValue({
    closed: [{
      code: '26-400', kg: 60, kg_despachado: 40,
      total_cop: 600000, costo_despachado_cop: 400000,
      shipped: true, shipment_code: 'DSP-9',
    }],
  });
  assert.equal(v.terminado.kg, 60, 'los 60 que siguen en bodega');
  assert.equal(v.terminado.total_cop, 600000);
  assert.equal(v.despachado.kg, 40, 'y los 40 que salieron');
  assert.equal(v.despachado.total_cop, 400000);
  // Sin doble conteo: el inventario es solo lo que sigue en la casa.
  assert.equal(v.totals.inventory_kg, 60);
  assert.equal(v.totals.cost_of_sales_cop, 400000);
});

test('el bache despachado a medias aparece una vez en cada lista', () => {
  const v = computeInventoryValue({
    closed: [{ code: '26-400', kg: 60, kg_despachado: 40,
      total_cop: 600000, costo_despachado_cop: 400000, shipped: true }],
  });
  assert.equal(v.terminado.items.length, 1);
  assert.equal(v.despachado.items.length, 1);
  assert.equal(v.terminado.items[0].kg, 60);
  assert.equal(v.despachado.items[0].kg, 40);
});

test('un terminado SIN costo cerrado y despachado a medias también se parte', () => {
  const v = computeInventoryValue({
    unclosed: [{ code: '26-500', kg: 25, kg_despachado: 75, shipped: true }],
  });
  assert.equal(v.terminado.kg, 25);
  assert.equal(v.terminado.kg_sin_valorar, 25);
  assert.equal(v.despachado.kg, 75);
});
