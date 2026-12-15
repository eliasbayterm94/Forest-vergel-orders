'use strict';

// Costeo retroactivo de baches que salieron en seco sin costearse.
//
// Hace falta porque el costo se congela en la transición a Listo y nada
// lo crea después: un bache que salió antes de que existiera el costeo
// se queda sin snapshot para siempre, y crear la tarifa ahora no lo
// arregla.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const retro = loadHandler('retro-costing');
const asAdmin = (b) => postEvent(b, { role: 'admin' });

function fixture(extra = {}) {
  return createFakeSupabase({
    costing_parameters: [
      { id: 'p1', effective_from: '2026-01-01', t1_per_kg_net: 580, t2_per_kg_own_net: 5400 },
      { id: 'p2', effective_from: '2026-10-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    ],
    production_lots: [
      // Abril: tarifa vieja (580)
      { id: 'l-abr', bache_code: '26-152', status: 'Ready', ready_date: '2026-04-04',
        lot_kind: 'main', is_blend: false, kg_input_initial: 1000, kg_dried_output: 200,
        process_type: 'Natural' },
      // Noviembre: tarifa nueva (630)
      { id: 'l-nov', bache_code: '26-A', status: 'Ready', ready_date: '2026-11-28',
        lot_kind: 'main', is_blend: false, kg_input_initial: 1000, kg_dried_output: 210,
        process_type: 'Natural' },
      // Ya costeado: no debe aparecer
      { id: 'l-ok', bache_code: '26-OK', status: 'Delivered', ready_date: '2026-11-20',
        lot_kind: 'main', is_blend: false, kg_input_initial: 500, kg_dried_output: 100,
        process_type: 'Natural' },
      // Mezcla: hereda de sus componentes, no se costea aparte
      { id: 'l-mz', blend_code: 'MZ-2026-0001', status: 'Ready', ready_date: '2026-11-25',
        lot_kind: 'main', is_blend: true, kg_input_initial: 300, kg_dried_output: 300 },
      // En proceso: todavía no salió en seco
      { id: 'l-proc', bache_code: '26-C', status: 'Drying', ready_date: null,
        lot_kind: 'main', is_blend: false, kg_input_initial: 600 },
    ],
    lot_cost_snapshots: [
      { id: 's-ok', production_lot_id: 'l-ok', voided_at: null },
    ],
    ...extra,
  });
}

test('retro: sin tarifas digitadas devuelve los meses que hay', async () => {
  setFake(fixture());
  const r = parseRes(await retro(asAdmin({})));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.months.map((m) => m.ym), ['2026-04', '2026-11']);
  assert.equal(r.body.months[0].lots, 1);
  assert.equal(r.body.months[0].kg_input, 1000);
  // Ni el ya costeado, ni la mezcla, ni el que sigue en proceso.
  const codes = r.body.lots.map((l) => l.code);
  assert.deepEqual(codes.sort(), ['26-152', '26-A']);
});

test('retro: cada bache toma el T1 vigente a SU fecha de salida', async () => {
  // Un bache de abril no se cobra con el T1 de noviembre.
  setFake(fixture());
  const r = parseRes(await retro(asAdmin({
    rates: [
      { year: 2026, month: 4, cop_per_kg: 3650 },
      { year: 2026, month: 11, cop_per_kg: 3900 },
    ],
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.preview, true);

  const abr = r.body.plan.find((p) => p.code === '26-152');
  assert.equal(abr.t1_per_kg_net, 580, 'abril usa la tarifa vieja');
  assert.equal(abr.purchase_cost_cop, 3650000);
  assert.equal(abr.t1_cost_cop, 580000);
  assert.equal(abr.total_cost_cop, 4230000);
  assert.equal(abr.cost_per_kg_dried, 21150);

  const nov = r.body.plan.find((p) => p.code === '26-A');
  assert.equal(nov.t1_per_kg_net, 630, 'noviembre usa la nueva');
  assert.equal(nov.total_cost_cop, 3900000 + 630000);
});

test('retro: el preview NO escribe nada', async () => {
  const fake = fixture();
  setFake(fake);
  await retro(asAdmin({ rates: [{ year: 2026, month: 11, cop_per_kg: 3900 }] }));
  assert.equal(fake._db.lot_cost_snapshots.length, 1, 'sigue estando solo el que ya existía');
});

test('retro: un mes en blanco se salta, y así se excluye lo que no se quiere tocar', async () => {
  setFake(fixture());
  const r = parseRes(await retro(asAdmin({
    rates: [
      { year: 2026, month: 4, cop_per_kg: '' },        // en blanco
      { year: 2026, month: 11, cop_per_kg: 3900 },
    ],
  })));
  assert.equal(r.body.plan.length, 1);
  assert.equal(r.body.plan[0].code, '26-A');
  assert.equal(r.body.skipped.length, 1);
  assert.match(r.body.skipped[0].reason, /sin costo por kg para ese mes/);
});

test('retro: sin tarifa a esa fecha NO se inventa una', async () => {
  setFake(fixture({
    costing_parameters: [
      { id: 'p2', effective_from: '2026-10-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    ],
  }));
  const r = parseRes(await retro(asAdmin({
    rates: [
      { year: 2026, month: 4, cop_per_kg: 3650 },
      { year: 2026, month: 11, cop_per_kg: 3900 },
    ],
  })));
  // Abril queda fuera: la tarifa más vieja empieza en octubre.
  assert.equal(r.body.plan.length, 1);
  assert.equal(r.body.plan[0].code, '26-A');
  const sk = r.body.skipped.find((s) => s.code === '26-152');
  assert.match(sk.reason, /no hay tarifa vigente a su fecha de salida/);
});

test('retro: con confirm escribe los snapshots como retroactivos', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await retro(asAdmin({
    rates: [
      { year: 2026, month: 4, cop_per_kg: 3650 },
      { year: 2026, month: 11, cop_per_kg: 3900 },
    ],
    confirm: true,
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 2);
  assert.equal(r.body.totals.total_cost_cop, 4230000 + 4530000);

  const written = fake._db.lot_cost_snapshots.filter((s) => s.source_kind === 'retroactive');
  assert.equal(written.length, 2);
  // Todo va como comprado: marcarlo propio le cobraría T2 encima.
  for (const w of written) {
    assert.equal(Number(w.kg_input_net_own), 0);
    assert.equal(Number(w.t2_cost_cop), 0);
    assert.ok(Number(w.kg_input_net_purchased) > 0);
    assert.match(w.notes, /Costeo retroactivo/);
  }
  // La fecha del snapshot es la de salida del bache, no la de hoy.
  const abr = written.find((w) => w.production_lot_id === 'l-abr');
  assert.equal(abr.snapshot_date, '2026-04-04');
});

test('retro: correrlo dos veces no duplica', async () => {
  const fake = fixture();
  setFake(fake);
  const rates = [{ year: 2026, month: 11, cop_per_kg: 3900 }];
  await retro(asAdmin({ rates, confirm: true }));
  const after1 = fake._db.lot_cost_snapshots.length;

  // La segunda vez ese bache ya no es candidato.
  const r2 = parseRes(await retro(asAdmin({ rates, confirm: true })));
  assert.equal(r2.status, 400);
  assert.equal(r2.body.code, 'NOTHING_TO_DO');
  assert.equal(fake._db.lot_cost_snapshots.length, after1);
});

test('retro: un bache sin kg de entrada o de salida se nombra, no se costea', async () => {
  setFake(fixture({
    production_lots: [
      { id: 'l-sin-in', bache_code: '26-X', status: 'Ready', ready_date: '2026-11-10',
        lot_kind: 'main', is_blend: false, kg_input_initial: 0, kg_dried_output: 100 },
      { id: 'l-sin-out', bache_code: '26-Y', status: 'Ready', ready_date: '2026-11-11',
        lot_kind: 'main', is_blend: false, kg_input_initial: 500, kg_dried_output: 0 },
    ],
    lot_cost_snapshots: [],
  }));
  const r = parseRes(await retro(asAdmin({})));
  assert.equal(r.body.lots.length, 0);
  assert.equal(r.body.unusable.length, 2);
  assert.match(r.body.unusable.find((u) => u.code === '26-X').reason, /sin kg de entrada/);
  assert.match(r.body.unusable.find((u) => u.code === '26-Y').reason, /sin kg secos/);
});

test('retro: valida los meses y los montos', async () => {
  setFake(fixture());
  assert.equal(parseRes(await retro(asAdmin({
    rates: [{ year: 2026, month: 13, cop_per_kg: 100 }],
  }))).body.code, 'INVALID_MONTH');
  assert.equal(parseRes(await retro(asAdmin({
    rates: [{ year: 1999, month: 4, cop_per_kg: 100 }],
  }))).body.code, 'INVALID_YEAR');
  assert.equal(parseRes(await retro(asAdmin({
    rates: [{ year: 2026, month: 4, cop_per_kg: -5 }],
  }))).body.code, 'INVALID_RATE');
});

test('retro: solo admin', async () => {
  setFake(fixture());
  for (const role of ['forest', 'finca']) {
    assert.equal(parseRes(await retro(postEvent({}, { role }))).status, 403, role);
  }
});

// ══════════════════════════════════════════════════════════════
// SEGUNDA PASADA: LAS MEZCLAS
// ══════════════════════════════════════════════════════════════
//
// Una mezcla no se costea con un promedio de materia: hereda el costo
// ponderado de sus componentes. Por eso va DESPUES de los baches
// normales, y por eso reusa el mismo camino que al salir en seco.

function blendFixture() {
  return createFakeSupabase({
    costing_parameters: [
      { id: 'p1', effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    ],
    production_lots: [
      // Dos componentes sin costear
      { id: 'l-a', bache_code: '26-A', status: 'Ready', ready_date: '2026-11-10',
        lot_kind: 'main', is_blend: false, kg_input_initial: 1000, kg_dried_output: 200 },
      { id: 'l-b', bache_code: '26-B', status: 'Ready', ready_date: '2026-11-12',
        lot_kind: 'main', is_blend: false, kg_input_initial: 500, kg_dried_output: 100 },
      // La mezcla que sale de los dos
      { id: 'l-mz', blend_code: 'MZ-2026-0004', status: 'Ready', ready_date: '2026-11-20',
        lot_kind: 'main', is_blend: true, kg_dried_output: 300 },
    ],
    lot_blend_components: [
      { blend_lot_id: 'l-mz', source_lot_id: 'l-a', kg_dried_used: 200 },
      { blend_lot_id: 'l-mz', source_lot_id: 'l-b', kg_dried_used: 100 },
    ],
    lot_cost_snapshots: [],
  });
}

test('retro: la mezcla hereda DESPUES de que sus componentes queden costeados', async () => {
  const fake = blendFixture();
  setFake(fake);
  const r = parseRes(await retro(asAdmin({
    rates: [{ year: 2026, month: 11, cop_per_kg: 3900 }],
    confirm: true,
  })));
  assert.equal(r.status, 200);
  // Los dos componentes, por el promedio de materia.
  assert.equal(r.body.created, 2);
  // Y la mezcla, heredando.
  assert.equal(r.body.blends.costed, 1);
  assert.deepEqual(r.body.blends.failed, []);

  const mz = fake._db.lot_cost_snapshots.find((s) => s.production_lot_id === 'l-mz');
  assert.ok(mz, 'la mezcla tiene que quedar costeada');
  assert.equal(mz.source_kind, 'inherited_blend');
  // 26-A: (1000x3900 + 1000x630) / 200 = 22.650 COP/kg
  // 26-B: ( 500x3900 +  500x630) / 100 = 22.650 COP/kg
  // Mezcla: 300 kg al mismo costo -> 6.795.000
  assert.equal(Number(mz.total_cost_cop), 6795000);
});

test('retro: una mezcla con un componente sin costear NO hereda a medias', async () => {
  // Costear parcialmente subestimaría la mezcla.
  const fake = blendFixture();
  setFake(fake);
  // Solo noviembre 10 tiene tarifa de materia; el componente del 12
  // queda por fuera al no cubrirlo el mes... se cubre igual, así que
  // en su lugar se saca un componente de la lista de candidatos.
  fake._db.production_lots.find((l) => l.id === 'l-b').kg_dried_output = 0;

  const r = parseRes(await retro(asAdmin({
    rates: [{ year: 2026, month: 11, cop_per_kg: 3900 }],
    confirm: true,
  })));
  assert.equal(r.body.created, 1, 'solo el componente usable');
  assert.equal(r.body.blends.costed, 0);
  assert.equal(r.body.blends.failed.length, 1);
  assert.match(r.body.blends.failed[0].reason, /no están costeados/);
  assert.match(r.body.warning, /no heredaron costo/);
});

test('retro: una mezcla ya costeada no cuenta como falla', async () => {
  const fake = blendFixture();
  fake._db.lot_cost_snapshots.push({
    id: 'sm', production_lot_id: 'l-mz', voided_at: null,
    total_cost_cop: 6795000, cost_per_kg_dried: 22650, source_kind: 'inherited_blend',
  });
  setFake(fake);
  const r = parseRes(await retro(asAdmin({
    rates: [{ year: 2026, month: 11, cop_per_kg: 3900 }],
    confirm: true,
  })));
  assert.equal(r.body.blends.costed, 0);
  assert.deepEqual(r.body.blends.failed, [], 'already_costed no es una falla');
});

test('retro: las mezclas nunca entran al plan de materia', async () => {
  // Costearlas con un promedio de materia contaría el mismo café dos
  // veces: una en el componente y otra en la mezcla.
  setFake(blendFixture());
  const r = parseRes(await retro(asAdmin({})));
  const codes = r.body.lots.map((l) => l.code);
  assert.ok(!codes.includes('MZ-2026-0004'), 'la mezcla no es candidata de materia');
  assert.deepEqual(codes.sort(), ['26-A', '26-B']);
});
