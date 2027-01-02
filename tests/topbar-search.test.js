'use strict';

// El buscador de arriba: lo único que navega en toda la app.
//
// Mandaba a la LISTA donde vive lo elegido —producción, despachos,
// tablero— según el estado, y dejaba un aviso que decía que estaba
// buscándolo. Elegir no era abrir: era ir a la pantalla correcta y
// después encontrarlo uno mismo entre cientos de filas. El id venía
// en la respuesta desde siempre; nadie lo usaba.
//
// Estas pruebas hacen clic de verdad y miran a dónde quedó la URL.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const path = require('node:path');

const RES = {
  q: '26-738',
  orders:    [{ id: 'o-1', code: 'FV-2026-0042', status: 'InProduction',
                client_name: 'Tim', kg_green_required: 100 }],
  lots:      [{ id: 'l 1/#', code: '26-621 Exp #1', status: 'Drying', process_type: 'Natural' }],
  shipments: [{ id: 's-1', code: 'DSP-2026-0012', date: '2026-12-20' }],
};

const url = (p) => new URL(`../public/js/${p}`, `file://${__filename}`).href;

/** Monta el buscador con esa sesión y le escribe una búsqueda. */
async function buscador(role) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.HTMLElement = dom.window.HTMLElement;
  global.Node = dom.window.Node;
  global.CustomEvent = dom.window.CustomEvent;
  global.Event = dom.window.Event;
  global.localStorage = dom.window.localStorage;
  global.location = dom.window.location;
  global.history = dom.window.history;
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
  global.fetch = async (u) => ({
    ok: true, status: 200,
    json: async () => (/\/me\b/.test(String(u)) ? { role, username: 'x' } : RES),
    headers: { get: () => 'application/json' },
  });

  const { loadSession } = await import(url('auth.js'));
  await loadSession();
  const { defineRoute } = await import(url('router.js'));
  // Las mismas rutas y roles que define main.js para los detalles.
  defineRoute('/pedido',          { roles: ['forest', 'finca', 'admin'], view: () => null });
  defineRoute('/finca/bache',     { roles: ['finca', 'admin'], view: () => null });
  defineRoute('/finca/despachos', { roles: ['finca', 'admin'], view: () => null });

  const { topbarSearch } = await import(url('ui/topbar-search.js'));
  const nodo = topbarSearch();
  dom.window.document.body.appendChild(nodo);

  const input = nodo.querySelector('input');
  input.value = '26-738';
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 350));   // el rebote del buscador

  return {
    dom,
    filas: [...nodo.querySelectorAll('.topbar-search-row')],
    hash: () => dom.window.location.hash,
  };
}

test('elegir un bache abre ESE bache, no la pantalla de producción', async () => {
  const b = await buscador('admin');
  const fila = b.filas.find((f) => /26-621/.test(f.textContent));
  assert.ok(fila, 'el bache aparece entre los resultados');
  fila.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(b.hash(), /^#\/finca\/bache\?id=/, `quedó en ${b.hash()}`);
  assert.doesNotMatch(b.hash(), /finca\/lots/, 'ya no manda a producción');
});

test('el id viaja codificado: hay códigos con espacios y almohadilla', async () => {
  // "26-621 Exp #1" existe de verdad. Sin codificar, el # corta la
  // URL y el id llega vacío.
  const b = await buscador('admin');
  b.filas.find((f) => /26-621/.test(f.textContent)).click();
  await new Promise((r) => setTimeout(r, 10));
  const id = new URLSearchParams(b.hash().split('?')[1]).get('id');
  assert.equal(id, 'l 1/#', 'el id llega entero');
});

test('elegir un pedido abre ESE pedido', async () => {
  const b = await buscador('admin');
  b.filas.find((f) => /FV-2026-0042/.test(f.textContent)).click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(b.hash(), /^#\/pedido\?id=o-1$/, `quedó en ${b.hash()}`);
});

test('elegir un despacho lo enfoca en su tarjeta', async () => {
  const b = await buscador('admin');
  b.filas.find((f) => /DSP-2026-0012/.test(f.textContent)).click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(b.hash(), /^#\/finca\/despachos\?focus=s-1$/, `quedó en ${b.hash()}`);
});

test('un rol que no alcanza el detalle NO se mueve de donde está', async () => {
  // Mandarlo a la pantalla de "sin acceso" le hace perder lo que
  // estaba viendo y no le explica nada.
  const b = await buscador('forest');
  b.dom.window.location.hash = '#/forest/dashboard';
  await new Promise((r) => setTimeout(r, 10));

  b.filas.find((f) => /26-621/.test(f.textContent)).click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.hash(), '#/forest/dashboard', 'se quedó donde estaba');
});

test('forest SÍ puede abrir un pedido: su rol alcanza esa ruta', async () => {
  const b = await buscador('forest');
  b.filas.find((f) => /FV-2026-0042/.test(f.textContent)).click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(b.hash(), /^#\/pedido\?id=o-1$/);
});

test('canReach: una ruta inexistente o sin sesión no se alcanza', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  global.window = dom.window; global.document = dom.window.document;
  global.location = dom.window.location; global.history = dom.window.history;
  global.localStorage = dom.window.localStorage;
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
  const { defineRoute, canReach } = await import(url('router.js'));
  defineRoute('/x/solo-finca', { roles: ['finca', 'admin'], view: () => null });
  defineRoute('/x/libre',      { roles: null, view: () => null });

  assert.equal(canReach('/x/solo-finca?id=abc', 'finca'), true, 'con query igual funciona');
  assert.equal(canReach('/x/solo-finca', 'forest'), false);
  assert.equal(canReach('/x/libre', undefined), true, 'sin roles, cualquiera');
  assert.equal(canReach('/x/no-existe', 'admin'), false);
  assert.equal(canReach('/x/solo-finca', undefined), false, 'sin sesión, no');
});
