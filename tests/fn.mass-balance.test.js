'use strict';

// El balance de masas: tres balances, no uno.
//
// La cereza pierde ~75 % de su peso al secarse, así que un solo
// "entró = salió" nunca cuadra. Lo que estas pruebas cuidan es que
// cada balance compare cosas del mismo peso, y que ninguno afirme
// que algo cuadra cuando nadie lo ha contado.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const bal = loadHandler('mass-balance');

const LOT = (id, code, entrada, seco, proc = 'Natural', etapa = 'cereza') => ({
  id, bache_code: code, lot_code: code, status: 'Ready', lot_kind: 'main',
  is_blend: false, process_type: proc, processing_stage: etapa,
  kg_input_initial: entrada, kg_dried_output: seco,
  ready_date: '2026-11-01', updated_at: '2026-11-01T00:00:00Z',
});

function db(extra = {}) {
  return createFakeSupabase({
    production_lots: [], cherry_receptions: [], lot_input_sources: [],
    cost_pools: [], suppliers: [], lot_blend_components: [],
    shipment_lots: [], lot_partials: [],
    inventory_counts: [], inventory_count_lines: [],
    ...extra,
  });
}
const get = async (seed, role = 'admin') => {
  setFake(seed);
  return parseRes(await bal({
    httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: {},
  }));
};

test('solo admin ve el balance', async () => {
  for (const r of ['finca', 'forest']) assert.equal((await get(db(), r)).status, 403);
  assert.equal((await get(db())).status, 200);
});

// ── 1 · Cereza ──────────────────────────────────────────────────

test('sin conteo de patio NO dice que cuadra', async () => {
  // Afirmar que cuadra sin haber contado es decir algo que nadie
  // verificó. El conteo de hoy es solo de bodega.
  const r = await get(db());
  assert.equal(r.body.cereza.estado, 'sin_conteo');
  assert.equal(r.body.cereza.contado, null);
  assert.equal(r.body.cereza.diferencia, null);
});

// ── 2 · Secado ──────────────────────────────────────────────────

test('marca el bache que se aparta de su cohorte', async () => {
  // Cinco baches Natural·cereza: cuatro en ~4,0 y uno en 5,6.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 404, 101),
    LOT('c', '26-003', 396, 99),  LOT('d', '26-004', 400, 100),
    LOT('e', '26-005', 560, 100),
  ]});
  const r = await get(seed);
  const codes = r.body.secado.fuera_de_rango.map((f) => f.code);
  assert.deepEqual(codes, ['26-005'], 'solo el que se aparta');
  const f = r.body.secado.fuera_de_rango[0];
  assert.ok(f.desviacion_pct > 15, `desviación ${f.desviacion_pct}%`);
  assert.ok(f.kg_diferencia < 0, 'le salió MENOS seco del esperado');
  assert.equal(f.kg_seco_esperado, 140, '560 / 4,0');
});

test('una cohorte de pocos baches no juzga a nadie', async () => {
  // Con dos baches, la mediana es uno de ellos y la desviación del
  // otro es pura aritmética, no una señal.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 700, 100),
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.fuera_de_rango.length, 0);
  assert.equal(r.body.secado.cohortes.length, 0, 'ni se reporta la cohorte');
});

test('las cohortes son por proceso Y etapa: un seco no se compara con una cereza', async () => {
  // Un bache que entra en seco da ~1x y uno en cereza ~4x. Meterlos
  // en la misma bolsa marcaría a todos los de una etapa.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 404, 101),
    LOT('c', '26-003', 396, 99),  LOT('d', '26-004', 400, 100),
    LOT('e', '26-010', 100, 100, 'Natural', 'seco'),
    LOT('f', '26-011', 101, 100, 'Natural', 'seco'),
    LOT('g', '26-012', 99, 100, 'Natural', 'seco'),
    LOT('h', '26-013', 100, 100, 'Natural', 'seco'),
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.fuera_de_rango.length, 0, 'ninguno se marca');
  assert.equal(r.body.secado.cohortes.length, 2, 'dos cohortes distintas');
});

test('el balance 2 DICE de dónde sale su referencia', async () => {
  // El rendimiento esperado sale de los mismos datos. Sin decirlo,
  // el neto en cero se lee como "todo bien" cuando puede ser que la
  // mediana absorbió una pérdida pareja.
  const r = await get(db());
  assert.match(r.body.secado.nota_metodo, /mediana de los baches del mismo/);
});

test('una mezcla no entra al balance de secado', async () => {
  // Su peso de entrada es una copia del seco: no tiene rendimiento.
  const seed = db({ production_lots: [
    { ...LOT('m', 'MZ-001', 500, 500), is_blend: true, blend_code: 'MZ-001' },
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.baches, 0);
});

// ── 3 · Bodega ──────────────────────────────────────────────────

test('bodega: producido menos lo que salió', async () => {
  const seed = db({
    production_lots: [LOT('a', '26-001', 400, 100), LOT('b', '26-002', 400, 100)],
    lot_blend_components: [{ id: 'bc', source_lot_id: 'a', kg_dried_used: 30 }],
    shipments: [{ id: 's1', status: 'confirmed' }],
    shipment_lots: [{ id: 'sl', production_lot_id: 'b', kg_dried_shipped: 40,
      kg_dried_merma: 0, lot_partial_id: null, shipments: { status: 'confirmed' } }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.producido, 200);
  assert.equal(r.body.bodega.mezclado, 30);
  assert.equal(r.body.bodega.despachado, 40);
  assert.equal(r.body.bodega.debe_quedar, 130);
});

test('sin conteo aprobado, bodega tampoco dice que cuadra', async () => {
  const seed = db({ production_lots: [LOT('a', '26-001', 400, 100)] });
  const r = await get(seed);
  assert.equal(r.body.bodega.estado, 'sin_conteo');
  assert.equal(r.body.bodega.diferencia, null);
});

test('un conteo CERRADO pero sin aprobar no cuenta', async () => {
  // Todavía nadie revisó esas diferencias.
  const seed = db({
    production_lots: [LOT('a', '26-001', 400, 100)],
    inventory_counts: [{ id: 'c1', scope: 'warehouse', status: 'closed', count_date: '2026-12-28' }],
    inventory_count_lines: [{ id: 'l1', count_id: 'c1', production_lot_id: 'a', kg_counted: 90 }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.estado, 'sin_conteo');
});

test('con el conteo aprobado, compara y da la diferencia', async () => {
  const seed = db({
    production_lots: [LOT('a', '26-001', 400, 100)],
    inventory_counts: [{ id: 'c1', scope: 'warehouse', status: 'approved',
      count_date: '2026-12-28', approved_by: 'elias', approved_at: '2026-12-28T20:00:00Z' }],
    inventory_count_lines: [{ id: 'l1', count_id: 'c1', production_lot_id: 'a', kg_counted: 90 }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.contado, 90);
  assert.equal(r.body.bodega.diferencia, -10);
  assert.equal(r.body.bodega.estado, 'completo');
  assert.equal(r.body.bodega.conteo.aprobado_por, 'elias');
});

test('un conteo PARCIAL se marca como parcial: lo no pesado no es faltante', async () => {
  // Con dos baches y uno sin pesar, la diferencia de -100 no es
  // pérdida: es que nadie pesó ese bache.
  const seed = db({
    production_lots: [LOT('a', '26-001', 400, 100), LOT('b', '26-002', 400, 100)],
    inventory_counts: [{ id: 'c1', scope: 'warehouse', status: 'approved', count_date: '2026-12-28' }],
    inventory_count_lines: [
      { id: 'l1', count_id: 'c1', production_lot_id: 'a', kg_counted: 100 },
      { id: 'l2', count_id: 'c1', production_lot_id: 'b', kg_counted: null },
    ],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.estado, 'parcial');
  assert.equal(r.body.bodega.conteo.sin_contar, 1);
  assert.equal(r.body.bodega.contado, 100, 'la línea vacía no suma cero');
});

// ── Café sin respaldo de despacho ───────────────────────────────
//
// El caso real: el balance decía 37.014 kg en bodega y el conteo
// encontró 23.497. No faltaban trece toneladas de café — faltaba el
// registro del despacho de cuatro baches de un mismo día de mayo.

test('un despacho registrado SIN kg no infla la bodega', async () => {
  // El ledger no tiene qué restar, así que esos kg se quedan para
  // siempre. Contarlos como inventario hace ver un faltante que no
  // existe cuando alguien cuenta de verdad.
  const seed = db({
    production_lots: [LOT('a', '26-127', 400, 3400)],
    shipments: [{ id: 's1', status: 'confirmed' }],
    shipment_lots: [{ id: 'sl', production_lot_id: 'a', lot_partial_id: null,
      kg_dried_shipped: null, kg_dried_merma: null, shipments: { status: 'confirmed' } }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.debe_quedar, 3400, 'el crudo sigue ahí');
  assert.equal(r.body.bodega.sin_respaldo_kg, 3400);
  assert.equal(r.body.bodega.debe_quedar_confiable, 0, 'y no cuenta como bodega');
  assert.equal(r.body.bodega.sin_respaldo[0].code, '26-127');
  assert.match(r.body.bodega.sin_respaldo[0].motivo, /sin kg/);
});

test('un bache marcado entregado SIN línea de despacho tampoco', async () => {
  const seed = db({
    production_lots: [{ ...LOT('a', '26-146', 400, 1200), status: 'Delivered' }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.sin_respaldo_kg, 1200);
  assert.match(r.body.bodega.sin_respaldo[0].motivo, /sin línea de despacho/);
});

test('la diferencia se mide contra lo CONFIABLE, no contra el total inflado', async () => {
  // Comparar el conteo contra los 37.014 daba -13.517 y se leía como
  // pérdida. Contra los 23.497 reales, cuadra.
  const seed = db({
    production_lots: [
      LOT('ok', '26-700', 400, 100),
      LOT('malo', '26-127', 400, 3400),
    ],
    shipments: [{ id: 's1', status: 'confirmed' }],
    shipment_lots: [{ id: 'sl', production_lot_id: 'malo', lot_partial_id: null,
      kg_dried_shipped: null, kg_dried_merma: null, shipments: { status: 'confirmed' } }],
    inventory_counts: [{ id: 'c1', scope: 'warehouse', status: 'approved', count_date: '2026-12-28' }],
    inventory_count_lines: [{ id: 'l1', count_id: 'c1', production_lot_id: 'ok', kg_counted: 100 }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.debe_quedar, 3500, 'el crudo');
  assert.equal(r.body.bodega.debe_quedar_confiable, 100, 'lo que de verdad debería estar');
  assert.equal(r.body.bodega.contado, 100);
  assert.equal(r.body.bodega.diferencia, 0, 'cuadra, y sin el arreglo daría -3.400');
});

test('un bache normal NO se marca como sin respaldo', async () => {
  const seed = db({ production_lots: [LOT('a', '26-700', 400, 100)] });
  const r = await get(seed);
  assert.equal(r.body.bodega.sin_respaldo_kg, 0);
  assert.equal(r.body.bodega.sin_respaldo.length, 0);
  assert.equal(r.body.bodega.debe_quedar_confiable, 100);
});

test('un despacho a medias SÍ cuenta: su saldo está de verdad', async () => {
  // Es el caso C: el café está, solo que el conteo no lo incluía.
  const seed = db({
    production_lots: [LOT('a', '26-704', 400, 100)],
    shipments: [{ id: 's1', status: 'confirmed' }],
    shipment_lots: [{ id: 'sl', production_lot_id: 'a', lot_partial_id: null,
      kg_dried_shipped: 40, kg_dried_merma: 0, shipments: { status: 'confirmed' } }],
  });
  const r = await get(seed);
  assert.equal(r.body.bodega.sin_respaldo_kg, 0, 'tiene kg, está respaldado');
  assert.equal(r.body.bodega.debe_quedar_confiable, 60);
});

// ── Baches excluidos ────────────────────────────────────────────

test('un bache EXCLUIDO no suma en ningún balance', async () => {
  // Había registros de prueba ensuciando el balance, y las consultas
  // filtraban por status <> 'Cancelled' — un estado que el CHECK de
  // la tabla no admite. Seis filtros que no filtraban nada.
  const seed = db({ production_lots: [
    LOT('a', '26-700', 400, 100),
    { ...LOT('x', '26-9999', 400, 200), excluded_at: '2027-01-02T00:00:00Z',
      excluded_reason: 'Registro de prueba' },
  ]});
  const r = await get(seed);
  assert.equal(r.body.bodega.producido, 100, 'solo el real');
  assert.equal(r.body.bodega.debe_quedar, 100);
  assert.equal(r.body.secado.baches, 1, 'ni en el de secado');
});

test('un bache normal NO se excluye solo', async () => {
  const seed = db({ production_lots: [LOT('a', '26-700', 400, 100)] });
  const r = await get(seed);
  assert.equal(r.body.bodega.producido, 100);
});

// ── El neto del secado ──────────────────────────────────────────
//
// La lectura que distingue las dos causas. Cuando no se sabe exacto
// cuánto era cada bache —un patio repartido entre dos, una mezcla al
// despulpar— el café de uno aparece en el otro: a uno le sobra lo
// que al otro le falta. Contar alertas no distingue ese caso de una
// pérdida real, y son cosas muy distintas.

test('cuando lo que sobra compensa lo que falta, el neto se va a cero', async () => {
  // Cuatro en ~4,0 y dos que se desvían en sentidos opuestos por lo
  // mismo: café que cambió de bache, no café perdido.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 400, 100),
    LOT('c', '26-003', 400, 100), LOT('d', '26-004', 400, 100),
    LOT('e', '26-005', 400, 130),   // le sobran 30
    LOT('f', '26-006', 400, 70),    // le faltan 30
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.exceso_kg, 30);
  assert.equal(r.body.secado.faltante_kg, 30);
  assert.equal(r.body.secado.neto_kg, 0);
  assert.equal(r.body.secado.se_compensan, true);
  assert.match(r.body.secado.nota, /se atribuyó al bache equivocado/);
});

test('cuando NO se compensan, lo dice distinto', async () => {
  // Dos baches a los que les falta y a nadie le sobra: eso no es
  // atribución entre baches.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 400, 100),
    LOT('c', '26-003', 400, 100), LOT('d', '26-004', 400, 100),
    LOT('e', '26-005', 400, 70), LOT('f', '26-006', 400, 70),
  ]});
  const r = await get(seed);
  assert.ok(r.body.secado.neto_kg < 0, `neto ${r.body.secado.neto_kg}`);
  assert.equal(r.body.secado.exceso_kg, 0);
  assert.equal(r.body.secado.se_compensan, false);
  assert.match(r.body.secado.nota, /NO se compensa/);
});

test('el neto cuenta TODOS los baches, no solo los que pasan el umbral', async () => {
  // Un bache 5 % abajo no sale como alerta, pero sus kg son reales y
  // tienen que estar en el neto.
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 400, 100),
    LOT('c', '26-003', 400, 100), LOT('d', '26-004', 400, 100),
    LOT('e', '26-005', 400, 95),   // −5 kg, por debajo del umbral
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.fuera_de_rango.length, 0, 'ninguna alerta');
  assert.equal(r.body.secado.neto_kg, -5, 'pero el neto sí lo cuenta');
  assert.equal(r.body.secado.baches_comparables, 5);
});

test('el neto avisa de su propio límite', async () => {
  // Una pérdida pareja en toda la cohorte se la traga la mediana.
  // Sin decirlo, el neto en cero se lee como "todo bien".
  const r = await get(db());
  assert.match(r.body.secado.nota_metodo, /NO vería una pérdida pareja/);
});

test('una cohorte de menos de cuatro no entra al neto', async () => {
  const seed = db({ production_lots: [
    LOT('a', '26-001', 400, 100), LOT('b', '26-002', 700, 100),
  ]});
  const r = await get(seed);
  assert.equal(r.body.secado.baches_comparables, 0);
  assert.equal(r.body.secado.neto_kg, 0);
});
