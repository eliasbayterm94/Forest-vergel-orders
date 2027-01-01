'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { ok, badReq, serverErr, methodNotAllowed, parseJson } = require('./_lib/respond');
const { validarFila, parcialesDe, guardarFila, hoyISO } = require('./_lib/qualityScores');

/**
 * POST /lot-quality-bulk-save  (finca, forest, admin)
 *
 * Body: { scores: [ { production_lot_id, lot_partial_id?, source,
 *                     score, cupped_on?, notes? }, ... ] }
 *
 * Cargar de a uno una cosecha entera no es viable: la hoja del
 * laboratorio trae decenas de lotes por tanda.
 *
 * SE VALIDA TODO ANTES DE GUARDAR NADA. Con 40 filas y un dedazo en
 * la tercera, guardar las dos primeras y frenar deja al usuario sin
 * saber qué quedó: tendría que revisar fila por fila. Así el error
 * vuelve con las filas marcadas, él corrige y reenvía, y nada quedó
 * a medias.
 */
const MAX_FILAS = 200;

exports.handler = requireAuth(['finca', 'forest', 'admin'], async (event, _ctx, session) => {
  if (event.httpMethod !== 'POST') return methodNotAllowed(['POST']);
  let body;
  try { body = parseJson(event); } catch (e) { return badReq(e.message, e.code); }

  const filas = Array.isArray(body.scores) ? body.scores : null;
  if (!filas) return badReq('scores debe ser una lista', 'SCORES_REQUIRED');
  if (filas.length === 0) return badReq('no hay nada que guardar', 'SCORES_EMPTY');
  if (filas.length > MAX_FILAS) {
    return badReq(`máximo ${MAX_FILAS} puntajes por tanda`, 'TOO_MANY');
  }

  const role = session && session.role;
  const actor = (session && (session.username || session.role)) || null;
  const hoy = hoyISO();

  // ── 1. Validar TODO ────────────────────────────────────────
  const errores = [];
  const listas = [];
  for (let i = 0; i < filas.length; i += 1) {
    const v = validarFila(filas[i], { role, hoy });
    if (!v.ok) errores.push({ indice: i, code: v.code, error: v.error,
                              production_lot_id: filas[i] && filas[i].production_lot_id });
    else listas.push({ indice: i, row: v.row });
  }

  // Dos filas para el mismo bache y la misma fuente se pisarían
  // entre sí, y el usuario no sabría cuál quedó.
  const vistas = new Map();
  for (const { indice, row } of listas) {
    const clave = `${row.production_lot_id}|${row.lot_partial_id || ''}|${row.source}`;
    if (vistas.has(clave)) {
      errores.push({ indice, code: 'DUPLICATE_ROW',
                     error: `repetido: ya hay otra fila para ese bache y fuente (fila ${vistas.get(clave) + 1})`,
                     production_lot_id: row.production_lot_id });
    } else vistas.set(clave, indice);
  }

  if (errores.length > 0) {
    return badReq(
      `${errores.length} ${errores.length === 1 ? 'fila tiene' : 'filas tienen'} un problema. No se guardó nada.`,
      'VALIDATION_FAILED', { errores });
  }

  try {
    const sb = getSupabase();

    // ── 2. Los parciales tienen que ser del bache que dicen ──
    const conParcial = listas.filter((x) => x.row.lot_partial_id);
    if (conParcial.length > 0) {
      const mapa = await parcialesDe(sb, conParcial.map((x) => x.row.lot_partial_id));
      const malos = [];
      for (const { indice, row } of conParcial) {
        if (!mapa.has(row.lot_partial_id)) {
          malos.push({ indice, code: 'PARTIAL_NOT_FOUND', error: 'el parcial no existe' });
        } else if (mapa.get(row.lot_partial_id) !== row.production_lot_id) {
          malos.push({ indice, code: 'PARTIAL_WRONG_LOT', error: 'ese parcial es de otro bache' });
        }
      }
      if (malos.length > 0) {
        return badReq(`${malos.length} ${malos.length === 1 ? 'parcial no corresponde' : 'parciales no corresponden'} a su bache. No se guardó nada.`,
          'VALIDATION_FAILED', { errores: malos });
      }
    }

    // ── 3. Guardar ──
    const guardados = [];
    const fallidos = [];
    let tableMissing = false;
    for (const { indice, row } of listas) {
      try {
        const r = await guardarFila(sb, row, actor);
        if (r.table_missing) { tableMissing = true; break; }
        guardados.push({ indice, production_lot_id: row.production_lot_id,
                         score: r.score.score, creado: r.creado });
      } catch (e) {
        // La base se cayó a mitad: se dice exactamente qué quedó, no
        // se finge que no pasó nada.
        fallidos.push({ indice, production_lot_id: row.production_lot_id, error: e.message });
      }
    }
    if (tableMissing) return ok({ table_missing: true });

    return ok({
      guardados: guardados.length,
      creados: guardados.filter((g) => g.creado).length,
      actualizados: guardados.filter((g) => !g.creado).length,
      fallidos,
      detalle: guardados,
    });
  } catch (e) {
    return serverErr(e);
  }
});
