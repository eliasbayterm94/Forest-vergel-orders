'use strict';

// Valor del inventario, por etapa.
//
// Cuatro cajas encadenadas, que juntas dicen cuánta plata hay metida en
// café y dónde está parada:
//
//   sin_procesar  lo recibido que no ha entrado a un bache (el patio)
//   en_proceso    baches que todavía no salen en seco
//   terminado     baches con el costo cerrado, sin despachar
//   despachado    baches con el costo cerrado, ya entregados
//
// Lo delicado es "en proceso". El costo de un bache se CONGELA en la
// salida en seco, no antes. De lo que se conoce antes:
//
//   · el precio de compra SÍ, porque se congela al consumir la materia
//   · T1 y T2 NO: son tarifas que se resuelven al salir en seco
//
// Medido con la tarifa real (T1 630, T2 6.000): de un bache comprado se
// conoce el 85,8 % del costo antes de salir en seco; de uno mixto el
// 34,4 %; y de uno PROPIO el 0 %, porque el propio no lleva precio de
// compra. Por eso las dos cifras van separadas: presentar una
// estimación como un hecho sería peor que no mostrarla, y mostrar solo
// lo congelado dejaría la cereza propia en CERO, que es exactamente lo
// que no puede pasar.
//
// Sin doble conteo: un bache cuenta en "en proceso" solo mientras NO
// tenga costo cerrado; en cuanto lo tiene, cuenta por su snapshot. Y lo
// que un bache consumió ya salió del patio, porque el disponible del
// patio descuenta los consumos.

const round2 = (n) => Math.round(n * 100) / 100;

/** true cuando el valor crudo es un número usable (Number(null) es 0). */
function hasNum(v) {
  return v != null && v !== '' && Number.isFinite(Number(v));
}

function emptyBucket() {
  return { kg: 0, frozen_cop: 0, estimated_cop: 0, total_cop: 0, count: 0, items: [] };
}

function addTo(bucket, item) {
  bucket.kg = round2(bucket.kg + (Number(item.kg) || 0));
  bucket.frozen_cop = round2(bucket.frozen_cop + (Number(item.frozen_cop) || 0));
  bucket.estimated_cop = round2(bucket.estimated_cop + (Number(item.estimated_cop) || 0));
  bucket.total_cop = round2(bucket.total_cop + (Number(item.total_cop) || 0));
  bucket.count += 1;
  bucket.items.push(item);
  return bucket;
}

/**
 * @param {object[]} yardIdentified  filas identificadas del patio (con kg_available y cost_per_kg)
 * @param {object[]} yardOwn         filas propias del patio
 * @param {object[]} yardPools       pools con kg_available y cost_per_kg
 * @param {object[]} inProcess       { code, status, kg, frozen_cop, estimated_cop, uncostable }
 * @param {object[]} closed          { code, kg, total_cop, shipped, shipment_code }
 * @param {object[]} unclosed        baches terminados SIN costo cerrado
 */
function computeInventoryValue({
  yardIdentified = [], yardOwn = [], yardPools = [],
  inProcess = [], closed = [], unclosed = [],
} = {}) {
  // ── Sin procesar: el patio ─────────────────────────────────────────
  // Su valor se conoce entero: el precio está congelado en la recepción
  // y el promedio del pool es un hecho. La cereza PROPIA en patio es la
  // excepción — no lleva precio, la paga T2 al salir en seco —, así que
  // va aparte y no se le inventa un valor.
  const sinProcesar = emptyBucket();
  for (const r of yardIdentified) {
    const kg = Number(r.kg_available) || 0;
    if (kg <= 0) continue;
    const perKg = hasNum(r.cost_per_kg) ? Number(r.cost_per_kg) : 0;
    addTo(sinProcesar, {
      kind: 'reception', code: r.reception_code, kg: round2(kg),
      cost_per_kg: perKg, frozen_cop: round2(kg * perKg), estimated_cop: 0,
      total_cop: round2(kg * perKg),
    });
  }
  for (const p of yardPools) {
    const kg = Number(p.kg_available) || 0;
    if (kg <= 0) continue;
    const perKg = hasNum(p.cost_per_kg) ? Number(p.cost_per_kg) : 0;
    addTo(sinProcesar, {
      kind: 'pool', code: p.pool_key, kg: round2(kg),
      cost_per_kg: perKg, frozen_cop: round2(kg * perKg), estimated_cop: 0,
      total_cop: round2(kg * perKg),
    });
  }

  // Café propio en patio: sin precio por diseño. Se reporta en kg para
  // que no desaparezca, pero no suma pesos — no hay pesos que sumar
  // hasta que T2 se aplique en la salida en seco.
  const ownInYard = {
    kg: round2(yardOwn.reduce((t, r) => t + Math.max(0, Number(r.kg_available) || 0), 0)),
    count: yardOwn.filter((r) => (Number(r.kg_available) || 0) > 0).length,
  };

  // ── En proceso ─────────────────────────────────────────────────────
  // Los KG son un hecho fisico y se cuentan siempre; lo que no se
  // puede saber sin materia registrada es la PLATA. Dejarlos fuera
  // hacia que la pantalla dijera 131 kg en proceso cuando en planta
  // habia cincuenta toneladas.
  const enProceso = emptyBucket();
  const uncostable = [];
  let kgSinValorar = 0;
  for (const l of inProcess) {
    const kg = round2(Number(l.kg) || 0);
    // Los kg que el costo SI cubre. Un bache puede tener materia
    // declarada por MENOS de lo que entro: el costo solo alcanza
    // para esa parte, y el resto queda sin valorar aunque el bache
    // si se pueda costear.
    const valorado = l.uncostable ? 0 : round2(Number(l.kg_valorado ?? l.kg) || 0);
    kgSinValorar += Math.max(0, kg - valorado);

    if (l.uncostable) uncostable.push(l);
    addTo(enProceso, {
      kind: 'lot', code: l.code, status: l.status, kg,
      kg_valorado: valorado,
      frozen_cop: l.uncostable ? 0 : round2(Number(l.frozen_cop) || 0),
      estimated_cop: l.uncostable ? 0 : round2(Number(l.estimated_cop) || 0),
      total_cop: l.uncostable
        ? 0
        : round2((Number(l.frozen_cop) || 0) + (Number(l.estimated_cop) || 0)),
      sin_valorar: l.uncostable || valorado < kg - 0.01,
    });
  }
  enProceso.kg_sin_valorar = round2(kgSinValorar);

  // ── Terminado y despachado ─────────────────────────────────────────
  // Con el costo cerrado: todo congelado, nada estimado.
  const terminado = emptyBucket();
  const despachado = emptyBucket();
  // Un bache en CERO no tiene nada en bodega: su cafe se fue entero a
  // una mezcla. Listarlo en "terminado sin despachar" es ruido —
  // decenas de filas en cero entre las que si tienen cafe. Se cuentan
  // aparte, porque para el balance de masas importa a donde se fueron.
  const vaciados = { baches: 0, kg_a_mezclas: 0 };
  for (const l of closed) {
    const kg = round2(Number(l.kg) || 0);
    if (!l.shipped && kg <= 0) {
      vaciados.baches += 1;
      vaciados.kg_a_mezclas = round2(vaciados.kg_a_mezclas + (Number(l.kg_mezclado) || 0));
      continue;
    }
    // Se reparte por KG, no por una bandera de sí/no. Un bache que
    // despachó 40 de 100 kg tiene 60 en bodega: mandarlo entero al
    // balde de despachado los borraba del inventario Y los reportaba
    // como vendidos. Eran trece toneladas.
    if (kg > 0) {
      addTo(terminado, {
        kind: 'lot', code: l.code, kg,
        frozen_cop: round2(Number(l.total_cop) || 0), estimated_cop: 0,
        total_cop: round2(Number(l.total_cop) || 0),
        shipment_code: l.shipment_code || null,
      });
    }
    const salio = round2(Number(l.kg_despachado) || 0);
    if (salio > 0) {
      addTo(despachado, {
        kind: 'lot', code: l.code, kg: salio,
        frozen_cop: round2(Number(l.costo_despachado_cop) || 0), estimated_cop: 0,
        total_cop: round2(Number(l.costo_despachado_cop) || 0),
        shipment_code: l.shipment_code || null,
      });
    }
  }
  // Los terminados SIN costo cerrado: mismo criterio. El cafe esta
  // en bodega aunque todavia no se sepa cuanto costo.
  for (const l of unclosed) {
    if (!l.shipped && round2(Number(l.kg) || 0) <= 0) {
      vaciados.baches += 1;
      vaciados.kg_a_mezclas = round2(vaciados.kg_a_mezclas + (Number(l.kg_mezclado) || 0));
      continue;
    }
    const kgU = round2(Number(l.kg) || 0);
    const salioU = round2(Number(l.kg_despachado) || 0);
    if (kgU > 0) {
      addTo(terminado, { kind: 'lot', code: l.code, kg: kgU,
        frozen_cop: 0, estimated_cop: 0, total_cop: 0, sin_valorar: true });
    }
    if (salioU > 0) {
      addTo(despachado, { kind: 'lot', code: l.code, kg: salioU,
        frozen_cop: 0, estimated_cop: 0, total_cop: 0, sin_valorar: true });
    }
  }
  terminado.kg_sin_valorar = round2(unclosed
    .reduce((t, l) => t + (Number(l.kg) || 0), 0));
  despachado.kg_sin_valorar = round2(unclosed
    .reduce((t, l) => t + (Number(l.kg_despachado) || 0), 0));

  // El inventario es lo que todavía está en la casa. Lo despachado ya
  // salió: es costo de ventas, no inventario, y sumarlo daría una cifra
  // que no es ni una cosa ni la otra.
  const inventory_cop = round2(
    sinProcesar.total_cop + enProceso.total_cop + terminado.total_cop,
  );
  const inventory_frozen_cop = round2(
    sinProcesar.frozen_cop + enProceso.frozen_cop + terminado.frozen_cop,
  );
  const inventory_estimated_cop = round2(
    sinProcesar.estimated_cop + enProceso.estimated_cop + terminado.estimated_cop,
  );

  const alerts = [];
  if (ownInYard.kg > 0) {
    alerts.push({
      kind: 'own_in_yard',
      message: `${ownInYard.kg} kg de café propio sin procesar no suman pesos: el propio no lleva `
             + 'precio de compra, lo cobra la tarifa T2 al salir en seco.',
    });
  }
  if (uncostable.length > 0) {
    alerts.push({
      kind: 'uncostable_in_process',
      // Cada uno con SU motivo: decir "no tienen materia registrada"
      // de todos escondia que el problema era otro.
      message: `${uncostable.length} bache(s) en proceso no se pueden valorar: `
             + uncostable.map((l) => `${l.code} (${l.motivo || 'sin materia registrada'})`).join(', ')
             + '. Sus kg SI cuentan en el inventario; su valor no.',
    });
  }
  if (unclosed.length > 0) {
    alerts.push({
      kind: 'finished_uncosted',
      message: `${unclosed.length} bache(s) terminados no tienen el costo cerrado, así que no suman: `
             + `${unclosed.map((l) => l.code).join(', ')}. Suele faltar la tarifa o la materia. `
             + 'Sus kg SI cuentan en el inventario; su valor no.',
    });
  }
  if (enProceso.estimated_cop > 0) {
    const pct = enProceso.total_cop > 0
      ? round2((enProceso.estimated_cop / enProceso.total_cop) * 100) : 0;
    alerts.push({
      kind: 'estimated_share',
      message: `El ${pct}% del valor en proceso es ESTIMADO a la tarifa vigente (T1 y T2 se `
             + 'resuelven al salir en seco). Puede cambiar si se crea una versión nueva antes.',
    });
  }

  return {
    sin_procesar: sinProcesar,
    en_proceso: enProceso,
    terminado,
    despachado,
    own_in_yard: ownInYard,
    // Los que quedaron en cero porque su cafe paso entero a mezclas.
    // No se listan, pero se cuentan: el cafe no desaparecio.
    vaciados_en_mezclas: vaciados,
    uncostable_in_process: uncostable,
    finished_uncosted: unclosed,
    totals: {
      inventory_cop,
      inventory_frozen_cop,
      inventory_estimated_cop,
      // Lo despachado aparte: es costo de ventas, no inventario.
      cost_of_sales_cop: despachado.total_cop,
      inventory_kg: round2(sinProcesar.kg + enProceso.kg + terminado.kg),
    },
    alerts,
  };
}

module.exports = { computeInventoryValue };
