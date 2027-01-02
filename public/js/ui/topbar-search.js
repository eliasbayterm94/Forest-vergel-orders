// Search widget que va al topbar: input + dropdown con resultados de
// pedidos, baches y despachos. Click en un resultado navega a la vista
// correspondiente.

import { el } from './el.js';
import { api } from '../api.js';
import { fmtKg, fmtDate, statusLabel } from './format.js';
import { navigate, canReach } from '../router.js';
import { getSession } from '../auth.js';
import { toast } from './toast.js';

const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;

export function topbarSearch() {
  const input = el('input', {
    type: 'search',
    placeholder: 'Buscar pedido, bache, despacho…',
    class: 'topbar-search-input',
    autocomplete: 'off', spellcheck: 'false',
  });

  const dropdown = el('div', { class: 'topbar-search-dropdown', hidden: 'true' });
  let activeRequest = 0;
  let debounce = null;

  function hide() {
    dropdown.setAttribute('hidden', 'true');
    dropdown.innerHTML = '';
  }
  function show() {
    dropdown.removeAttribute('hidden');
  }

  function renderResults(results) {
    dropdown.innerHTML = '';
    const { orders = [], lots = [], shipments = [] } = results;
    const total = orders.length + lots.length + shipments.length;
    if (total === 0) {
      dropdown.append(el('div', { class: 'topbar-search-empty', text: 'Sin resultados' }));
      return;
    }
    if (orders.length > 0) {
      dropdown.append(groupHeader('Pedidos'));
      for (const o of orders) dropdown.append(orderRow(o));
    }
    if (lots.length > 0) {
      dropdown.append(groupHeader('Baches'));
      for (const l of lots) dropdown.append(lotRow(l));
    }
    if (shipments.length > 0) {
      dropdown.append(groupHeader('Despachos'));
      for (const s of shipments) dropdown.append(shipmentRow(s));
    }
  }

  function groupHeader(text) {
    return el('div', { class: 'topbar-search-group', text });
  }

  function orderRow(o) {
    const subParts = [
      o.reference_name || '—',
      o.client_name || null,
      o.contract_code ? `· ${o.contract_code}` : null,
    ].filter(Boolean).join(' ');
    return rowEl({
      code: o.code,
      title: subParts,
      meta: [
        statusLabel(o.status),
        o.kg_green_accepted != null ? fmtKg(o.kg_green_accepted) + ' verde' : null,
        o.max_delivery_date ? `Entrega ${fmtDate(o.max_delivery_date)}` : null,
      ].filter(Boolean).join(' · '),
      onClick: () => goToOrder(o),
    });
  }
  function lotRow(l) {
    return rowEl({
      code: l.code,
      title: `${l.reference_name || '—'} · ${l.process_type || ''}`,
      meta: [
        statusLabel(l.status),
        l.kg_green != null ? fmtKg(l.kg_green) + ' verde' : null,
        l.lot_code !== l.code ? l.lot_code : null,
      ].filter(Boolean).join(' · '),
      onClick: () => goToLot(l),
    });
  }
  function shipmentRow(s) {
    return rowEl({
      code: s.code,
      title: 'Despacho',
      meta: fmtDate(s.shipment_date),
      onClick: () => goToShipment(s),
    });
  }

  function rowEl({ code, title, meta, onClick }) {
    return el('button', {
      type: 'button',
      class: 'topbar-search-row',
      onClick,
    }, [
      el('div', { class: 'topbar-search-row-main' }, [
        el('span', { class: 'topbar-search-code', text: code }),
        el('span', { class: 'topbar-search-title', text: title }),
      ]),
      el('div', { class: 'topbar-search-meta', text: meta }),
    ]);
  }

  /**
   * Abre LO QUE SE ELIGIO, no la pantalla donde vive.
   *
   * Antes esto mandaba a la lista —produccion, despachos, tablero—
   * segun el estado, y dejaba un aviso que decia "Buscando bache X".
   * Buscar no era buscar: era adivinar a que pantalla ir y despues
   * encontrarlo uno mismo entre cientos de filas.
   *
   * Si el rol no alcanza el detalle, NO se navega: mandar a alguien a
   * la pantalla de "sin acceso" le hace perder lo que estaba viendo.
   */
  function abrir(ruta, que) {
    closeAndClear();
    if (!canReach(ruta, (getSession() || {}).role)) {
      toast(`Tu rol no puede abrir el detalle de ${que}.`, 'warn', 5000);
      return;
    }
    navigate(ruta);
  }
  function goToOrder(o)    { abrir(`/pedido?id=${encodeURIComponent(o.id)}`, `${o.code}`); }
  function goToLot(l)      { abrir(`/finca/bache?id=${encodeURIComponent(l.id)}`, `${l.code}`); }
  function goToShipment(s) { abrir(`/finca/despachos?focus=${encodeURIComponent(s.id)}`, `${s.code}`); }
  function closeAndClear() {
    input.value = '';
    hide();
  }

  async function runSearch(q) {
    const myReq = ++activeRequest;
    try {
      const r = await api.search(q, 5);
      if (myReq !== activeRequest) return;  // resultado obsoleto
      renderResults(r);
      show();
    } catch (e) {
      if (myReq !== activeRequest) return;
      dropdown.innerHTML = '';
      dropdown.append(el('div', {
        class: 'topbar-search-empty',
        style: 'color:var(--crit);',
        text: e.message || 'Error de búsqueda',
      }));
      show();
    }
  }

  input.addEventListener('input', () => {
    const q = input.value.trim();
    if (debounce) clearTimeout(debounce);
    if (q.length < MIN_CHARS) { hide(); return; }
    debounce = setTimeout(() => runSearch(q), DEBOUNCE_MS);
  });

  input.addEventListener('focus', () => {
    if (input.value.trim().length >= MIN_CHARS && dropdown.children.length > 0) show();
  });

  // Cerrar al click fuera
  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) hide();
  });

  // Esc cierra
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      input.value = '';
      hide();
      input.blur();
    }
  });

  const wrap = el('div', { class: 'topbar-search' }, [input, dropdown]);
  return wrap;
}
