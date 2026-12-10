// Encontrar el pedido al que va un bache.
//
// Antes había que elegir la referencia ANTES de ver cualquier pedido: sin
// referencia la lista no mostraba nada. Pero la base permite lo
// contrario desde la migración 0023 ("lazy specialization"): un bache sin
// referencia ADOPTA la del primer pedido al que se le asigna algo. La
// pantalla nunca expuso esa capacidad.
//
// Así que la lista puede mostrar todos los pedidos del proceso elegido y
// dejar buscar entre ellos. Lo que no se puede es mezclar referencias en
// un mismo bache: en cuanto una fila tiene kg, el bache queda
// especializado y las demás referencias dejan de aplicar. El trigger las
// rechazaría; es mejor que la pantalla lo diga antes.
//
// El proceso NO se adopta: tiene que coincidir siempre.

/** Normaliza para buscar sin acentos ni mayúsculas. */
function norm(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Filtra pedidos por código, nombre de referencia o cliente.
 * Varias palabras = todas tienen que aparecer, en cualquier campo.
 */
export function filterOrders(orders, query) {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...(orders || [])];
  return (orders || []).filter((o) => {
    const haystack = `${norm(o.order_code)} ${norm(o.reference_name)} ${norm(o.client_name)}`;
    return terms.every((t) => haystack.includes(t));
  });
}

/**
 * La referencia a la que ya quedó comprometido el bache, si alguna.
 *
 * `lotReferenceId` es la que el bache ya tiene (elegida en el formulario
 * o adoptada antes). `allocations` es un Map de order_id → kg escritos:
 * la primera fila con kg especializa el bache.
 */
export function effectiveReferenceId({ lotReferenceId = null, orders = [], allocations = null }) {
  if (lotReferenceId) return lotReferenceId;
  if (!allocations) return null;
  for (const [orderId, kg] of allocations) {
    if (!(Number(kg) > 0)) continue;
    const o = (orders || []).find((x) => x.id === orderId);
    if (o && o.reference_id) return o.reference_id;
  }
  return null;
}

/**
 * Si un pedido se puede asignar, y por qué no.
 *
 * @returns {{assignable: boolean, reason: string|null}}
 */
export function orderAssignability(order, { effectiveRefId, effectiveRefName }) {
  if (!order) return { assignable: false, reason: 'Pedido inválido' };
  if (!effectiveRefId) return { assignable: true, reason: null };
  if (order.reference_id === effectiveRefId) return { assignable: true, reason: null };
  return {
    assignable: false,
    // El motivo, no solo el bloqueo: si no se dice, la pregunta es por
    // qué no sale el pedido.
    reason: effectiveRefName
      ? `Este bache ya es ${effectiveRefName}`
      : 'Este bache ya quedó en otra referencia',
  };
}
