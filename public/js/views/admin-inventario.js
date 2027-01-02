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
import { balanceMasas } from './_balance-masas.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2, fmtDate } from '../ui/format.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { downloadCsv } from '../ui/csv.js';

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
          // Los kg que cuentan pero no se pueden valorar. Sin esta
          // linea el valor se lee bajo sin explicacion: parece que
          // el cafe vale poco, no que no se sabe cuanto vale.
          Number(b.kg_sin_valorar) > 0
            ? el('p', { class: 'text-[10px] text-warn font-mono',
                text: `${fmtKg2(b.kg_sin_valorar)} sin valorar: falta la materia o la tarifa` })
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

    // El balance de masas va DESPUES del valor: la pregunta "cuanta
    // plata hay" es la que trae a alguien a esta pantalla; "cuadra
    // el cafe" es la que se queda a revisar.
    el('div', { class: 'mt-4' }, [
      el('p', { class: 'eyebrow mb-1', text: 'Balance de masas' }),
      el('p', { class: 'text-[11px] text-ink-500 mb-2',
        text: 'Tres balances, no uno: cada etapa cambia el peso del café, '
            + 'así que un solo "entró = salió" no puede cuadrar.' }),
      balanceMasas(),
    ]),

    detailSection(data),
    exportSection(),
    recostSection(),
    retroSection(),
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

/**
 * Costear hacia atrás los baches que salieron en seco sin costearse.
 *
 * Hace falta porque el costo se congela en la transición a Listo y nada
 * lo crea después: un bache que salió antes de que existiera el costeo
 * se queda sin snapshot para siempre, y crear la tarifa ahora no lo
 * arregla. Por eso el módulo puede decir "nada tiene costeo" aunque la
 * recepción y el envío a procesar se hayan usado bien.
 */
function retroSection() {
  const btn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
    ['Costear baches de atrás']);
  btn.addEventListener('click', () => retroModal());
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3 space-y-2' }, [
    el('p', { class: 'eyebrow text-[10px]', text: 'Baches sin costear' }),
    el('p', { class: 'text-[12px] text-ink-500',
      text: 'El costo de un bache se congela cuando sale en seco, y nada lo crea después. '
          + 'Los baches que salieron antes de que existiera el costeo — o cuando todavía no había '
          + 'tarifa — se quedan sin costo, y crear la tarifa ahora no los arregla.' }),
    btn,
  ]);
}

/**
 * Bajar el inventario como CSV, para contrastarlo contra un conteo
 * fisico. Las columnas salen del endpoint, no de una lista escrita
 * aqui: una columna nueva alla aparece sola y no se pierde en silencio.
 */
function exportSection() {
  const hint = el('p', { class: 'text-[12px] text-ink-500' });
  const shippedBox = el('input', { type: 'checkbox', class: 'ctrm-check' });
  const btn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
    ['Descargar CSV de baches']);

  // El catch es necesario: withBusy no atrapa nada, asi que un fallo se
  // iria como rechazo no manejado y el boton no haria NADA visible.
  btn.addEventListener('click', async () => {
    try {
      await withBusy(btn, 'Preparando…', async () => {
        const q = shippedBox.checked ? { include_shipped: 'true' } : {};
        const r = await api.lotsInventoryExport(q);
        const rows = r.lots || [];
        if (rows.length === 0) {
          hint.textContent = 'No hay baches en proceso ni en bodega.';
          toast('No hay baches en proceso ni en bodega.', 'info');
          return;
        }
        const headers = Object.keys(rows[0]);
        const okDl = downloadCsv(headers, rows.map((x) => headers.map((h) => x[h])),
          'baches-inventario');
        const c = r.counts || {};
        const part = (k, label) => (c[k] && c[k].baches
          ? `${c[k].baches} ${label} (${fmtKg2(c[k].kg_seco)} kg secos)` : null);
        const resumen = [part('en_proceso', 'en proceso'), part('en_bodega', 'en bodega'),
          shippedBox.checked ? part('despachado', 'despachados') : null]
          .filter(Boolean).join(' · ');
        hint.textContent = (okDl ? 'Descargado: ' : 'Preparado: ') + resumen
          + `. ${rows.length} filas en total, contando parciales.`;
      });
    } catch (e) {
      hint.textContent = 'No se pudo bajar el CSV: ' + e.message;
      toast('No se pudo bajar el CSV: ' + e.message, 'error');
    }
  });

  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3 space-y-2' }, [
    el('p', { class: 'eyebrow text-[10px]', text: 'Exportar para conciliar' }),
    el('p', { class: 'text-[12px] text-ink-500',
      text: 'Todos los baches en proceso y en bodega, uno por fila, con sus kg de '
          + 'entrada, secos y verdes. Para contrastar contra un conteo físico de fin '
          + 'de año. Los parciales (A, B, C) salen como filas aparte marcadas en la '
          + 'columna «tipo»: sus kg ya están dentro de los del bache padre, así que '
          + 'sumar todo sin mirar esa columna duplica el inventario.' }),
    el('label', { class: 'flex items-center gap-2 text-[12px] text-ink-600' },
      [shippedBox, el('span', { text: 'Incluir también los ya despachados' })]),
    btn,
    hint,
  ]);
}

/**
 * Recostear baches que perdieron su costo (snapshot anulado) usando la
 * MATERIA DECLARADA. Distinto de "Costear baches de atras", que ignora
 * la materia y cobra todo como comprado a un precio digitado.
 */
function recostSection() {
  const btn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
    ['Recostear con la materia declarada']);
  btn.addEventListener('click', () => recostModal());
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3 space-y-2' }, [
    el('p', { class: 'eyebrow text-[10px]', text: 'Recostear' }),
    el('p', { class: 'text-[12px] text-ink-500',
      text: 'Para baches que salieron en seco y perdieron su costo porque se anuló el '
          + 'snapshot. Usa la materia declarada de cada uno, así que respeta propio (T2), '
          + 'comprado (precio congelado) y flotes (costo cero). No es lo mismo que '
          + '«Costear baches de atrás», que ignora la materia y cobra todo como comprado.' }),
    btn,
  ]);
}

function recostModal() {
  return openModal(({ close }) => {
    const ta = el('textarea', {
      class: 'ctrm-input mono', rows: '6',
      placeholder: 'Un código de bache por línea, o separados por coma',
    });
    const panel = el('div', { class: 'space-y-2' });
    const actions = el('div', { class: 'flex justify-end gap-2 pt-1' });
    const codes = () => ta.value.split(/[\n,;]+/).map((c) => c.trim()).filter(Boolean);

    const verBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
      ['Ver qué se costearía']);
    verBtn.addEventListener('click', async () => {
      const list = codes();
      if (list.length === 0) { toast('Pega al menos un código', 'warning'); return; }
      try {
        await withBusy(verBtn, 'Revisando…', async () => {
          const r = await api.lotsRecost({ bache_codes: list });
          clear(panel); clear(actions);
          const sinMat = (r.plan || []).filter((p) => p.sin_materia);
          panel.append(
            el('p', { class: 'text-[12px]',
              text: `Se costearían ${(r.plan || []).length} bache(s).` }),
            ...(sinMat.length
              ? [el('p', { class: 'text-[12px] text-crit',
                  text: `Ojo: ${sinMat.length} no tienen materia declarada (`
                      + sinMat.map((p) => p.bache).join(', ')
                      + '). Si los costeas así, solo les entra T1 — que es el problema '
                      + 'que estamos arreglando. Decláralas primero.' })]
              : []),
            ...(r.skipped || []).length
              ? [el('p', { class: 'text-[11px] text-ink-500',
                  text: 'Se saltan: ' + r.skipped.map((s) => `${s.bache} (${s.por_que})`).join(' · ') })]
              : [],
          );
          if ((r.plan || []).length > 0) {
            const go = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
              ['Confirmar y costear']);
            go.addEventListener('click', async () => {
              try {
                await withBusy(go, 'Costeando…', async () => {
                  const w = await api.lotsRecost({ bache_codes: list, confirm: true });
                  const n = (w.done || []).length;
                  const f = (w.failed || []).length;
                  toast(`Costeados ${n}${f ? `, ${f} con problema` : ''}.`,
                    f ? 'warning' : 'success', 7000);
                  close({ ok: true });
                });
              } catch (e) { toast('No se pudo costear: ' + e.message, 'error'); }
            });
            actions.append(
              el('button', { class: 'ctrm-btn ctrm-btn-ghost', type: 'button',
                onClick: () => close(null) }, ['Cancelar']),
              go);
          }
        });
      } catch (e) { toast('No se pudo revisar: ' + e.message, 'error'); }
    });

    return el('div', { class: 'space-y-3' }, [
      el('p', { class: 'text-[12px] text-ink-500',
        text: 'Pega los códigos de los baches a recostear. Primero te muestro qué haría.' }),
      ta, verBtn, panel, actions,
    ]);
  }, { title: 'Recostear con la materia declarada' });
}

function retroModal() {
  return openModal(({ close }) => {
    const panel = el('div', { class: 'space-y-2' });
    const actions = el('div', { class: 'flex justify-end gap-2 pt-1' });
    // Los campos de costo por kg, por mes. Viven fuera del repintado
    // para no perder lo digitado al pedir el preview.
    const rateInputs = new Map();

    function paintActions(label, onNext) {
      clear(actions);
      const next = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, [label]);
      next.addEventListener('click', () => onNext(next));
      actions.append(
        el('button', { class: 'ctrm-btn', type: 'button', onClick: () => close(null) }, ['Cerrar']),
        next,
      );
    }

    function ratesPayload() {
      const out = [];
      for (const [ym, inp] of rateInputs) {
        const [y, m] = ym.split('-').map(Number);
        out.push({ year: y, month: m, cop_per_kg: inp.value === '' ? '' : Number(inp.value) });
      }
      return out;
    }

    function paintMonths(res) {
      clear(panel);
      rateInputs.clear();

      if ((res.months || []).length === 0) {
        panel.append(el('p', { class: 'text-[12px] text-ok',
          text: 'No hay baches sin costear que salieran en seco. Todo lo que terminó está costeado.' }));
        if ((res.unusable || []).length > 0) {
          panel.append(unusableNote(res.unusable));
        }
        clear(actions);
        actions.append(el('button', { class: 'ctrm-btn', type: 'button',
          onClick: () => close(null) }, ['Cerrar']));
        return;
      }

      panel.append(
        el('p', { class: 'text-[12px] text-ink-500',
          text: 'Escribe el costo por kg de la materia de cada mes. Cada bache toma el del mes en '
              + 'que salió en seco. Un mes que dejes en blanco se salta.' }),
        el('div', { class: 'grid grid-cols-[6rem_1fr_1fr_8rem] gap-2 text-[10px] uppercase tracking-eyebrow text-ink-500' }, [
          el('span', { text: 'Mes' }),
          el('span', { class: 'text-right', text: 'Baches' }),
          el('span', { class: 'text-right', text: 'kg entrada' }),
          el('span', { text: 'COP / kg' }),
        ]),
        ...res.months.map((m) => {
          const inp = el('input', {
            type: 'number', min: '0', step: '1', class: 'ctrm-input mono text-[12px]',
            placeholder: '—',
          });
          rateInputs.set(m.ym, inp);
          return el('div', { class: 'grid grid-cols-[6rem_1fr_1fr_8rem] gap-2 items-center py-1 border-t border-sand' }, [
            el('span', { class: 'font-mono text-[12px] text-navy', text: m.ym }),
            el('span', { class: 'font-mono text-[12px] text-right', text: String(m.lots) }),
            el('span', { class: 'font-mono text-[12px] text-right', text: fmtKg2(m.kg_input) }),
            inp,
          ]);
        }),
      );
      if ((res.unusable || []).length > 0) panel.append(unusableNote(res.unusable));

      paintActions('Revisar', async (btn) => {
        try {
          const prev = await withBusy(btn, 'Revisando…',
            () => api.retroCosting({ rates: ratesPayload() }));
          paintPreview(prev);
        } catch (e) { toast(e.message || 'No se pudo revisar', 'error', 10000); }
      });
    }

    function paintPreview(res) {
      clear(panel);
      const t = res.totals || {};
      panel.append(
        el('p', { class: 'text-[12px] text-ink-700' }, [
          'Se costearían ',
          el('strong', { text: `${t.lots || 0} bache(s)` }),
          ` · ${fmtKg2(t.kg_input)} de entrada · `,
          el('strong', { class: 'text-navy', text: cop(t.total_cost_cop) }),
        ]),
        el('p', { class: 'text-[11px] text-ink-500 font-mono',
          text: `materia ${cop(t.purchase_cost_cop)} · T1 ${cop(t.t1_cost_cop)}` }),
        el('div', { class: 'max-h-[40vh] overflow-y-auto border-t border-sand pt-1' },
          (res.plan || []).map((p) => el('div', {
            class: 'grid grid-cols-[1fr_5rem_6rem_7rem] gap-2 items-baseline py-1 border-b border-sand text-[11px] font-mono',
          }, [
            el('span', { class: 'text-navy', text: p.code }),
            el('span', { class: 'text-ink-500', text: fmtDate(p.ready_date) }),
            el('span', { class: 'text-right', text: fmtKg2(p.kg_dried) }),
            el('span', { class: 'text-right', text: `${cop(p.cost_per_kg_dried)}/kg` }),
          ]))),
      );

      if ((res.skipped || []).length > 0) {
        // Lo que NO se va a costear y por qué: sin esto habría que
        // adivinar por qué el total no cuadra con lo que se esperaba.
        const reasons = [...new Set(res.skipped.map((s) => s.reason))];
        panel.append(el('p', {
          class: 'text-[11px] rounded-md border px-2 py-1.5 mt-1',
          style: 'background:#fffbeb;border-color:#fcd34d;color:#92400e;',
          text: `${res.skipped.length} bache(s) quedan por fuera: ${reasons.join('; ')}.`,
        }));
      }

      paintActions('Aplicar el costeo', async (btn) => {
        try {
          const done = await withBusy(btn, 'Aplicando…',
            () => api.retroCosting({ rates: ratesPayload(), confirm: true }));
          toast(`${done.created} bache(s) costeados · ${cop(done.totals.total_cost_cop)}`,
            'success', 7000);
          if (done.warning) toast(done.warning, 'warning', 10000);
          close({ ok: true });
          // Recargar para que el inventario muestre lo nuevo.
          if (typeof window !== 'undefined' && window.location) window.location.reload();
        } catch (e) { toast(e.message || 'No se pudo aplicar', 'error', 12000); }
      });
    }

    function unusableNote(unusable) {
      return el('p', {
        class: 'text-[11px] rounded-md border px-2 py-1.5 mt-1',
        style: 'background:#fffbeb;border-color:#fcd34d;color:#92400e;',
        text: `${unusable.length} bache(s) no se pueden costear: `
            + `${unusable.map((u) => `${u.code} (${u.reason})`).join(', ')}.`,
      });
    }

    // Arranca pidiendo el diagnóstico: qué meses hay y cuántos baches.
    panel.append(el('p', { class: 'text-[12px] text-ink-300 italic', text: 'Buscando baches sin costear…' }));
    clear(actions);
    api.retroCosting({})
      .then(paintMonths)
      .catch((e) => {
        clear(panel);
        panel.append(el('p', { class: 'text-[12px] text-crit', text: e.message }));
        actions.append(el('button', { class: 'ctrm-btn', type: 'button',
          onClick: () => close(null) }, ['Cerrar']));
      });

    return el('div', { class: 'space-y-3' }, [
      el('p', { class: 'text-[11px] text-ink-500',
        text: 'El T1 de cada bache sale de la tarifa vigente a SU fecha de salida, no la de hoy. '
            + 'Si no hay tarifa que cubra esa fecha, el bache queda por fuera y se te dice.' }),
      panel,
      actions,
    ]);
  }, { title: 'Costear baches de atrás', wide: true });
}
