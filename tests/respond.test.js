'use strict';

// Las respuestas HTTP compartidas.
//
// Lo que se prueba acá es lo que el USUARIO termina viendo cuando
// algo falla. Un error que llega como objeto se pinta en pantalla
// como "[object Object]": el usuario ve un fallo sin ninguna pista
// de qué pasó, y quien depura tampoco.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serverErr, forbid, badReq, ok, conflict } = require('../netlify/functions/_lib/respond');

// ── serverErr con un Error ──────────────────────────────────────
//
// Casi todo el repo llama serverErr(e) con el Error entero. Un Error
// se serializa a {} en JSON, así que el cliente recibía error:{} y
// pintaba "[object Object]".

test('serverErr(Error) manda el MENSAJE, no "[object Object]"', () => {
  const r = serverErr(new Error('la columna no existe'));
  const body = JSON.parse(r.body);
  assert.equal(r.statusCode, 500);
  assert.equal(body.error, 'la columna no existe');
  assert.notEqual(body.error, '[object Object]');
  // Lo que el cliente pinta es `error`: tiene que ser texto.
  assert.equal(typeof body.error, 'string');
});

test('serverErr con texto sigue funcionando igual', () => {
  const body = JSON.parse(serverErr('algo feo').body);
  assert.equal(body.error, 'algo feo');
  assert.equal(body.code, 'SERVER_ERROR');
});

test('serverErr sin argumentos no rompe', () => {
  assert.equal(JSON.parse(serverErr().body).error, 'Server error');
});

test('serverErr conserva el detail explícito', () => {
  const body = JSON.parse(serverErr(new Error('x'), { pista: 1 }).body);
  assert.deepEqual(body.detail, { pista: 1 });
});

// ── forbid ──────────────────────────────────────────────────────

test('forbid respeta el código que le pasan', () => {
  // Lo descartaba y siempre devolvía FORBIDDEN, así que el cliente
  // no podía distinguir un rol equivocado de cualquier otro rechazo.
  assert.equal(JSON.parse(forbid('no').body).code, 'FORBIDDEN');
  assert.equal(JSON.parse(forbid('no', 'WRONG_SOURCE_FOR_ROLE').body).code, 'WRONG_SOURCE_FOR_ROLE');
  assert.equal(forbid('no').statusCode, 403);
});

// ── el resto, para que nadie los rompa al pasar ─────────────────

test('badReq lleva código y extras', () => {
  const r = badReq('mal', 'MI_CODE', { errores: [1, 2] });
  assert.equal(r.statusCode, 400);
  const body = JSON.parse(r.body);
  assert.equal(body.code, 'MI_CODE');
  assert.deepEqual(body.errores, [1, 2]);
});

test('ok devuelve 200 con el cuerpo tal cual', () => {
  const r = ok({ a: 1 });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(r.body), { a: 1 });
});

test('conflict es 409 y lleva código', () => {
  const r = conflict('choca', 'CHOQUE');
  assert.equal(r.statusCode, 409);
  assert.equal(JSON.parse(r.body).code, 'CHOQUE');
});
