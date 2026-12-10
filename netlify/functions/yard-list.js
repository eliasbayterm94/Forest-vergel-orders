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

    // Los últimos envíos, para poder deshacer uno sin salir de acá: la
    // selección múltiple multiplica las oportunidades de mandar algo
    // por error, y el error se ve justo después de cometerlo.
    const recent = [...draws]
      .sort((a, b) => String(b.drawn_at || '').localeCompare(String(a.drawn_at || '')))
      .slice(0, 25);
    const lotIds = [...new Set(recent.map((d) => d.production_lot_id).filter(Boolean))];
    const lotCode = new Map();
    if (lotIds.length > 0) {
      const { data: lots } = await sb
        .from('production_lots').select('id, bache_code, lot_code').in('id', lotIds);
      for (const l of lots || []) lotCode.set(l.id, l.bache_code || l.lot_code);
    }
    const recByCode = new Map(receptions.map((r) => [r.id, r.reception_code]));

    const recent_draws = recent.map((d) => ({
      id: d.id,
      production_lot_id: d.production_lot_id,
      lot_code: lotCode.get(d.production_lot_id) || null,
      origin: d.reception_id ? (recByCode.get(d.reception_id) || 'recepción')
            : d.pool_key ? `pool ${d.pool_key}`
            : d.cost_basis === 'own' ? 'propio' : 'subproducto',
      kg: Math.round((Number(d.kg) || 0) * 100) / 100,
      entry_stage: d.entry_stage,
      cost_basis: d.cost_basis,
      drawn_at: d.drawn_at,
    }));

    return ok({ table_missing: false, ...yard, recent_draws });
  } catch (e) {
    return serverErr('Failed to load yard', e.message);
  }
});
