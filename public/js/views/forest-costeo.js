// Costeo de lotes — la pantalla de Forest/admin.
//
// Tres preguntas, en este orden:
//   1. ¿Cuánto me costó cada kg de café seco?
//   2. ¿Cómo cerró el mes contra el mandato?
//   3. ¿El factor real se parece al que esperaba?
//
// La finca no entra acá: ella registra kg, no plata.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { sortableTable } from '../ui/sortable-table.js';
import { fmtKg, fmtKg2, fmtDate } from '../ui/format.js';

const NF = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const cop = (n) => (n == null ? '—' : `$ ${NF.format(Math.round(Number(n)))}`);
const pctOf = (n) => (n == null ? '—' : `${(Number(n) * 100).toFixed(1)}%`);

const ORIGIN_LABEL = {
  propio: 'Propio', comprado: 'Comprado', mixto: 'Mixto',
  mezcla: 'Mezcla', subproducto: 'Subproducto',
};

export async function forestCosteoView() {
  const now = new Date(Date.now() - 5 * 3600 * 1000);
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth() + 1;

  const [reportRes, closuresRes, divRes] = await Promise.all([
    api.lotCostsReport({}).catch(() => ({ lots: [] })),
    api.monthlyClosuresList({}).catch(() => ({ closures: [], ytd: null })),
    api.lotSourcesList({ divergent: 'true' }).catch(() => ({ divergent_lots: [] })),
  ]);

  let lots = (reportRes && reportRes.lots) || [];
  let closures = (closuresRes && closuresRes.closures) || [];
  let ytd = (closuresRes && closuresRes.ytd) || null;
  let monthData = null;
  const divergent = (divRes && divRes.divergent_lots) || [];
  let lotCounts = (reportRes && reportRes.counts) || null;
  let stageFilter = '';   // '' = todas

  const root = el('div', {});

  async function loadMonth() {
    try {
      const r = await api.monthlyClosureCompute({ year, month });
      monthData = r;
    } catch (e) {
      monthData = null;
      toast(e.message || 'No se pudo calcular el mes', 'error');
    }
    redraw();
  }

  async function reloadAll() {
    const [rep, cl] = await Promise.all([
      api.lotCostsReport({}).catch(() => ({ lots: [] })),
      api.monthlyClosuresList({}).catch(() => ({ closures: [], ytd: null })),
    ]);
    lots = (rep && rep.lots) || [];
    closures = (cl && cl.closures) || [];
    ytd = (cl && cl.ytd) || null;
    await loadMonth();
  }

  function redraw() {
    clear(root);
    root.append(
      monthSection(),
      mandatesSection(closures, async (payload) => {
        try {
          const r = await api.monthlyMandatesSave({ months: payload });
          toast(`${r.saved} mes(es) guardados`, 'success', 6000);
          const cl = await api.monthlyClosuresList({});
          closures = (cl && cl.closures) || [];
          ytd = (cl && cl.ytd) || null;
          redraw();
        } catch (e) { toast(e.message, 'error', 10000); }
      }),
      ytdSection(ytd, closures),
      divergenceSection(divergent),
      lotsSection(lots, lotCounts, stageFilter, async (next) => {
        stageFilter = next;
        try {
          const r = await api.lotCostsReport(next ? { stage: next } : {});
          lots = (r && r.lots) || [];
          // Los conteos vienen del total, no del filtro: si se
          // sobreescribieran, el selector mostraría ceros al filtrar.
          if (r && r.counts) lotCounts = r.counts;
        } catch (e) { toast(e.message, 'error'); }
        redraw();
      }),
    );
  }

  // ── Mandato por mes, en bloque ───────────────────────────────
  // Para no dar doce vueltas por el cierre mensual cuando se sube un
  // año de historia. El mandato lo digita el operario; lo absorbido lo
  // recalcula el servidor desde los snapshots y nunca lo toma de acá.
  function mandatesSection(rows, onSave) {
    const now = new Date(Date.now() - 5 * 3600 * 1000);
    const yearInput = el('input', {
      type: 'number', min: '2020', max: '2100', step: '1',
      value: String(now.getUTCFullYear()), class: 'ctrm-input mono w-24',
    });
    const grid = el('div', { class: 'space-y-1' });
    const inputs = new Map();

    const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
                 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

    function paint() {
      clear(grid);
      inputs.clear();
      const y = Number(yearInput.value);
      const byMonth = new Map((rows || []).filter((c) => Number(c.year) === y)
        .map((c) => [Number(c.month), c]));
      let cargados = 0;

      grid.append(el('div', { class: 'grid grid-cols-[4rem_1fr_1fr] gap-2 text-[10px] uppercase tracking-eyebrow text-ink-500' }, [
        el('span', { text: 'Mes' }),
        el('span', { text: 'Mandato real' }),
        el('span', { class: 'text-right', text: 'Absorbido' }),
      ]));

      for (let m = 1; m <= 12; m += 1) {
        const c = byMonth.get(m);
        const has = c && c.actual_mandate_cop != null;
        if (has) cargados += 1;
        const inp = el('input', {
          type: 'number', min: '0', step: '1000', class: 'ctrm-input mono text-[12px]',
          value: has ? String(Math.round(Number(c.actual_mandate_cop))) : '',
          placeholder: has ? '' : 'sin cargar',
        });
        inputs.set(m, inp);
        grid.append(el('div', { class: 'grid grid-cols-[4rem_1fr_1fr] gap-2 items-center py-1 border-t border-sand' }, [
          el('span', { class: 'text-[12px] text-ink-700', text: `${MES[m - 1]} ${y}` }),
          inp,
          el('span', { class: 'font-mono text-[11px] text-right text-ink-500',
            text: c ? cop(c.absorbed_total_cop) : '—' }),
        ]));
      }

      grid.append(el('p', { class: 'text-[11px] text-ink-500 mt-1',
        text: `${cargados} de 12 meses con mandato cargado. Un mes que dejes en blanco se salta: `
            + 'no se borra lo que ya estaba.' }));
    }

    yearInput.addEventListener('change', paint);
    paint();

    const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
      ['Guardar los meses']);
    saveBtn.addEventListener('click', async () => {
      const y = Number(yearInput.value);
      const payload = [];
      for (const [m, inp] of inputs) {
        payload.push({ year: y, month: m, cop: inp.value });
      }
      const months = payload
        .filter((p) => p.cop !== '')
        .map((p) => ({ year: p.year, month: p.month, actual_mandate_cop: Number(p.cop) }));
      if (months.length === 0) { toast('No escribiste ningún mandato', 'warning'); return; }
      await withBusy(saveBtn, 'Guardando…', () => onSave(months));
    });

    return el('section', { class: 'ctrm-card ctrm-card-pad mt-4 space-y-2' }, [
      el('div', { class: 'flex flex-wrap items-center justify-between gap-2' }, [
        el('p', { class: 'eyebrow text-[10px]', text: 'Mandato por mes' }),
        el('div', { class: 'flex items-center gap-2' }, [
          el('span', { class: 'text-[11px] text-ink-500', text: 'Año' }),
          yearInput,
        ]),
      ]),
      el('p', { class: 'text-[12px] text-ink-500',
        text: 'Lo que el mandato costó de verdad cada mes, según tu contabilidad. El absorbido lo '
            + 'calcula el sistema desde los costos congelados; la diferencia entre los dos es el '
            + 'desfase.' }),
      grid,
      el('div', { class: 'flex justify-end' }, [saveBtn]),
    ]);
  }

  // ── Divergencia de kg ────────────────────────────────────────
  // Un bache tiene sus kg digitados; sus fuentes tienen SUS kg. Los dos
  // caminos de entrada conviven a propósito (crear el bache a mano
  // sigue funcionando, y "Cereza por procesar" lo crea con los kg de la
  // selección), así que nada los obliga a coincidir. Cuando no
  // coinciden, el balance de masas y el costo del bache están contando
  // cosas distintas, y eso se mira acá.
  function divergenceSection(rows) {
    if (!rows || rows.length === 0) {
      return el('section', { class: 'ctrm-card ctrm-card-pad mt-4' }, [
        el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Kg que no cuadran' }),
        el('p', { class: 'text-[12px] text-ok',
          text: 'Todos los baches con materia registrada cuadran con sus fuentes.' }),
      ]);
    }
    return el('section', { class: 'ctrm-card ctrm-card-pad mt-4 space-y-2' }, [
      el('p', { class: 'eyebrow text-[10px]', text: 'Kg que no cuadran' }),
      el('p', { class: 'text-[12px] text-ink-500',
        text: 'Baches cuyos kg de entrada no coinciden con la suma de su materia. '
            + 'Si la diferencia es negativa falta registrar materia; si es positiva se registró de más '
            + 'y el costo del bache quedó repartido sobre kg que no entraron.' }),
      el('div', { class: 'grid grid-cols-[1fr_6rem_6rem_6rem] gap-2 text-[10px] uppercase tracking-eyebrow text-ink-500 pt-1' }, [
        el('span', { text: 'Bache' }),
        el('span', { class: 'text-right', text: 'kg bache' }),
        el('span', { class: 'text-right', text: 'kg materia' }),
        el('span', { class: 'text-right', text: 'Diferencia' }),
      ]),
      ...rows.map((l) => el('div', {
        class: 'grid grid-cols-[1fr_6rem_6rem_6rem] gap-2 items-center py-2 border-t border-sand',
      }, [
        el('div', { class: 'min-w-0' }, [
          el('div', { class: 'font-mono text-[12px] text-navy truncate',
                      text: l.bache_code || l.lot_code || '—' }),
          el('div', { class: 'text-[10px] text-ink-500',
                      text: `${l.status || ''} · ${l.processing_stage || ''}` }),
        ]),
        el('span', { class: 'font-mono text-[12px] text-right', text: fmtKg2(l.kg_lot) }),
        el('span', { class: 'font-mono text-[12px] text-right', text: fmtKg2(l.kg_sources) }),
        el('span', { class: 'font-mono text-[12px] text-right text-crit',
          text: `${l.diff_kg > 0 ? '+' : ''}${fmtKg2(l.diff_kg)}`
              + (l.diff_pct != null ? ` (${l.diff_pct > 0 ? '+' : ''}${l.diff_pct}%)` : '') }),
      ])),
    ]);
  }

  // ── Cierre del mes ───────────────────────────────────────────
  function monthSection() {
    const yearInput = el('input', { type: 'number', min: '2020', max: '2100', step: '1',
      value: String(year), class: 'ctrm-input mono w-24' });
    const monthInput = el('input', { type: 'number', min: '1', max: '12', step: '1',
      value: String(month), class: 'ctrm-input mono w-20' });
    const loadBtn = el('button', { class: 'ctrm-btn ctrm-btn-soft ctrm-btn-sm', type: 'button' }, ['Ver mes']);
    loadBtn.addEventListener('click', () => {
      const y = Number(yearInput.value), m = Number(monthInput.value);
      if (!(y >= 2020 && y <= 2100) || !(m >= 1 && m <= 12)) {
        toast('Año o mes inválido', 'warning'); return;
      }
      year = y; month = m; loadMonth();
    });

    const body = el('div', { class: 'space-y-3' });

    if (!monthData) {
      body.append(el('p', { class: 'text-[12px] text-ink-300 italic',
        text: 'Elige un mes y presiona Ver mes.' }));
    } else if (monthData.table_missing) {
      body.append(el('p', { class: 'text-[12px] text-warn',
        text: 'Las migraciones de costeo (0051/0052) no están aplicadas todavía.' }));
    } else {
      const c = monthData.computed;
      const existing = monthData.existing;

      const mandateInput = el('input', {
        type: 'number', min: '0', step: '1', class: 'ctrm-input mono',
        placeholder: 'COP del mes',
        value: existing && existing.actual_mandate_cop != null ? String(existing.actual_mandate_cop) : '',
      });
      const bpInput = el('input', {
        type: 'number', min: '0', step: '1', class: 'ctrm-input mono',
        placeholder: 'Opcional',
        value: existing && existing.byproduct_revenue_cop != null ? String(existing.byproduct_revenue_cop) : '',
      });

      const diffLine = el('p', { class: 'text-[12px] font-mono' });
      function recalcDiff() {
        const m = mandateInput.value === '' ? null : Number(mandateInput.value);
        if (m == null) {
          diffLine.textContent = 'Escribe el mandato real del mes para ver la diferencia.';
          diffLine.className = 'text-[12px] text-ink-300 italic';
          return;
        }
        const d = m - c.absorbed_total_cop;
        diffLine.textContent = `Diferencia de mandato: ${cop(d)}`
          + (m > 0 ? ` (${((d / m) * 100).toFixed(1)}% del mandato)` : '');
        diffLine.className = `text-[12px] font-mono font-semibold ${d > 0 ? 'text-crit' : 'text-ok'}`;
      }
      mandateInput.addEventListener('input', recalcDiff);
      recalcDiff();

      const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' },
        [existing ? 'Actualizar cierre' : 'Guardar cierre']);
      saveBtn.addEventListener('click', async () => {
        try {
          await withBusy(saveBtn, 'Guardando…', () => api.monthlyClosureSave({
            year, month,
            actual_mandate_cop: mandateInput.value === '' ? null : Number(mandateInput.value),
            byproduct_revenue_cop: bpInput.value === '' ? null : Number(bpInput.value),
          }));
          toast(`Cierre de ${month}/${year} guardado`, 'success');
          await reloadAll();
        } catch (e) { toast(e.message || 'No se pudo guardar', 'error', 6000); }
      });

      body.append(
        el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-3' }, [
          metric('Absorbido T1', cop(c.absorbed_t1_cop)),
          metric('Absorbido T2', cop(c.absorbed_t2_cop)),
          metric('Absorbido total', cop(c.absorbed_total_cop), 'text-navy'),
          metric('Salidas en seco', String(c.snapshot_count)),
        ]),
        el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-3' }, [
          metric('kg netos procesados', fmtKg(c.kg_net_processed)),
          metric('kg seco producidos', fmtKg(c.kg_dried_produced)),
          metric('Factor real', c.real_factor == null ? '—' : c.real_factor.toFixed(4)),
          metric('Costo medio /kg seco', cop(c.avg_cost_per_kg_dried)),
        ]),
        el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-sand' }, [
          el('div', {}, [el('label', { class: 'ctrm-label', text: 'Mandato real del mes (COP)' }), mandateInput]),
          el('div', {}, [el('label', { class: 'ctrm-label', text: 'Venta de subproducto (COP)' }), bpInput]),
        ]),
        diffLine,
        // El subproducto no tiene costo (su procesamiento ya está en T1),
        // así que su venta es margen directo.
        el('p', { class: 'text-[11px] text-ink-500',
          text: 'La venta de subproducto es margen directo: su costo es cero porque su procesamiento ya está dentro de T1.' }),
        c.inherited_blend_count > 0
          ? el('p', { class: 'text-[11px] text-ink-500',
              text: `${c.inherited_blend_count} mezcla(s) del mes heredan costo y no aportan T1 — su cereza ya lo pagó.` })
          : null,
        saveBtn,
      );
    }

    return el('section', { class: 'ctrm-card ctrm-card-pad space-y-3' }, [
      el('div', { class: 'flex items-end justify-between gap-2 flex-wrap' }, [
        el('p', { class: 'eyebrow text-[10px]', text: 'Cierre mensual' }),
        el('div', { class: 'flex items-end gap-2' }, [
          el('div', {}, [el('label', { class: 'ctrm-label', text: 'Año' }), yearInput]),
          el('div', {}, [el('label', { class: 'ctrm-label', text: 'Mes' }), monthInput]),
          loadBtn,
        ]),
      ]),
      body,
    ]);
  }

  loadMonth();

  return chrome(el('div', {}, [
    pageTitle('Costeo de lotes', 'Costo por kg seco, cierre mensual y factor real'),
    root,
  ]));
}

// ── Acumulado del año ──────────────────────────────────────────
function ytdSection(ytd, closures) {
  if (!ytd) {
    return el('section', { class: 'ctrm-card ctrm-card-pad mt-4' }, [
      el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Acumulado del año' }),
      el('p', { class: 'text-[12px] text-ink-300 italic',
        text: 'Sin meses cerrados con mandato real todavía.' }),
    ]);
  }
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-4 space-y-3' }, [
    el('p', { class: 'eyebrow text-[10px]', text: `Acumulado del año · ${ytd.months} mes(es)` }),
    el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-3' }, [
      metric('Absorbido', cop(ytd.absorbed_total_cop)),
      metric('Mandato real', cop(ytd.actual_mandate_cop)),
      metric('Diferencia', cop(ytd.mandate_difference_cop),
        Number(ytd.mandate_difference_cop) > 0 ? 'text-crit' : 'text-ok'),
      metric('% del mandato', pctOf(ytd.difference_pct_of_mandate)),
    ]),
    closures.length > 0 ? closuresTable(closures) : null,
  ]);
}

function closuresTable(closures) {
  const cell = (label, classes, content) => {
    const td = el('td', { class: classes });
    td.setAttribute('data-label', label);
    td.append(document.createTextNode(String(content == null ? '—' : content)));
    return td;
  };
  const t = sortableTable({
    headers: [
      { label: 'Periodo', sortGetter: (c) => `${c.year}-${String(c.month).padStart(2, '0')}` },
      { label: 'Absorbido', sortGetter: (c) => Number(c.absorbed_total_cop || 0), cls: 'text-right' },
      { label: 'Mandato', sortGetter: (c) => Number(c.actual_mandate_cop || 0), cls: 'text-right' },
      { label: 'Diferencia', sortGetter: (c) => Number(c.mandate_difference_cop || 0), cls: 'text-right' },
      { label: 'kg netos', sortGetter: (c) => Number(c.kg_net_processed || 0), cls: 'text-right' },
      { label: 'kg seco', sortGetter: (c) => Number(c.kg_dried_produced || 0), cls: 'text-right' },
    ],
    items: closures,
    defaultSort: { index: 0, dir: 'desc' },
    renderRow: (c) => el('tr', { class: 'border-t border-sand' }, [
      cell('Periodo', 'px-2 py-2 font-mono text-[12px]', `${String(c.month).padStart(2, '0')}/${c.year}`),
      cell('Absorbido', 'px-2 py-2 text-right font-mono', cop(c.absorbed_total_cop)),
      cell('Mandato', 'px-2 py-2 text-right font-mono', c.actual_mandate_cop == null ? 'sin digitar' : cop(c.actual_mandate_cop)),
      cell('Diferencia', `px-2 py-2 text-right font-mono ${Number(c.mandate_difference_cop) > 0 ? 'text-crit' : 'text-ok'}`,
        c.mandate_difference_cop == null ? '—' : cop(c.mandate_difference_cop)),
      cell('kg netos', 'px-2 py-2 text-right font-mono', fmtKg(c.kg_net_processed)),
      cell('kg seco', 'px-2 py-2 text-right font-mono', fmtKg(c.kg_dried_produced)),
    ]),
  });
  return el('div', { class: 'mt-2' }, [t.el]);
}

// ── Costo por lote ─────────────────────────────────────────────
const STAGE_LABEL = {
  en_proceso: 'En proceso',
  terminado:  'Terminado',
  despachado: 'Despachado',
};

function stagePicker(counts, current, onChange) {
  const c = counts || {};
  const total = (c.en_proceso || 0) + (c.terminado || 0) + (c.despachado || 0);
  const sel = el('select', { class: 'ctrm-select w-auto' }, [
    el('option', { value: '', selected: current === '' }, [`Todas (${total})`]),
    ...Object.keys(STAGE_LABEL).map((k) => el('option', {
      value: k, selected: current === k,
    }, [`${STAGE_LABEL[k]} (${c[k] || 0})`])),
  ]);
  sel.addEventListener('change', () => onChange(sel.value));
  return el('div', { class: 'flex items-center gap-2' }, [
    el('span', { class: 'text-[11px] text-ink-500', text: 'Etapa' }),
    sel,
  ]);
}

function lotsSection(lots, counts, stageFilter, onStageChange) {
  const header = el('div', { class: 'flex flex-wrap items-center justify-between gap-2 mb-2' }, [
    el('p', { class: 'eyebrow text-[10px]', text: 'Costo por lote · congelado al salir en seco' }),
    stagePicker(counts, stageFilter, onStageChange),
  ]);

  if (!lots || lots.length === 0) {
    return el('div', { class: 'mt-4' }, [
      header,
      el('section', { class: 'ctrm-card ctrm-card-pad text-center' }, [
        el('p', { class: 'text-[12px] text-ink-300 italic',
          text: stageFilter
            ? `Ningún lote en "${STAGE_LABEL[stageFilter]}".`
            : 'Ningún lote costeado todavía. Se costean solos al salir en seco.' }),
      ]),
    ]);
  }

  const cell = (label, classes, content) => {
    const td = el('td', { class: classes });
    td.setAttribute('data-label', label);
    if (content instanceof Node) td.append(content);
    else td.append(document.createTextNode(String(content == null ? '—' : content)));
    return td;
  };

  const t = sortableTable({
    headers: [
      { label: 'Bache', sortGetter: (l) => l.code || '' },
      { label: 'Etapa', sortGetter: (l) => l.stage || '' },
      { label: 'Salió', sortGetter: (l) => l.snapshot_date || '' },
      { label: 'Proceso', sortGetter: (l) => l.process_type || '' },
      { label: 'Origen', sortGetter: (l) => l.origin },
      { label: 'kg netos', sortGetter: (l) => l.kg_input_net_total, cls: 'text-right' },
      { label: 'kg seco', sortGetter: (l) => l.kg_dried_output, cls: 'text-right' },
      { label: 'Factor real', sortGetter: (l) => l.real_factor ?? -1, cls: 'text-right' },
      { label: 'Costo total', sortGetter: (l) => l.total_cost_cop, cls: 'text-right' },
      { label: '$/kg seco', sortGetter: (l) => l.cost_per_kg_dried ?? -1, cls: 'text-right' },
    ],
    items: lots,
    defaultSort: { index: 1, dir: 'desc' },
    totals: [
      { label: 'Total', value: () => 'Total', cls: 'font-semibold text-ink-700' },
      null, null, null, null,
      { value: (a) => fmtKg(a.reduce((s, l) => s + l.kg_input_net_total, 0)), cls: 'text-right font-mono' },
      { value: (a) => fmtKg(a.reduce((s, l) => s + l.kg_dried_output, 0)), cls: 'text-right font-mono' },
      null,
      { value: (a) => cop(a.reduce((s, l) => s + l.total_cost_cop, 0)), cls: 'text-right font-mono font-semibold' },
      { value: (a) => {
          const kg = a.reduce((s, l) => s + l.kg_dried_output, 0);
          const c = a.reduce((s, l) => s + l.total_cost_cop, 0);
          return kg > 0 ? cop(c / kg) : '—';
        }, cls: 'text-right font-mono font-semibold text-navy' },
    ],
    renderRow: (l) => el('tr', { class: `border-t border-sand ${l.voided_at ? 'opacity-50' : ''}` }, [
      cell('Bache', 'px-2 py-2 font-mono text-[12px] text-navy', l.code || '—'),
      // Dónde está AHORA, con el despacho y el cliente cuando ya salió:
      // sin esto no se distingue un bache en bodega de uno entregado.
      cell('Etapa', 'px-2 py-2', el('div', {}, [
        el('span', {
          class: `ctrm-pill text-[10px] ${l.stage === 'despachado' ? 'ok' : l.stage === 'en_proceso' ? 'muted' : ''}`,
          text: STAGE_LABEL[l.stage] || l.stage || '—',
        }),
        l.shipment_code
          ? el('div', { class: 'text-[10px] text-ink-500 font-mono mt-0.5',
              text: `${l.shipment_code}${l.shipment_date ? ` · ${fmtDate(l.shipment_date)}` : ''}`
                  + (l.shipment_status === 'draft' ? ' (borrador)' : '') })
          : null,
        (l.orders || []).length > 0
          ? el('div', { class: 'text-[10px] text-ink-500 truncate',
              text: l.orders.map((o) => o.order_code + (o.client_name ? ` · ${o.client_name}` : '')).join(', ') })
          : null,
      ])),
      cell('Salió', 'px-2 py-2 font-mono text-[12px]', l.snapshot_date ? fmtDate(l.snapshot_date) : '—'),
      cell('Proceso', 'px-2 py-2 text-[12px]', l.process_type || '—'),
      cell('Origen', 'px-2 py-2', el('span', {
        class: `ctrm-pill text-[10px] ${l.origin === 'propio' ? 'ok' : l.origin === 'subproducto' ? 'muted' : ''}`,
        text: ORIGIN_LABEL[l.origin] || l.origin,
      })),
      cell('kg netos', 'px-2 py-2 text-right font-mono', fmtKg(l.kg_input_net_total)),
      cell('kg seco', 'px-2 py-2 text-right font-mono', fmtKg(l.kg_dried_output)),
      cell('Factor real', 'px-2 py-2 text-right font-mono',
        l.real_factor == null ? '—' : l.real_factor.toFixed(4)),
      cell('Costo total', 'px-2 py-2 text-right font-mono', cop(l.total_cost_cop)),
      cell('$/kg seco', 'px-2 py-2 text-right font-mono font-semibold', cop(l.cost_per_kg_dried)),
    ]),
  });

  return el('div', { class: 'mt-4' }, [header, t.el]);
}

function metric(label, value, extraCls = '') {
  return el('div', { class: 'ctrm-card ctrm-card-pad' }, [
    el('p', { class: 'text-[10px] text-ink-500 uppercase tracking-eyebrow font-semibold', text: label }),
    el('p', { class: `font-display font-semibold text-[16px] leading-tight ${extraCls || 'text-ink-700'}`, text: value }),
  ]);
}
