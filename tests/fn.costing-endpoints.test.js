'use strict';

// Endpoints de costeo: proveedores, tarifas versionadas, recepciones
// con flotes, pools y el consumo de materia por el lote.
//
// Lo que estos tests protegen sobre todo: que nada se cuele a costo
// cero por accidente, y que un pool sin saldo NO bloquee la operación.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const LOT = 'cccccccc-0000-0000-0000-000000000001';
const SUP_OWN = 'sup-own-0000';
const SUP_MZ  = 'sup-mz-0000';

function fixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [
      { id: SUP_OWN, name: 'El Vergel',  kind: 'own',         region: null, active: true },
      { id: SUP_MZ,  name: 'Manzanares', kind: 'third_party', region: 'Caldas', active: true },
      { id: 'sup-off', name: 'Viejo',    kind: 'third_party', region: null, active: false },
    ],
    production_lots: [{
      id: LOT, bache_code: '26-300', lot_code: 'LOT-300', status: 'InFermentation',
      lot_kind: 'main', processing_stage: 'cereza', kg_input_initial: 1000,
      start_date: '2026-10-19',
    }],
    cherry_receptions: [],
    lot_byproducts: [],
    lot_input_sources: [],
    costing_parameters: [],
    ...extra,
  });
}

const supList    = loadHandler('suppliers-list', fixture());
const supCreate  = loadHandler('suppliers-create');
const supUpdate  = loadHandler('suppliers-update');
const parList    = loadHandler('costing-parameters-list');
const parCreate  = loadHandler('costing-parameters-create');
const recCreate  = loadHandler('cherry-receptions-create');
const recList    = loadHandler('cherry-receptions-list');
const bpCreate   = loadHandler('lot-byproducts-create');
const poolList   = loadHandler('cost-pools-list');
const srcCreate  = loadHandler('lot-input-sources-create');
const srcList    = loadHandler('lot-input-sources-list');

const asAdmin = (b) => postEvent(b, { role: 'admin' });
const asFinca = (b) => postEvent(b, { role: 'finca' });
const getAs = (role, query = {}) => ({
  httpMethod: 'GET', headers: postEvent(null, { role }).headers, queryStringParameters: query,
});

// ══════════════════════════════════════════════════════════════
// PROVEEDORES
// ══════════════════════════════════════════════════════════════

test('proveedores: lista solo activos por defecto', async () => {
  setFake(fixture());
  const r = parseRes(await supList(getAs('finca')));
  assert.equal(r.status, 200);
  assert.equal(r.body.suppliers.length, 2);
});

test('proveedores: include_inactive trae los desactivados', async () => {
  setFake(fixture());
  const r = parseRes(await supList(getAs('finca', { include_inactive: 'true' })));
  assert.equal(r.body.suppliers.length, 3);
});

test('proveedores: crear exige kind válido', async () => {
  setFake(fixture());
  assert.equal(parseRes(await supCreate(asAdmin({ name: 'X', kind: 'amigo' }))).body.code, 'KIND_INVALID');
  assert.equal(parseRes(await supCreate(asAdmin({ kind: 'own' }))).body.code, 'NAME_REQUIRED');
});

test('proveedores: crear es idempotente y reactiva', async () => {
  const fake = fixture();
  setFake(fake);
  const dup = parseRes(await supCreate(asAdmin({ name: 'Manzanares', kind: 'third_party' })));
  assert.equal(dup.status, 200);
  assert.equal(dup.body.created, false);

  const back = parseRes(await supCreate(asAdmin({ name: 'Viejo', kind: 'third_party' })));
  assert.equal(back.body.supplier.active, true);
});

test('proveedores: el TIPO no se puede cambiar', async () => {
  // Cambiar own <-> third_party reescribiría el costeo de todo el
  // pasado, y los snapshots estan congelados.
  setFake(fixture());
  const r = parseRes(await supUpdate(asAdmin({ id: SUP_MZ, fields: { kind: 'own' } })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'SUPPLIER_KIND_IMMUTABLE');
});

test('proveedores: la finca NO puede crear uno propio', async () => {
  // 'own' manda el costeo a la tarifa T2 en vez del precio pagado, asi
  // que marcar mal un proveedor costearia cereza comprada como propia.
  setFake(fixture());
  const r = parseRes(await supCreate(asFinca({ name: 'Y', kind: 'own' })));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'OWN_KIND_REQUIRES_ADMIN');
});

test('proveedores: la finca SI puede crear un tercero', async () => {
  // Llega cereza de alguien que nadie dio de alta y la persona en la
  // balanza no puede esperar a un admin.
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await supCreate(asFinca({ name: 'Finca La Esperanza', kind: 'third_party', region: 'Huila' })));
  assert.equal(r.status, 201);
  assert.equal(r.body.created, true);
  assert.equal(r.body.supplier.kind, 'third_party');
  assert.equal(r.body.supplier.region, 'Huila');
});

test('proveedores: la finca no puede reactivar uno propio', async () => {
  setFake(fixture({
    suppliers: [
      { id: SUP_OWN, name: 'El Vergel', kind: 'own', region: null, active: false },
    ],
  }));
  const r = parseRes(await supCreate(asFinca({ name: 'El Vergel', kind: 'third_party' })));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'OWN_KIND_REQUIRES_ADMIN');
});

test('proveedores: la finca reactiva un tercero apagado', async () => {
  setFake(fixture());
  const r = parseRes(await supCreate(asFinca({ name: 'Viejo', kind: 'third_party' })));
  assert.equal(r.status, 200);
  assert.equal(r.body.supplier.active, true);
});

test('proveedores: un admin si puede crear uno propio', async () => {
  setFake(fixture());
  const r = parseRes(await supCreate(asAdmin({ name: 'Finca Dos', kind: 'own' })));
  assert.equal(r.status, 201);
  assert.equal(r.body.supplier.kind, 'own');
});

// ══════════════════════════════════════════════════════════════
// CAFE PROPIO NO VA A UN POOL
// ══════════════════════════════════════════════════════════════

test('propio+pool: el endpoint lo rechaza', async () => {
  // Un pool promedia lo que se PAGO. El propio no lleva precio, asi
  // que entraba al pool a costo cero y subcosteaba todo lo que saliera
  // de ahi despues: 1.358.667 COP en un consumo de 2.000 kg.
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_OWN, received_date: '2026-12-10', entry_stage: 'cereza',
    kg_gross: 2000, pool_key: 'regional',
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'VALIDATION_ERROR');
  assert.match(r.body.error, /propio no va a un pool/);
});

test('propio+pool: sin pool el propio pasa normal', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_OWN, received_date: '2026-12-10', entry_stage: 'cereza',
    kg_gross: 2000,
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.reception.pool_key, null);
  assert.equal(r.body.reception.price_per_kg, null);
});

test('propio+pool: un tercero CON precio si puede ir a un pool', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-12-10', entry_stage: 'cereza',
    kg_gross: 2000, price_per_kg: 3900, pool_key: 'regional',
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.reception.pool_key, 'regional');
});

// ══════════════════════════════════════════════════════════════
// FRANQUICIA DE FLOTES POR PROVEEDOR (migracion 0054)
// ══════════════════════════════════════════════════════════════

test('franquicia: se guarda como fraccion al crear', async () => {
  setFake(fixture());
  const r = parseRes(await supCreate(asAdmin({
    name: 'Regional Huila', kind: 'third_party', floater_franchise_pct: 0.05,
  })));
  assert.equal(r.status, 201);
  assert.equal(Number(r.body.supplier.floater_franchise_pct), 0.05);
});

test('franquicia: se edita y se puede borrar', async () => {
  const fake = fixture();
  setFake(fake);
  const up = parseRes(await supUpdate(asAdmin({
    id: SUP_MZ, fields: { floater_franchise_pct: 0.05 },
  })));
  assert.equal(up.status, 200);
  assert.equal(Number(up.body.supplier.floater_franchise_pct), 0.05);

  // Vacio = sin franquicia, y entonces el descuento de equilibrio
  // iguala el % de flotes.
  const clear = parseRes(await supUpdate(asAdmin({
    id: SUP_MZ, fields: { floater_franchise_pct: null },
  })));
  assert.equal(clear.body.supplier.floater_franchise_pct, null);
});

test('franquicia: solo acepta una fraccion entre 0 y 1', async () => {
  setFake(fixture());
  // 5 en vez de 0.05 es el error de 100x que hay que atrapar.
  for (const bad of [5, -0.1, 1.5]) {
    const r = parseRes(await supUpdate(asAdmin({ id: SUP_MZ, fields: { floater_franchise_pct: bad } })));
    assert.equal(r.status, 400, `deberia rechazar ${bad}`);
    assert.equal(r.body.code, 'INVALID_FRANCHISE');
  }
  const atCreate = parseRes(await supCreate(asAdmin({ name: 'X', kind: 'third_party', floater_franchise_pct: 5 })));
  assert.equal(atCreate.body.code, 'INVALID_FRANCHISE');
});

test('franquicia: el TIPO sigue siendo inmutable', async () => {
  // La franquicia se edita, el tipo no: ese reescribiria el costeo.
  setFake(fixture());
  const r = parseRes(await supUpdate(asAdmin({
    id: SUP_MZ, fields: { kind: 'own', floater_franchise_pct: 0.05 },
  })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'SUPPLIER_KIND_IMMUTABLE');
});

test('franquicia: la lista la expone', async () => {
  setFake(createFakeSupabase({
    suppliers: [{ id: SUP_MZ, name: 'Manzanares', kind: 'third_party', region: 'Caldas',
                  active: true, floater_franchise_pct: 0.05 }],
  }));
  const r = parseRes(await supList(getAs('finca')));
  assert.equal(Number(r.body.suppliers[0].floater_franchise_pct), 0.05);
});

// ══════════════════════════════════════════════════════════════
// PESAJE Y CALIDAD DE LA RECEPCION (migracion 0053)
// ══════════════════════════════════════════════════════════════

test('pesaje: el caso real del correo del 14-10', async () => {
  // 5092 en balanza, 94 lonas x 0.35 = 32.90 -> 5059.10 kg de cafe.
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_scale_gross: 5092, sacks_count: 94, tare_per_sack_kg: 0.35,
    kg_gross: 5059.10, price_per_kg: 3900, discount_pct: 0.048,
    cherry_to_pulped_ratio: 0.544, brix_pct: 16, ph: 5.31,
    pool_key: 'regional',
    byproduct: { kg: 495.79, measurement: 'estimated' },
  })));
  assert.equal(r.status, 201);
  const rec = r.body.reception;
  assert.equal(Number(rec.kg_scale_gross), 5092);
  assert.equal(Number(rec.sacks_count), 94);
  assert.equal(Number(rec.cherry_to_pulped_ratio), 0.544);
  assert.equal(Number(rec.brix_pct), 16);
  assert.equal(Number(rec.ph), 5.31);
  // El pago va sobre los kg de cafe, menos el descuento.
  assert.equal(rec.amount_paid_cop, 18783426.48);
  // Y el neto que carga el costo descuenta los flotes.
  assert.equal(Number(rec.kg_net), 4563.31);
});

test('pesaje: rechaza una cadena que no cuadra', async () => {
  // Digitar la balanza como kg de cafe reparte el costo sobre las lonas
  // y subestima el costo por kg sin que nada falle.
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_scale_gross: 5092, sacks_count: 94, tare_per_sack_kg: 0.35,
    kg_gross: 5092, price_per_kg: 3900,
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'VALIDATION_ERROR');
  assert.match(r.body.error, /5059\.10/);
});

test('pesaje: la tara por lona se asume 0.35 si no la mandan', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_scale_gross: 1000, sacks_count: 20, kg_gross: 993,
    price_per_kg: 3900,
  })));
  assert.equal(r.status, 201);
  assert.equal(Number(r.body.reception.tare_per_sack_kg), 0.35);
});

test('pesaje: media cadena no se acepta', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_scale_gross: 5092, kg_gross: 5059.10, price_per_kg: 3900,
  })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /sacks_count/);
});

test('pesaje: sin detalle de pesaje la recepcion sigue funcionando', async () => {
  // Lo de siempre: entrada rapida, solo kg de cafe.
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3900,
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.reception.kg_scale_gross, null);
  assert.equal(r.body.reception.tare_per_sack_kg, null);
});

test('pesaje: la tara no puede comerse la entrega', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_scale_gross: 10, sacks_count: 100, tare_per_sack_kg: 0.35, kg_gross: 1,
    price_per_kg: 3900,
  })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /tara/i);
});

test('calidad: la conversion se exige como fraccion 0..1', async () => {
  setFake(fixture());
  const bad = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3900, cherry_to_pulped_ratio: 54.4,
  })));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /fracción/);
});

test('calidad: brix y pH validan rango', async () => {
  setFake(fixture());
  assert.match(parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3900, ph: 20,
  }))).body.error, /ph/);
  assert.match(parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-14', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3900, brix_pct: 150,
  }))).body.error, /brix/);
});

// ══════════════════════════════════════════════════════════════
// TARIFAS VERSIONADAS
// ══════════════════════════════════════════════════════════════

test('tarifas: crear valida fecha y montos', async () => {
  setFake(fixture());
  assert.equal(parseRes(await parCreate(asAdmin({ effective_from: '19-10-2026', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 }))).body.code, 'INVALID_DATE');
  assert.equal(parseRes(await parCreate(asAdmin({ effective_from: '2026-01-01', t2_per_kg_own_net: 6000 }))).body.code, 'INVALID_T1');
  assert.equal(parseRes(await parCreate(asAdmin({ effective_from: '2026-01-01', t1_per_kg_net: -5, t2_per_kg_own_net: 6000 }))).body.code, 'INVALID_T1');
});

test('tarifas: se crean y se identifica la vigente', async () => {
  const fake = fixture();
  setFake(fake);
  assert.equal(parseRes(await parCreate(asAdmin({
    effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000,
    annual_mandate_cop: 140000000, budget_kg_net: 1000000,
  }))).status, 201);
  assert.equal(parseRes(await parCreate(asAdmin({
    effective_from: '2026-04-01', t1_per_kg_net: 680, t2_per_kg_own_net: 6200,
  }))).status, 201);

  const r = parseRes(await parList(getAs('admin')));
  assert.equal(r.body.costing_parameters.length, 2);
  // La vigente depende de hoy; ambas son pasadas, gana la mas reciente.
  assert.equal(Number(r.body.in_force.t1_per_kg_net), 680);
});

test('tarifas: la finca no las ve (son de admin/forest)', async () => {
  setFake(fixture());
  assert.equal(parseRes(await parList(getAs('finca'))).status, 403);
});

// ══════════════════════════════════════════════════════════════
// RECEPCIONES
// ══════════════════════════════════════════════════════════════

test('recepción: café propio NO lleva precio', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_OWN, received_date: '2026-10-19', entry_stage: 'cereza', kg_gross: 2000,
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.reception.price_per_kg, null);
  assert.equal(r.body.reception.kg_net, 2000);
});

test('recepción: valida lo esencial antes de guardar', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: 'ayer', entry_stage: 'humedo', kg_gross: -5,
  })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /received_date/);
  assert.match(r.body.error, /entry_stage/);
  assert.match(r.body.error, /kg_gross/);
});

test('recepción: descuento fuera de 0..1 se rechaza', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000, discount_pct: 1.5,
  })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /discount_pct/);
});

test('recepción con flotes en una sola llamada: neto y regla de oro', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000, discount_pct: 0.05, pool_key: 'regional',
    byproduct: { kg: 80, measurement: 'estimated' },
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.reception.kg_net, 920);
  const s = r.body.reception.byproduct_summary;
  assert.equal(s.byproduct_pct, 0.08);
  assert.equal(s.discount_pct, 0.05);
  assert.equal(s.shortfall_pct, 0.03);      // faltaron 3 puntos de descuento
  assert.equal(s.has_estimates, true);
  assert.equal(fake._db.lot_byproducts.length, 1);
});

test('recepción: flotes >= bruto se rechaza (no quedaría café usable)', async () => {
  setFake(fixture());
  const r = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000,
    byproduct: { kg: 1000, measurement: 'weighed' },
  })));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /kg_gross/);
});

test('recepciones: el listado trae neto y resumen de flotes', async () => {
  const fake = fixture();
  setFake(fake);
  await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000, pool_key: 'regional',
    byproduct: { kg: 50, measurement: 'weighed' },
  }));
  const r = parseRes(await recList(getAs('admin')));
  assert.equal(r.status, 200);
  assert.equal(r.body.receptions[0].kg_net, 950);
  assert.equal(r.body.receptions[0].byproducts.length, 1);
});

// ══════════════════════════════════════════════════════════════
// SUBPRODUCTO APARTE
// ══════════════════════════════════════════════════════════════

test('subproducto: exige exactamente un origen', async () => {
  setFake(fixture());
  assert.equal(parseRes(await bpCreate(asFinca({
    kg: 10, measurement: 'weighed', measured_stage: 'cereza',
  }))).body.code, 'SOURCE_REQUIRED');
  assert.equal(parseRes(await bpCreate(asFinca({
    source_reception_id: 'a', source_lot_id: 'b', kg: 10,
    measurement: 'weighed', measured_stage: 'cereza',
  }))).body.code, 'SOURCE_AMBIGUOUS');
});

test('subproducto desde un bache propio (sin recepción de compra)', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await bpCreate(asFinca({
    source_lot_id: LOT, kg: 40, measurement: 'estimated',
    measured_stage: 'despulpado', separated_on: '2026-10-20',
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.byproduct.measurement, 'estimated');
});

test('subproducto: no se puede separar más de lo que entró', async () => {
  const fake = fixture();
  setFake(fake);
  const rec = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000,
    byproduct: { kg: 900, measurement: 'weighed' },
  })));
  const r = parseRes(await bpCreate(asFinca({
    source_reception_id: rec.body.reception.id, kg: 150,
    measurement: 'weighed', measured_stage: 'cereza',
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'EXCEEDS_GROSS');
});

// ══════════════════════════════════════════════════════════════
// POOL
// ══════════════════════════════════════════════════════════════

test('pool: el promedio ponderado del caso real', async () => {
  const fake = fixture();
  setFake(fake);
  await recCreate(asFinca({ supplier_id: SUP_MZ, received_date: '2026-10-19',
    entry_stage: 'cereza', kg_gross: 5000, price_per_kg: 3000, pool_key: 'regional' }));
  await recCreate(asFinca({ supplier_id: SUP_MZ, received_date: '2026-10-19',
    entry_stage: 'cereza', kg_gross: 3500, price_per_kg: 3800, pool_key: 'regional' }));

  const r = parseRes(await poolList(getAs('finca', { pool_key: 'regional' })));
  assert.equal(r.status, 200);
  const p = r.body.pools[0];
  assert.equal(p.kg_on_hand, 8500);
  assert.equal(p.cop_on_hand, 28300000);
  assert.equal(p.avg_cost_per_kg, 3329.4118);
  assert.equal(p.is_short, false);
});

// ══════════════════════════════════════════════════════════════
// CONSUMO DE MATERIA POR EL LOTE
// ══════════════════════════════════════════════════════════════

test('consumo del pool: congela el promedio del momento', async () => {
  const fake = fixture();
  setFake(fake);
  await recCreate(asFinca({ supplier_id: SUP_MZ, received_date: '2026-10-19',
    entry_stage: 'cereza', kg_gross: 5000, price_per_kg: 3000, pool_key: 'regional' }));
  await recCreate(asFinca({ supplier_id: SUP_MZ, received_date: '2026-10-19',
    entry_stage: 'cereza', kg_gross: 3500, price_per_kg: 3800, pool_key: 'regional' }));

  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_pool', pool_key: 'regional',
    kg: 1000, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);
  assert.equal(Number(r.body.input_source.purchase_cost_per_kg), 3329.4118);
  assert.equal(r.body.warning, null);
});

test('consumo del pool SIN saldo: pasa con alerta, no bloquea', async () => {
  // La decisión de operación: no trancar un bache por una factura
  // que el administrativo no alcanzó a cargar.
  const fake = fixture();
  setFake(fake);
  await recCreate(asFinca({ supplier_id: SUP_MZ, received_date: '2026-10-19',
    entry_stage: 'cereza', kg_gross: 500, price_per_kg: 3000, pool_key: 'regional' }));

  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_pool', pool_key: 'regional',
    kg: 900, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);                                  // NO bloquea
  assert.ok(r.body.warning);                                    // pero avisa
  assert.match(r.body.warning, /negativo/);
  assert.equal(Number(r.body.input_source.purchase_cost_per_kg), 3000);  // no cero
});

test('consumo de un pool inexistente sí se rechaza (no hay precio que usar)', async () => {
  setFake(fixture());
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_pool', pool_key: 'fantasma',
    kg: 100, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'POOL_EMPTY');
});

test('consumo identificado: precio por kg NETO, no por kg bruto', async () => {
  const fake = fixture();
  setFake(fake);
  const rec = parseRes(await recCreate(asFinca({
    supplier_id: SUP_MZ, received_date: '2026-10-19', entry_stage: 'cereza',
    kg_gross: 1000, price_per_kg: 3000, discount_pct: 0.05,
    byproduct: { kg: 80, measurement: 'weighed' },
  })));
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified',
    reception_id: rec.body.reception.id, kg: 920, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);
  // 2.850.000 pagado / 920 neto = 3.097,8261
  assert.equal(Number(r.body.input_source.purchase_cost_per_kg), 3097.8261);
});

test('consumo identificado de una recepción propia se rechaza (va por own)', async () => {
  const fake = fixture();
  setFake(fake);
  const rec = parseRes(await recCreate(asFinca({
    supplier_id: SUP_OWN, received_date: '2026-10-19', entry_stage: 'cereza', kg_gross: 1000,
  })));
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified',
    reception_id: rec.body.reception.id, kg: 500, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'RECEPTION_HAS_NO_PRICE');
});

test('consumo propio y de subproducto no llevan precio', async () => {
  const fake = fixture();
  setFake(fake);
  const own = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'own', kg: 600, entry_stage: 'cereza',
  })));
  assert.equal(own.status, 201);
  assert.equal(own.body.input_source.purchase_cost_per_kg, null);

  const bp = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'byproduct', kg: 40, entry_stage: 'despulpado',
  })));
  assert.equal(bp.status, 201);
  assert.equal(bp.body.input_source.purchase_cost_per_kg, null);
});

test('consumo: bache inexistente y cost_basis inválido se rechazan', async () => {
  setFake(fixture());
  assert.equal(parseRes(await srcCreate(asFinca({
    production_lot_id: 'no-existe', cost_basis: 'own', kg: 100, entry_stage: 'cereza',
  }))).status, 404);
  assert.equal(parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'regalado', kg: 100, entry_stage: 'cereza',
  }))).body.code, 'INVALID_BASIS');
});

test('red de seguridad: lotes sin fuente de materia se pueden listar', async () => {
  const fake = fixture();
  setFake(fake);
  let r = parseRes(await srcList(getAs('admin', { missing: 'true' })));
  assert.equal(r.body.lots_without_source.length, 1);          // el bache 26-300

  await srcCreate(asFinca({ production_lot_id: LOT, cost_basis: 'own', kg: 1000, entry_stage: 'cereza' }));
  r = parseRes(await srcList(getAs('admin', { missing: 'true' })));
  assert.equal(r.body.lots_without_source.length, 0);
});

// ══════════════════════════════════════════════════════════════
// RED DE SEGURIDAD: migracion 0053 sin aplicar
// ══════════════════════════════════════════════════════════════
//
// Las migraciones se aplican a mano, asi que el codigo puede llegar a
// produccion antes del SQL. El predicado decide si el insert se
// reintenta sin las columnas nuevas (la entrega se guarda, se pierde
// solo el detalle) o si el error es otro y debe propagarse.
//
// Se prueba el predicado directo porque el fake de Supabase no simula
// una columna inexistente en un insert.

const { isMissingWeighingColumn } = require('../netlify/functions/cherry-receptions-create');

test('0053 pendiente: reconoce las formas reales del error de PostgREST', () => {
  for (const e of [
    { code: '42703', message: 'column "kg_scale_gross" of relation "cherry_receptions" does not exist' },
    { code: 'PGRST204', message: "Could not find the 'sacks_count' column of 'cherry_receptions' in the schema cache" },
    { message: 'column cherry_receptions.cherry_to_pulped_ratio does not exist' },
    { code: '42703', message: 'column "brix_pct" does not exist' },
    { code: '42703', message: 'column "tare_per_sack_kg" does not exist' },
  ]) {
    assert.equal(isMissingWeighingColumn(e), true, `deberia reintentar: ${e.message}`);
  }
});

test('0053 pendiente: NO se traga otros errores', () => {
  for (const e of [
    null,
    { code: '23514', message: 'violates check constraint "chk_reception_weighing_adds_up"' },
    { code: '42703', message: 'column "kg_verde" does not exist' },
    { code: '23503', message: 'insert or update violates foreign key constraint' },
    { code: '42P01', message: 'relation "cherry_receptions" does not exist' },
  ]) {
    assert.equal(isMissingWeighingColumn(e), false, `NO deberia reintentar: ${e && e.message}`);
  }
});

test('0054 pendiente: el predicado compartido cubre la franquicia', () => {
  // suppliers-list y -create usan el mismo predicado. Si no repliegan,
  // la pantalla de recepciones se queda sin proveedores y no se puede
  // registrar NADA, que es peor que no tener la franquicia.
  const { isMissingColumn } = require('../netlify/functions/_lib/costingData');
  assert.equal(isMissingColumn(
    { code: '42703', message: 'column "floater_franchise_pct" of relation "suppliers" does not exist' },
    ['floater_franchise_pct'],
  ), true);
  assert.equal(isMissingColumn(
    { code: 'PGRST204', message: "Could not find the 'floater_franchise_pct' column of 'suppliers' in the schema cache" },
    ['floater_franchise_pct'],
  ), true);
  // La tabla entera faltando es otra cosa: la maneja isMissingTable.
  assert.equal(isMissingColumn(
    { code: '42P01', message: 'relation "suppliers" does not exist' },
    ['floater_franchise_pct'],
  ), false);
  // Y no se traga el CHECK de rango.
  assert.equal(isMissingColumn(
    { code: '23514', message: 'violates check constraint "chk_supplier_floater_franchise"' },
    ['floater_franchise_pct'],
  ), false);
});

// ══════════════════════════════════════════════════════════════
// CEREZA POR PROCESAR (yard-list)
// ══════════════════════════════════════════════════════════════

const yardList = loadHandler('yard-list');

test('patio: clasifica en las tres cajas y cuadra el balance', async () => {
  setFake(createFakeSupabase({
    suppliers: [
      { id: SUP_OWN, name: 'El Vergel', kind: 'own', active: true },
      { id: SUP_MZ, name: 'Manzanares', kind: 'third_party', active: true },
    ],
    cherry_receptions: [
      // identificada: 1000 bruto - 100 flotes = 900 netos
      { id: 'ri', reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: null },
      // de pool
      { id: 'rp', reception_code: 'REC-0002', supplier_id: SUP_MZ, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 500, price_per_kg: 3800, discount_pct: 0,
        amount_paid_cop: 1900000, pool_key: 'regional' },
      // propia
      { id: 'ro', reception_code: 'REC-0003', supplier_id: SUP_OWN, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 300, price_per_kg: null, discount_pct: 0,
        amount_paid_cop: null, pool_key: null },
    ],
    lot_byproducts: [
      { id: 'b1', source_reception_id: 'ri', kg: 100, measurement: 'weighed', kind: 'floaters' },
    ],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: 'ri', pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-10T12:00:00Z' },
    ],
  }));

  const r = parseRes(await yardList(getAs('finca')));
  assert.equal(r.status, 200);
  assert.equal(r.body.table_missing, false);

  assert.equal(r.body.identified.length, 1);
  assert.equal(r.body.identified[0].reception_code, 'REC-0001');
  assert.equal(r.body.identified[0].kg_available, 500);
  assert.equal(r.body.identified[0].supplier_name, 'Manzanares');

  assert.equal(r.body.own.length, 1);
  assert.equal(r.body.own[0].cost_per_kg, null);

  // La de pool NO sale como fila individual: su saldo lo lleva el pool.
  assert.ok(!r.body.identified.some((x) => x.reception_code === 'REC-0002'));
  assert.equal(r.body.pools.length, 1);
  assert.equal(r.body.pools[0].pool_key, 'regional');

  const b = r.body.balance;
  assert.equal(b.kg_gross_received, 1800);   // 1000 + 500 + 300
  assert.equal(b.kg_byproduct, 100);
  assert.equal(b.kg_net_received, 1700);
  assert.equal(b.kg_sent_to_production, 400);
  assert.equal(b.kg_on_hand, 1300);
  assert.equal(b.kg_on_hand, b.kg_net_received - b.kg_sent_to_production);
});

test('patio: sin tablas de costeo devuelve vacío, no un error', async () => {
  // La migración se aplica a mano: la pantalla no puede romperse
  // porque el SQL no esté corrido.
  setFake(createFakeSupabase({ suppliers: [] }));
  const r = parseRes(await yardList(getAs('finca')));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.identified, []);
  assert.equal(r.body.balance.kg_on_hand, 0);
});

test('patio: Forest lo puede leer', async () => {
  setFake(createFakeSupabase({ suppliers: [], cherry_receptions: [] }));
  assert.equal(parseRes(await yardList(getAs('forest'))).status, 200);
});

// ══════════════════════════════════════════════════════════════
// SOBREGIRO EN RECEPCIONES IDENTIFICADAS
// ══════════════════════════════════════════════════════════════
//
// Antes no se validaba NADA: podías consumir 600 kg de una recepción de
// 500 y el sistema no decía nada. Y como costo/kg = pagado / neto,
// sobregirar carga MAS costo del que se pagó: costo inventado.
//
// Pasa con alerta, no bloquea — la misma política que el pool en
// negativo, porque el flote a veces es estimado y bloquear un bache por
// unos kg es como se deja de usar el sistema. Pero ya no en silencio.

function recFixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [{ id: SUP_MZ, name: 'Manzanares', kind: 'third_party', active: true }],
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'InFermentation' }],
    cherry_receptions: [
      { id: 'ri', reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: null },
    ],
    lot_byproducts: [
      { id: 'b1', source_reception_id: 'ri', kg: 100, measurement: 'weighed', kind: 'floaters' },
    ],
    lot_input_sources: [],
    ...extra,
  });
}

test('sobregiro: consumir más de lo disponible avisa y dice el costo inventado', async () => {
  setFake(recFixture());
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified', reception_id: 'ri',
    kg: 1000, entry_stage: 'cereza',
  })));
  // Pasa: no bloquea.
  assert.equal(r.status, 201);
  assert.ok(r.body.warning, 'tiene que avisar');
  assert.match(r.body.warning, /Sobregiro en REC-0001/);
  assert.match(r.body.warning, /quedaban 900 kg/);
  assert.match(r.body.warning, /100 kg de más/);
  // 100 kg de más x 4333.3333 COP/kg = 433.333,33 COP inventados.
  assert.match(r.body.warning, /433\.333,33 COP/);
});

test('sobregiro: cuenta los consumos previos de esa recepción', async () => {
  setFake(recFixture({
    lot_input_sources: [
      { id: 'd0', production_lot_id: LOT, reception_id: 'ri', pool_key: null, kg: 850,
        entry_stage: 'cereza', cost_basis: 'purchase_identified', drawn_at: '2026-12-10T10:00:00Z' },
    ],
  }));
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified', reception_id: 'ri',
    kg: 100, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);
  // Quedaban 50, se piden 100 -> 50 de más.
  assert.match(r.body.warning, /quedaban 50 kg/);
  assert.match(r.body.warning, /50 kg de más/);
});

test('sobregiro: consumir justo lo disponible NO avisa', async () => {
  setFake(recFixture());
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified', reception_id: 'ri',
    kg: 900, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.warning, null, 'exacto no es sobregiro');
});

test('sobregiro: un consumo parcial normal no avisa', async () => {
  setFake(recFixture());
  const r = parseRes(await srcCreate(asFinca({
    production_lot_id: LOT, cost_basis: 'purchase_identified', reception_id: 'ri',
    kg: 400, entry_stage: 'cereza',
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.warning, null);
  // Y el precio queda congelado al costo por kg NETO.
  assert.equal(Number(r.body.input_source.purchase_cost_per_kg), 4333.3333);
});

// ══════════════════════════════════════════════════════════════
// ENVIO MULTIPLE A PRODUCCION
// ══════════════════════════════════════════════════════════════

const yardSend = loadHandler('yard-send-to-production');

function sendFixture(extra = {}) {
  return createFakeSupabase({
    suppliers: [
      { id: SUP_MZ, name: 'Manzanares', kind: 'third_party', active: true },
      { id: SUP_OWN, name: 'El Vergel', kind: 'own', active: true },
    ],
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'InFermentation',
                        processing_stage: 'cereza' }],
    cherry_receptions: [
      { id: 'ri', reception_code: 'REC-0001', supplier_id: SUP_MZ, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 1000, price_per_kg: 3900, discount_pct: 0,
        amount_paid_cop: 3900000, pool_key: null },
      { id: 'rp', reception_code: 'REC-0002', supplier_id: SUP_MZ, received_date: '2026-12-10',
        entry_stage: 'cereza', kg_gross: 2000, price_per_kg: 3000, discount_pct: 0,
        amount_paid_cop: 6000000, pool_key: 'regional' },
    ],
    lot_byproducts: [
      { id: 'b1', source_reception_id: 'ri', kg: 100, measurement: 'weighed', kind: 'floaters' },
    ],
    lot_input_sources: [],
    ...extra,
  });
}

test('envío: varios materiales en una sola operación', async () => {
  setFake(sendFixture());
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [
      { cost_basis: 'purchase_identified', reception_id: 'ri', kg: 400 },
      { cost_basis: 'purchase_pool', pool_key: 'regional', kg: 600 },
      { cost_basis: 'own', kg: 200 },
    ],
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.count, 3);
  assert.equal(r.body.kg_total, 1200);

  const byBasis = Object.fromEntries(r.body.input_sources.map((s) => [s.cost_basis, s]));
  // Identificada: pagado / neto = 3.900.000 / 900
  assert.equal(Number(byBasis.purchase_identified.purchase_cost_per_kg), 4333.3333);
  // Pool: promedio ponderado = 6.000.000 / 2000
  assert.equal(Number(byBasis.purchase_pool.purchase_cost_per_kg), 3000);
  // Propia: sin precio, la paga T2 en la salida en seco.
  assert.equal(byBasis.own.purchase_cost_per_kg, null);
});

test('envío: si UNA fuente falla no entra NINGUNA', async () => {
  // Media selección registrada sería peor que ninguna: el balance
  // cuadraría con un consumo que nadie quiso.
  const fake = sendFixture();
  setFake(fake);
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [
      { cost_basis: 'purchase_identified', reception_id: 'ri', kg: 400 },
      { cost_basis: 'purchase_identified', reception_id: 'no-existe', kg: 100 },
    ],
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'RECEPTION_NOT_FOUND');
  assert.match(r.body.error, /material 2 de 2/);
  assert.equal(fake._db.lot_input_sources.length, 0, 'no se insertó nada');
});

test('envío: si la base rechaza el insert, no queda media selección', async () => {
  // Las fuentes se insertan en UNA llamada, así que el rechazo deja la
  // tabla intacta. Se reporta como error, no como éxito parcial.
  const fake = sendFixture();
  setFake(fake);
  fake.failOnInsert('lot_input_sources', 'insert rechazado');
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [
      { cost_basis: 'purchase_identified', reception_id: 'ri', kg: 400 },
      { cost_basis: 'own', kg: 100 },
    ],
  })));
  assert.equal(r.status, 500);
  assert.equal(fake._db.lot_input_sources.length, 0);
});

test('envío: no se pueden mezclar etapas de entrada', async () => {
  setFake(sendFixture());
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [
      { cost_basis: 'purchase_identified', reception_id: 'ri', kg: 400, entry_stage: 'cereza' },
      { cost_basis: 'own', kg: 100, entry_stage: 'seco' },
    ],
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'MIXED_ENTRY_STAGES');
});

test('envío: la etapa tiene que ser la del bache', async () => {
  // Si no, el rendimiento esperado del bache sale con el divisor
  // equivocado.
  setFake(sendFixture());
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'seco',
    sources: [{ cost_basis: 'own', kg: 100 }],
  })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'STAGE_MISMATCH');
});

test('envío: las alertas vienen una por material', async () => {
  setFake(sendFixture());
  const r = parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [
      { cost_basis: 'purchase_identified', reception_id: 'ri', kg: 1000 },   // 900 netos
      { cost_basis: 'purchase_pool', pool_key: 'regional', kg: 5000 },        // 2000 en pool
    ],
  })));
  assert.equal(r.status, 201);
  assert.equal(r.body.warnings.length, 2);
  assert.ok(r.body.warnings.some((w) => /Sobregiro en REC-0001/.test(w)));
  assert.ok(r.body.warnings.some((w) => /queda en negativo/.test(w)));
});

test('envío: valida selección vacía y bache inexistente', async () => {
  setFake(sendFixture());
  assert.equal(parseRes(await yardSend(asFinca({
    production_lot_id: LOT, entry_stage: 'cereza', sources: [],
  }))).body.code, 'NO_SOURCES');
  assert.equal(parseRes(await yardSend(asFinca({
    production_lot_id: 'no-existe', entry_stage: 'cereza',
    sources: [{ cost_basis: 'own', kg: 10 }],
  }))).status, 404);
});

test('envío: un rol de Forest no puede mandar material', async () => {
  // Forest ve el balance; el Vergel es quien manda a procesar.
  setFake(sendFixture());
  const r = await yardSend(postEvent({
    production_lot_id: LOT, entry_stage: 'cereza',
    sources: [{ cost_basis: 'own', kg: 10 }],
  }, { role: 'forest' }));
  assert.equal(parseRes(r).status, 403);
});

// ══════════════════════════════════════════════════════════════
// DESHACER UN CONSUMO
// ══════════════════════════════════════════════════════════════

const srcDelete = loadHandler('lot-input-sources-delete');

test('deshacer: devuelve los kg al disponible', async () => {
  const fake = createFakeSupabase({
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'InFermentation' }],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: 'ri', pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified' },
    ],
    lot_cost_snapshots: [],
  });
  setFake(fake);
  const r = parseRes(await srcDelete(asFinca({ id: 'd1' })));
  assert.equal(r.status, 200);
  assert.equal(r.body.kg_restored, 400);
  assert.equal(fake._db.lot_input_sources.length, 0);
});

test('deshacer: bloqueado si el bache ya tiene costo congelado', async () => {
  // El snapshot se calculó con esta materia, y los snapshots no se
  // tocan. Primero se anula el costo, después se corrige la materia.
  const fake = createFakeSupabase({
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'Ready' }],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: 'ri', pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified' },
    ],
    lot_cost_snapshots: [
      { id: 's1', production_lot_id: LOT, voided_at: null, total_cost_cop: 1000000 },
    ],
  });
  setFake(fake);
  const r = parseRes(await srcDelete(asFinca({ id: 'd1' })));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'LOT_ALREADY_COSTED');
  assert.equal(fake._db.lot_input_sources.length, 1, 'no se borró nada');
});

test('deshacer: un snapshot ANULADO no bloquea', async () => {
  const fake = createFakeSupabase({
    production_lots: [{ id: LOT, bache_code: '26-300', status: 'Drying' }],
    lot_input_sources: [
      { id: 'd1', production_lot_id: LOT, reception_id: 'ri', pool_key: null, kg: 400,
        entry_stage: 'cereza', cost_basis: 'purchase_identified' },
    ],
    lot_cost_snapshots: [
      { id: 's1', production_lot_id: LOT, voided_at: '2026-12-10T10:00:00Z' },
    ],
  });
  setFake(fake);
  assert.equal(parseRes(await srcDelete(asFinca({ id: 'd1' }))).status, 200);
});

test('deshacer: valida id y consumo inexistente', async () => {
  setFake(createFakeSupabase({ lot_input_sources: [] }));
  assert.equal(parseRes(await srcDelete(asFinca({}))).body.code, 'ID_REQUIRED');
  assert.equal(parseRes(await srcDelete(asFinca({ id: 'no-existe' }))).status, 404);
});

test('deshacer: Forest no puede', async () => {
  setFake(createFakeSupabase({ lot_input_sources: [] }));
  const r = await srcDelete(postEvent({ id: 'd1' }, { role: 'forest' }));
  assert.equal(parseRes(r).status, 403);
});

// ══════════════════════════════════════════════════════════════
// REPORTE DE DIVERGENCIA DE KG
// ══════════════════════════════════════════════════════════════
//
// Los dos caminos de entrada conviven a proposito: crear el bache a
// mano sigue funcionando, y "Cereza por procesar" crea el bache con los
// kg de la seleccion. Nada obliga a que los dos numeros coincidan, asi
// que el reporte es el que lo pone en evidencia.

test('divergencia: marca los baches cuyos kg no cuadran con sus fuentes', async () => {
  setFake(createFakeSupabase({
    production_lots: [
      // Cuadra: no debe salir.
      { id: 'l-ok', bache_code: '26-300', status: 'Drying', start_date: '2026-12-01',
        processing_stage: 'cereza', kg_input_initial: 1000, lot_kind: 'main', is_blend: false },
      // Las fuentes suman MENOS: falta materia por registrar.
      { id: 'l-menos', bache_code: '26-301', status: 'Drying', start_date: '2026-12-02',
        processing_stage: 'cereza', kg_input_initial: 2000, lot_kind: 'main', is_blend: false },
      // Las fuentes suman MAS.
      { id: 'l-mas', bache_code: '26-302', status: 'Drying', start_date: '2026-12-03',
        processing_stage: 'cereza', kg_input_initial: 500, lot_kind: 'main', is_blend: false },
      // Sin ninguna fuente: ya sale en el reporte de "sin fuente".
      { id: 'l-sin', bache_code: '26-303', status: 'Drying', start_date: '2026-12-04',
        processing_stage: 'cereza', kg_input_initial: 800, lot_kind: 'main', is_blend: false },
      // Mezcla: hereda de sus componentes, no tiene fuentes propias.
      { id: 'l-mz', bache_code: 'MZ-1', status: 'Ready', start_date: '2026-12-05',
        processing_stage: 'seco', kg_input_initial: 300, lot_kind: 'main', is_blend: true },
    ],
    lot_input_sources: [
      { production_lot_id: 'l-ok', kg: 600 },
      { production_lot_id: 'l-ok', kg: 400 },
      { production_lot_id: 'l-menos', kg: 1200 },
      { production_lot_id: 'l-mas', kg: 700 },
      { production_lot_id: 'l-mz', kg: 300 },
    ],
  }));

  const r = parseRes(await srcList(getAs('forest', { divergent: 'true' })));
  assert.equal(r.status, 200);
  const codes = r.body.divergent_lots.map((l) => l.bache_code);
  assert.deepEqual(codes, ['26-301', '26-302'], 'lo más torcido primero');

  const menos = r.body.divergent_lots.find((l) => l.bache_code === '26-301');
  assert.equal(menos.kg_lot, 2000);
  assert.equal(menos.kg_sources, 1200);
  assert.equal(menos.diff_kg, -800);
  assert.equal(menos.diff_pct, -40);

  const mas = r.body.divergent_lots.find((l) => l.bache_code === '26-302');
  assert.equal(mas.diff_kg, 200);
  assert.equal(mas.diff_pct, 40);
});

test('divergencia: un centavo de kg es redondeo, no divergencia', async () => {
  setFake(createFakeSupabase({
    production_lots: [
      { id: 'l1', bache_code: '26-310', status: 'Drying', start_date: '2026-12-01',
        processing_stage: 'cereza', kg_input_initial: 1000, lot_kind: 'main', is_blend: false },
    ],
    lot_input_sources: [{ production_lot_id: 'l1', kg: 1000.01 }],
  }));
  const r = parseRes(await srcList(getAs('forest', { divergent: 'true' })));
  assert.deepEqual(r.body.divergent_lots, []);
});

test('divergencia: sin la tabla de fuentes devuelve vacío', async () => {
  setFake(createFakeSupabase({
    production_lots: [
      { id: 'l1', bache_code: '26-310', status: 'Drying', start_date: '2026-12-01',
        kg_input_initial: 1000, lot_kind: 'main', is_blend: false },
    ],
  }));
  const r = parseRes(await srcList(getAs('forest', { divergent: 'true' })));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.divergent_lots, []);
});
