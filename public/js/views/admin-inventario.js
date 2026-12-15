// Valor del inventario, por etapa.
//
// Cuánta plata hay metida en café y dónde está parada: sin procesar →
// en proceso → terminado → despachado. Las tres primeras son
// inventario; lo despachado ya salió de la casa y es costo de ventas,
// así que va aparte y NO suma al inventario.
//
// Lo congelado y lo estimado van en columnas distintas a propósito. El
// costo de un bache se congela en la salida en seco: antes de eso el
// precio de compra sí está fijo (se congela al consumir la materia),
// pero T1 y T2 todavía no. De un bache propio en proceso se conoce el
// 0 % del costo, así que mezclar las dos cifras presentaría una
// estimación como un hecho.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2 } from '../ui/format.js';

const NF = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const cop = (n) => (n == null ? '—' : `$ ${NF.format(Math.round(Number(n)))}`);

const STAGES = [
  { key: 'sin_procesar', label: 'Sin procesar',
    hint: 'Recibido que no ha entrado a un bache. Su valor está entero: el precio quedó fijo en la recepción.' },
  { key: 'en_proceso', label: 'En proceso',
    hint: 'Baches que todavía no salen en seco. La compra está congelada; T1 y T2 son estimación.' },
  { key: 'terminado', label: 'Terminado sin despachar',
    hint: 'Costo cerrado al salir en seco. Todo congelado.' },
];

export async function adminInventarioView() {
  const data = await api.inventoryValue({}).catch((e) => ({ _error: e.message }));
  const root = el('div', {});

  if (data && data._error) {
    root.append(el('div', { class: 'ctrm-card ctrm-card-pad' }, [
      el('p', { class: 'text-[12px] text-crit', text: data._error }),
    ]));
    return chrome(el('div', {}, [
      pageTitle('Inventario valorizado', 'Cuánta plata hay en café y dónde está'),
      root,
    ]));
  }

  const t = (data && data.totals) || {};

  root.append(
    // ── El resumen ──────────────────────────────────────────────────
    el('section', { class: 'ctrm-card ctrm-card-pad space-y-1' }, [
      el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Valor del inventario' }),
      ...STAGES.map((s) => {
        const b = (data && data[s.key]) || {};
        return el('div', { class: 'border-t border-sand pt-2 first:border-0 first:pt-0' }, [
          el('div', { class: 'flex items-baseline justify-between gap-3' }, [
            el('span', { class: 'text-[12px] text-ink-700', text: s.label }),
            el('span', { class: 'font-mono text-[12px]' }, [
              el('span', { class: 'text-ink-500', text: `${fmtKg2(b.kg)} · ` }),
              el('strong', { class: 'text-navy', text: cop(b.total_cop) }),
            ]),
          ]),
          // Qué parte es estimación, cuando la hay.
          Number(b.estimated_cop) > 0
            ? el('p', { class: 'text-[10px] text-ink-500 font-mono',
                text: `congelado ${cop(b.frozen_cop)} · estimado ${cop(b.estimated_cop)}` })
            : null,
          el('p', { class: 'text-[10px] text-ink-300', text: s.hint }),
        ]);
      }),
      el('div', { class: 'border-t-2 border-navy pt-2 mt-1' }, [
        el('div', { class: 'flex items-baseline justify-between gap-3' }, [
          el('strong', { class: 'text-[13px] text-navy', text: 'INVENTARIO' }),
          el('strong', { class: 'font-mono text-[14px] text-navy', text: cop(t.inventory_cop) }),
        ]),
        Number(t.inventory_estimated_cop) > 0
          ? el('p', { class: 'text-[10px] text-ink-500 font-mono text-right',
              text: `congelado ${cop(t.inventory_frozen_cop)} · estimado ${cop(t.inventory_estimated_cop)}` })
          : null,
      ]),
    ]),

    // ── Despachado: ya salió, no es inventario ──────────────────────
    el('section', { class: 'ctrm-card ctrm-card-pad mt-3' }, [
      el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Despachado · costo de ventas' }),
      el('div', { class: 'flex items-baseline justify-between gap-3' }, [
        el('span', { class: 'text-[12px] text-ink-500',
          text: `${fmtKg2((data.despachado || {}).kg)} en ${(data.despachado || {}).count || 0} bache(s)` }),
        el('strong', { class: 'font-mono text-[13px] text-navy', text: cop(t.cost_of_sales_cop) }),
      ]),
      el('p', { class: 'text-[10px] text-ink-300',
        text: 'Ya salió de la casa: no suma al inventario.' }),
    ]),

    // ── Lo que hay que saber antes de usar estas cifras ─────────────
    ...(data.alerts || []).map((a) => el('p', {
      class: 'text-[11px] rounded-md border px-2 py-1.5 mt-2',
      style: 'background:#fffbeb;border-color:#fcd34d;color:#92400e;',
      text: a.message,
    })),

    data.tariff
      ? el('p', { class: 'text-[10px] text-ink-300 mt-2',
          text: `Lo estimado usa la tarifa vigente desde ${String(data.tariff.effective_from).slice(0, 10)}: `
              + `T1 ${cop(data.tariff.t1_per_kg_net)} y T2 ${cop(data.tariff.t2_per_kg_own_net)} por kg neto.` })
      : el('p', { class: 'text-[11px] text-crit mt-2',
          text: 'No hay tarifa vigente: lo que está en proceso no se puede estimar. '
              + 'Crea una versión en Configuración.' }),

    detailSection(data),
  );

  return chrome(el('div', {}, [
    pageTitle('Inventario valorizado', 'Cuánta plata hay en café y dónde está'),
    root,
  ]));
}

// ── El detalle, por si hay que cuadrar una cifra ────────────────────
function detailSection(data) {
  const wrap = el('div', { class: 'mt-3' });
  const body = el('div', {});
  let open = false;

  const toggle = el('button', {
    class: 'ctrm-btn ctrm-btn-ghost text-[11px]', type: 'button',
  }, ['Ver el detalle']);
  toggle.addEventListener('click', () => {
    open = !open;
    toggle.textContent = open ? 'Ocultar el detalle' : 'Ver el detalle';
    clear(body);
    if (open) body.append(...STAGES.concat([{ key: 'despachado', label: 'Despachado' }])
      .map((s) => detailFor(s.label, (data[s.key] || {}).items || [])));
  });

  wrap.append(toggle, body);
  return wrap;
}

function detailFor(label, items) {
  if (items.length === 0) return el('div', {});
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-2' }, [
    el('p', { class: 'eyebrow text-[10px] mb-1', text: label }),
    ...items.map((i) => el('div', {
      class: 'grid grid-cols-[1fr_6rem_7rem] gap-2 items-baseline py-1 border-t border-sand text-[11px]',
    }, [
      el('div', { class: 'min-w-0' }, [
        el('span', { class: 'font-mono text-navy', text: i.code || '—' }),
        i.shipment_code
          ? el('span', { class: 'text-ink-500', text: ` · ${i.shipment_code}` })
          : null,
        i.status ? el('span', { class: 'text-ink-500', text: ` · ${i.status}` }) : null,
      ]),
      el('span', { class: 'font-mono text-right', text: fmtKg2(i.kg) }),
      el('span', { class: 'font-mono text-right' }, [
        el('strong', { text: cop(i.total_cop) }),
        Number(i.estimated_cop) > 0
          ? el('div', { class: 'text-[10px] text-ink-500',
              text: `est. ${cop(i.estimated_cop)}` })
          : null,
      ]),
    ])),
  ]);
}
