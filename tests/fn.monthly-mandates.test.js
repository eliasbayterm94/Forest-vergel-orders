'use strict';

// Carga del mandato real de varios meses de una.
//
// El mandato lo digita el operario; lo ABSORBIDO se recalcula siempre
// desde los snapshots y nunca se toma de la pantalla.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSupabase } = require('./helpers/fake-supabase');
const { loadHandler, setFake, postEvent, parseRes } = require('./helpers/fn-harness');

const save = loadHandler('monthly-mandates-save');
const asAdmin = (b) => postEvent(b, { role: 'admin' });

function fixture(extra = {}) {
  return createFakeSupabase({
    lot_cost_snapshots: [
      // Abril: absorbió 580.000
      { id: 's1', production_lot_id: 'l1', snapshot_date: '2026-04-04', voided_at: null,
        t1_cost_cop: 580000, t2_cost_cop: 0, kg_input_net_total: 1000, kg_dried_output: 200 },
      // Noviembre: absorbió 630.000 + 300.000 de T2
      { id: 's2', production_lot_id: 'l2', snapshot_date: '2026-11-28', voided_at: null,
        t1_cost_cop: 630000, t2_cost_cop: 300000, kg_input_net_total: 1000, kg_dried_output: 210 },
      // Anulado: no cuenta
      { id: 's3', production_lot_id: 'l3', snapshot_date: '2026-11-15',
        voided_at: '2026-12-01T00:00:00Z',
        t1_cost_cop: 999999, t2_cost_cop: 0, kg_input_net_total: 500, kg_dried_output: 100 },
    ],
    monthly_cost_closures: [],
    ...extra,
  });
}

test('mandatos: guarda varios meses y recalcula lo absorbido de cada uno', async () => {
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await save(asAdmin({
    months: [
      { year: 2026, month: 4,  actual_mandate_cop: 140000000 },
      { year: 2026, month: 11, actual_mandate_cop: 138500000 },
    ],
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.saved, 2);

  const abr = r.body.closures.find((c) => c.month === 4);
  assert.equal(Number(abr.absorbed_t1_cop), 580000);
  assert.equal(Number(abr.actual_mandate_cop), 140000000);

  const nov = r.body.closures.find((c) => c.month === 11);
  assert.equal(Number(nov.absorbed_t1_cop), 630000);
  assert.equal(Number(nov.absorbed_t2_cop), 300000, 'el anulado no suma');
  assert.equal(Number(nov.kg_dried_produced), 210);
});

test('mandatos: un mes en blanco se SALTA, no se borra', async () => {
  // Dejar un campo vacío por descuido no puede borrar un mandato que ya
  // estaba cargado.
  setFake(fixture());
  const r = parseRes(await save(asAdmin({
    months: [
      { year: 2026, month: 4,  actual_mandate_cop: '' },
      { year: 2026, month: 11, actual_mandate_cop: 138500000 },
    ],
  })));
  assert.equal(r.body.saved, 1);
  assert.equal(r.body.closures[0].month, 11);
});

test('mandatos: null SÍ borra, porque se pide explícitamente', async () => {
  setFake(fixture({
    monthly_cost_closures: [
      { id: 'c1', year: 2026, month: 4, actual_mandate_cop: 140000000,
        absorbed_t1_cop: 580000, absorbed_t2_cop: 0 },
    ],
  }));
  const r = parseRes(await save(asAdmin({
    months: [{ year: 2026, month: 4, actual_mandate_cop: null }],
  })));
  assert.equal(r.status, 200);
  assert.equal(r.body.closures[0].actual_mandate_cop, null);
});

test('mandatos: re-guardar un mes lo actualiza, no lo duplica', async () => {
  const fake = fixture({
    monthly_cost_closures: [
      { id: 'c1', year: 2026, month: 4, actual_mandate_cop: 100000000,
        absorbed_t1_cop: 0, absorbed_t2_cop: 0 },
    ],
  });
  setFake(fake);
  await save(asAdmin({ months: [{ year: 2026, month: 4, actual_mandate_cop: 140000000 }] }));
  assert.equal(fake._db.monthly_cost_closures.length, 1);
  assert.equal(Number(fake._db.monthly_cost_closures[0].actual_mandate_cop), 140000000);
  // Y el absorbido se recalculó, no quedó en el cero viejo.
  assert.equal(Number(fake._db.monthly_cost_closures[0].absorbed_t1_cop), 580000);
});

test('mandatos: valida TODO antes de escribir nada', async () => {
  // Una carga a medias dejaría unos meses cuadrados y otros no.
  const fake = fixture();
  setFake(fake);
  const r = parseRes(await save(asAdmin({
    months: [
      { year: 2026, month: 4,  actual_mandate_cop: 140000000 },
      { year: 2026, month: 13, actual_mandate_cop: 100000000 },
    ],
  })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'INVALID_MONTH');
  assert.equal(fake._db.monthly_cost_closures.length, 0, 'no se escribió nada');
});

test('mandatos: rechaza un mes repetido', async () => {
  setFake(fixture());
  const r = parseRes(await save(asAdmin({
    months: [
      { year: 2026, month: 4, actual_mandate_cop: 1 },
      { year: 2026, month: 4, actual_mandate_cop: 2 },
    ],
  })));
  assert.equal(r.body.code, 'DUPLICATE_MONTH');
});

test('mandatos: valida entradas vacías y montos negativos', async () => {
  setFake(fixture());
  assert.equal(parseRes(await save(asAdmin({}))).body.code, 'NO_MONTHS');
  assert.equal(parseRes(await save(asAdmin({ months: [] }))).body.code, 'NO_MONTHS');
  assert.equal(parseRes(await save(asAdmin({
    months: [{ year: 2026, month: 4, actual_mandate_cop: '' }],
  }))).body.code, 'NOTHING_TO_SAVE');
  assert.equal(parseRes(await save(asAdmin({
    months: [{ year: 2026, month: 4, actual_mandate_cop: -1 }],
  }))).body.code, 'INVALID_MANDATE');
});

test('mandatos: solo admin', async () => {
  setFake(fixture());
  for (const role of ['forest', 'finca']) {
    const r = await save(postEvent({ months: [{ year: 2026, month: 4, actual_mandate_cop: 1 }] },
      { role }));
    assert.equal(parseRes(r).status, 403, role);
  }
});
