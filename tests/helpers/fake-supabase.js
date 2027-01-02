'use strict';

/**
 * Stub in-memory del cliente Supabase, cubriendo las cadenas del
 * query-builder que usan las Netlify Functions bajo test:
 *
 *   .from(t).select(cols[, {count, head}]).eq().in().is().neq()
 *           .lte().gte().lt().gt().not(col,'is',null)
 *           .order().limit().single()/.maybeSingle()
 *   .from(t).insert(rows)[.select()[.single()]]
 *   .from(t).upsert(rows, { onConflict: 'a,b' })[.select()]
 *   .from(t).update(patch).eq(...)[.select()[.single()/.maybeSingle()]]
 *   .from(t).delete().eq(...).in(...)
 *
 * Los "embeds" de PostgREST (p.ej. select('a, rel(b)')) NO se
 * resuelven: las filas del fixture deben venir ya con la forma
 * embebida (rel: {...} o rel: [...]). Los filtros con ruta punteada
 * ('production_lots.status') sí se resuelven contra esa forma.
 *
 * Extras para tests:
 *   fake._db                       — tablas en vivo para asserts
 *   fake.failOnInsert(t, message)  — simula un error de trigger en
 *                                    el próximo insert a esa tabla
 *   fake.failOnUpdate(t, message)  — idem para update
 */

const crypto = require('node:crypto');

function createFakeSupabase(tables = {}) {
  const db = {};
  for (const [name, rows] of Object.entries(tables)) {
    db[name] = rows.map((r) => ({ ...r }));
  }
  const insertFailures = new Map();   // table → message (one-shot)
  const updateFailures = new Map();

  // null/undefined nunca satisface una comparacion de rango, igual que
  // en SQL. Numeros se comparan como numeros; lo demas como texto.
  function cmp(a, b) {
    if (a == null) return NaN;
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na < nb ? -1 : na > nb ? 1 : 0;
    const sa = String(a), sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }

  function getVal(row, key) {
    if (!key.includes('.')) return row[key];
    return key.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), row);
  }

  // Columnas GENERATED de Postgres. El fake no las calculaba, así que
  // una fila recién insertada salía sin ellas y el código que las lee
  // veía null — por ejemplo snapshotBlend, que concluía que los
  // componentes no estaban costeados. Es una limitación del harness, no
  // del producto: en Postgres la base las calcula sola.
  const r2 = (n) => Math.round(Number(n) * 100) / 100;
  const r4 = (n) => Math.round(Number(n) * 10000) / 10000;
  const num = (v) => (v == null || v === '' ? 0 : Number(v));

  function withGenerated(table, row) {
    if (table === 'lot_cost_snapshots') {
      const total = r2(num(row.purchase_cost_cop) + num(row.t2_cost_cop) + num(row.t1_cost_cop));
      const dried = num(row.kg_dried_output);
      return {
        ...row,
        total_cost_cop: total,
        cost_per_kg_dried: dried > 0 ? r4(total / dried) : null,
      };
    }
    if (table === 'monthly_cost_closures') {
      const absorbed = r2(num(row.absorbed_t1_cop) + num(row.absorbed_t2_cop));
      const mandate = row.actual_mandate_cop;
      return {
        ...row,
        absorbed_total_cop: absorbed,
        mandate_difference_cop: mandate == null ? null : r2(num(mandate) - absorbed),
      };
    }
    if (table === 'cherry_receptions') {
      const price = row.price_per_kg;
      if (price == null || price === '') return row;
      return {
        ...row,
        amount_paid_cop: r2(num(row.kg_gross) * num(price) * (1 - num(row.discount_pct))),
      };
    }
    return row;
  }

  class Builder {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.op = 'select';
      this.payload = null;
      this._single = null;      // 'single' | 'maybe' | null
      this._count = null;
      this._head = false;
      this._order = [];
      this._limit = null;
      this._selectAfter = false;
    }

    select(cols, opts = {}) {
      this._selectAfter = true;
      this._cols = cols;
      if (opts.count) this._count = opts.count;
      if (opts.head) this._head = true;
      return this;
    }
    insert(rows) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, opts = {}) {
      this.op = 'upsert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      // onConflict llega como 'year,month': las columnas que hacen
      // unica la fila. Sin esto el upsert insertaria duplicados y la
      // prueba pasaria mientras la base real rechaza.
      this.conflict = String(opts.onConflict || 'id').split(',').map((c) => c.trim());
      return this;
    }
    update(patch) { this.op = 'update'; this.payload = patch; return this; }
    delete() { this.op = 'delete'; return this; }

    eq(k, v)  { this.filters.push((r) => String(getVal(r, k)) === String(v)); return this; }
    neq(k, v) { this.filters.push((r) => String(getVal(r, k)) !== String(v)); return this; }
    in(k, arr) { const set = new Set((arr || []).map(String)); this.filters.push((r) => set.has(String(getVal(r, k)))); return this; }
    is(k, v)  { this.filters.push((r) => getVal(r, k) == v); return this; }   // == para null/undefined

    // Comparadores de rango. Comparan numeros como numeros y el resto
    // como texto, que es lo que hace PostgREST con fechas ISO.
    lte(k, v) { this.filters.push((r) => cmp(getVal(r, k), v) <= 0); return this; }
    gte(k, v) { this.filters.push((r) => cmp(getVal(r, k), v) >= 0); return this; }
    lt(k, v)  { this.filters.push((r) => cmp(getVal(r, k), v) <  0); return this; }
    gt(k, v)  { this.filters.push((r) => cmp(getVal(r, k), v) >  0); return this; }

    // .not('col', 'is', null) -> la fila tiene valor en esa columna.
    not(k, op, v) {
      if (String(op) === 'is') this.filters.push((r) => !(getVal(r, k) == v));
      else this.filters.push((r) => String(getVal(r, k)) !== String(v));
      return this;
    }

    order(k, opts = {}) { this._order.push({ k, asc: opts.ascending !== false }); return this; }
    limit(n) { this._limit = n; return this; }
    single() { this._single = 'single'; return this; }
    maybeSingle() { this._single = 'maybe'; return this; }

    _rows() {
      let rows = (db[this.table] || []).filter((r) => this.filters.every((f) => f(r)));
      for (const { k, asc } of this._order) {
        rows = rows.slice().sort((a, b) => {
          const av = getVal(a, k); const bv = getVal(b, k);
          if (av == null && bv == null) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          if (av < bv) return asc ? -1 : 1;
          if (av > bv) return asc ? 1 : -1;
          return 0;
        });
      }
      if (this._limit != null) rows = rows.slice(0, this._limit);
      return rows;
    }

    _exec() {
      if (this.op === 'select') {
        const rows = proyectar(this._rows(), this._cols);
        const malas = columnasInventadas(this.table, this._cols, db[this.table]);
        if (malas.length > 0) {
          // PostgREST responde con un error, no con una columna vacia.
          // Sin esto el fake devuelve undefined y la prueba pasa
          // mientras el endpoint falla con 500 en produccion.
          return { data: null, error: {
            code: '42703',
            message: `column ${this.table}.${malas[0]} does not exist`,
          } };
        }
        if (this._head) return { data: null, error: null, count: rows.length };
        if (this._single) {
          const row = rows[0] ?? null;
          if (this._single === 'single' && !row) {
            return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
          }
          return { data: row, error: null };
        }
        return { data: rows, error: null, count: this._count ? rows.length : undefined };
      }
      if (this.op === 'insert') {
        if (insertFailures.has(this.table)) {
          const message = insertFailures.get(this.table);
          insertFailures.delete(this.table);
          return { data: null, error: { message } };
        }
        const inserted = this.payload
          .map((r) => ({ id: r.id || crypto.randomUUID(), ...r }))
          .map((r) => withGenerated(this.table, r));
        db[this.table] = (db[this.table] || []).concat(inserted);
        if (!this._selectAfter) return { data: null, error: null };
        return { data: this._single ? inserted[0] : inserted, error: null };
      }
      if (this.op === 'upsert') {
        if (insertFailures.has(this.table)) {
          const message = insertFailures.get(this.table);
          insertFailures.delete(this.table);
          return { data: null, error: { message } };
        }
        db[this.table] = db[this.table] || [];
        const out = [];
        for (const fila of this.payload) {
          const existente = db[this.table].find((r) =>
            this.conflict.every((c) => String(r[c]) === String(fila[c])));
          if (existente) {
            Object.assign(existente, fila);
            out.push(withGenerated(this.table, existente));
          } else {
            const nueva = withGenerated(this.table, { id: fila.id || crypto.randomUUID(), ...fila });
            db[this.table].push(nueva);
            out.push(nueva);
          }
        }
        if (!this._selectAfter) return { data: null, error: null };
        return { data: this._single ? out[0] : out, error: null };
      }
      if (this.op === 'update') {
        if (updateFailures.has(this.table)) {
          const message = updateFailures.get(this.table);
          updateFailures.delete(this.table);
          return { data: null, error: { message } };
        }
        const rows = this._rows();
        rows.forEach((r) => Object.assign(r, this.payload));
        if (!this._selectAfter) return { data: null, error: null };
        if (this._single) {
          const row = rows[0] ?? null;
          if (this._single === 'single' && !row) {
            return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
          }
          return { data: row, error: null };
        }
        return { data: rows, error: null };
      }
      if (this.op === 'delete') {
        const match = new Set(this._rows());
        db[this.table] = (db[this.table] || []).filter((r) => !match.has(r));
        return { data: null, error: null };
      }
      return { data: null, error: { message: `Unsupported op ${this.op}` } };
    }

    then(resolve, reject) { return Promise.resolve(this._exec()).then(resolve, reject); }
  }

  return {
    from: (t) => new Builder(t),
    _db: db,
    failOnInsert: (t, message) => insertFailures.set(t, message),
    failOnUpdate: (t, message) => updateFailures.set(t, message),
  };
}

/**
 * Las columnas de un select que NO EXISTEN en el esquema real.
 *
 * El fake devolvia undefined para una columna inexistente y la
 * prueba pasaba; PostgREST devuelve un error y el endpoint cae con
 * 500. Dos veces en dos dias se colo un nombre de columna inventado
 * hasta produccion asi.
 *
 * Se valida contra el ESQUEMA, no contra lo sembrado: una fila de
 * prueba no tiene por que traer todas sus columnas, y exigirlo
 * rompia 164 pruebas legitimas.
 *
 * schema.json sale de correr las migraciones en un Postgres de
 * verdad. Para regenerarlo: npm run schema:snapshot
 *
 * Una tabla que no este en el esquema no se valida: puede ser una
 * tabla de paso o una que la migracion todavia no creo.
 *
 * Los embeds (`rel(a, b)`) se ignoran, porque el fake no los
 * resuelve de todos modos.
 */
const ESQUEMA = require('./schema.json');

/**
 * Devuelve SOLO las columnas pedidas, como PostgREST.
 *
 * El fake devolvia la fila entera aunque el select no pidiera la
 * columna, asi que un endpoint que se OLVIDABA de pedir una columna
 * funcionaba en las pruebas y fallaba en produccion. Paso tres veces
 * en un dia; la ultima dejo sin valorar todo el cafe comprado,
 * porque purchase_cost_per_kg no se pedia y el costeo reventaba.
 *
 * Los embeds (`rel(a, b)`) se dejan pasar enteros: el fake no los
 * resuelve, se siembran ya embebidos.
 */
function proyectar(filas, cols) {
  if (!cols || cols === '*' || !Array.isArray(filas)) return filas;
  const plano = sinEmbeds(cols);
  if (plano.includes('*')) return filas;

  const pedidas = listaDeColumnas(plano);
  if (pedidas.length === 0) return filas;
  // Los nombres de los embeds: sus objetos se conservan.
  const embeds = [...String(cols).matchAll(/([A-Za-z_][\w]*)\s*(?:!\w+)?\s*\(/g)]
    .map((m) => m[1]);
  const conservar = new Set([...pedidas, ...embeds]);

  return filas.map((f) => {
    const out = {};
    for (const k of Object.keys(f)) if (conservar.has(k)) out[k] = f[k];
    return out;
  });
}

/** Quita los embeds de una lista de columnas. */
function sinEmbeds(cols) {
  let plano = String(cols);
  let antes;
  do { antes = plano; plano = plano.replace(/[A-Za-z_][\w!]*\s*\([^()]*\)/g, ''); }
  while (plano !== antes);
  return plano;
}

/** Los nombres de columna de una lista ya sin embeds. */
function listaDeColumnas(plano) {
  return plano.split(',')
    .map((c) => c.trim().split(':').pop().trim())
    .filter((c) => c && c !== '*' && /^[a-z_][a-z0-9_]*$/i.test(c));
}

function columnasInventadas(tabla, cols, _filas) {
  const conocidas = ESQUEMA[tabla];
  if (!cols || cols === '*' || !Array.isArray(conocidas)) return [];
  const pedidas = listaDeColumnas(sinEmbeds(cols));

  const set = new Set(conocidas);
  return pedidas.filter((c) => !set.has(c));
}

module.exports = { createFakeSupabase };
