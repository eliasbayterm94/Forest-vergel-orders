'use strict';

const { requireAuth } = require('./_lib/auth');
const { getSupabase } = require('./_lib/supabase');
const { listReceptions, listAllDraws, listPoolKeys, getPoolState, isMissingTable } = require('./_lib/costingData');
const { computeYard } = require('./_lib/yard');
const { ok, serverErr, methodNotAllowed } = require('./_lib/respond');

/**
 * GET /yard-list  (finca, admin, forest)
 *
 * "Cereza por procesar": lo recibido que todavía no se mandó a
 * procesar, en tres cajas que no se mezclan porque cada una se costea
 * distinto (pool / identificada / propia), más el balance de masas.
 *
 * Todo derivado: no hay tabla de inventario. El disponible es
 * kg de café − flotes − lo ya consumido, y el saldo del balance sale de
 * la resta, no de sumar los disponibles, para que un sobregiro arrastre
 * el total en vez de quedar escondido.
 *
 * Solo lectura. Tolera que falten las tablas de costeo: devuelve un
 * patio vacío en vez de romper la pantalla.
 */
exports.handler = requireAuth(['finca', 'admin', 'forest'], async (event) => {
  if (event.httpMethod !== 'GET') return methodNotAllowed(['GET']);

  const sb = getSupabase();

  try {
    const { receptions, table_missing } = await listReceptions(sb, {});
    if (table_missing) {
      return ok({ table_missing: true, ...computeYard({}) });
    }

    const { draws } = await listAllDraws(sb);

    const keys = await listPoolKeys(sb);
    const pools = [];
    for (const key of keys) {
      const state = await getPoolState(sb, key);
      delete state.timeline;
      pools.push(state);
    }

    // Solo para poner el nombre en la fila. Si falla, se muestra sin
    // nombre antes que no mostrar el patio.
    let suppliers = [];
    const { data: sups, error: supErr } = await sb.from('suppliers').select('id, name');
    if (!supErr) suppliers = sups || [];
    else if (!isMissingTable(supErr)) return serverErr('Failed to load suppliers', supErr.message);

    const yard = computeYard({ receptions, draws, pools, suppliers, now: Date.now() });
    return ok({ table_missing: false, ...yard });
  } catch (e) {
    return serverErr('Failed to load yard', e.message);
  }
});
