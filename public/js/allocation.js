// Cuánto verde cabe en una asignación.
//
// El tope real es el MENOR de dos cosas, y los dos los vigila la base
// con triggers, sin tolerancia:
//
//   · lo que le falta al pedido        (kg_green_accepted − ya asignado)
//   · lo que le queda al bache         (verde − asignado a otros pedidos)
//
// Dos cosas rompían esto:
//
//   1. El disponible se MOSTRABA redondeado a kg enteros. Un pendiente
//      real de 668,57 se veía "669", y escribir 669 lo rechazaba la
//      base porque 669 > 668,57. El número que se muestra tiene que ser
//      el número que se puede escribir.
//   2. String() de una resta de flotantes da 668.5699999999999, que el
//      input rechaza y la base tampoco acepta.
//
// Por eso esto redondea a 2 decimales hacia ABAJO del tope: pasarse por
// un centavo de kg es un rechazo, quedarse corto no.

/** Redondeo a 2 decimales sin pasarse nunca del valor dado. */
function floor2(n) {
  return Math.floor((Number(n) + 1e-9) * 100) / 100;
}

/**
 * @param {number} orderRemaining  kg que le faltan al pedido
 * @param {number} lotRemaining    kg de verde que le quedan al bache
 * @param {number} otherAllocations kg ya puestos en las otras filas
 * @returns {number} kg exactos, con 2 decimales, listos para el input
 */
export function roomForAllocation({ orderRemaining, lotRemaining, otherAllocations = 0 }) {
  const order = Number(orderRemaining);
  const lot = Number(lotRemaining);
  const others = Number(otherAllocations) || 0;
  if (!Number.isFinite(order) || !Number.isFinite(lot)) return 0;

  const lotLeft = lot - others;
  const room = Math.min(order, lotLeft);
  if (!(room > 0)) return 0;
  return floor2(room);
}

/** Suma lo escrito en los demás inputs de un Map id → input. */
export function sumOtherInputs(inputs, exceptId) {
  let total = 0;
  for (const [id, inp] of inputs) {
    if (id === exceptId) continue;
    const v = Number(inp.value || 0);
    if (Number.isFinite(v) && v > 0) total += v;
  }
  return Math.round(total * 100) / 100;
}
