// "Cereza por procesar" — la etapa intermedia entre que llega el café y
// que entra a un bache.
//
// Dos trabajos: ver el balance de masas (cuánto entró, cuánto se mandó,
// cuánto queda) y mandar material a procesar seleccionando varias
// filas de una vez.
//
// Las tres cajas no se mezclan porque cada una se costea distinto:
//   pool          promedio ponderado de lo pagado
//   identificada  el precio de ESA recepción
//   propia        sin precio; la paga T2 en la salida en seco
//
// Tampoco se mezclan etapas de entrada en un mismo envío: el bache
// tiene UNA etapa y de ella sale el rendimiento esperado.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { openModal } from '../ui/modal.js';
import { fmtKg2, fmtDate } from '../ui/format.js';

const NF_COP = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const cop = (n) => (n == null ? '—' : `$ ${NF_COP.format(Math.round(Number(n)))}`);
const STAGE_LABEL = { cereza: 'Cereza', despulpado: 'Despulpado', seco: 'Seco' };
const PROCESS_TYPES = ['Natural', 'Honey', 'Lavado'];

export async function fincaCerezaPorProcesarView() {
  const [yardRes, varRes] = await Promise.all([
    api.yardList({}).catch(() => null),
    api.varieties().catch(() => ({ varieties: [] })),
  ]);

  let yard = yardRes || emptyYard();
  const varieties = (varRes && varRes.varieties) || [];

  // La selección vive acá y sobrevive a los redibujos: id de fila -> kg.
  const picked = new Map();
  const root = el('div', {});

  function selectedStage() {
    for (const [, v] of picked) return v.entry_stage;
    return null;
  }
  function selectedTotal() {
    let t = 0;
    for (const [, v] of picked) t += Number(v.kg) || 0;
    return Math.round(t * 100) / 100;
  }

  async function reload() {
    yard = (await api.yardList({}).catch(() => null)) || emptyYard();
    picked.clear();
    redraw();
  }

  // ── Fila seleccionable ────────────────────────────────────────────
  // `key` identifica la fila; `stage` bloquea el resto de etapas
  // mientras haya algo seleccionado.
  function pickableRow({ key, stage, label, sub, available, costPerKg, basis, reception_id, pool_key, warn }) {
    const stageLocked = selectedStage() && selectedStage() !== stage;
    const nothingLeft = !(available > 0);
    const disabled = stageLocked || nothingLeft;

    const box = el('input', { type: 'checkbox', class: 'mr-2' });
    if (picked.has(key)) box.checked = true;
    if (disabled) box.setAttribute('disabled', 'true');

    const kgInput = el('input', {
      type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono text-[12px] w-28',
      value: picked.has(key) ? String(picked.get(key).kg) : '',
      placeholder: available > 0 ? available.toFixed(2) : '0',
    });
    if (!picked.has(key)) kgInput.setAttribute('disabled', 'true');

    box.addEventListener('change', () => {
      if (box.checked) {
        // Por defecto se manda todo lo disponible; se puede recortar.
        picked.set(key, { kg: Math.round(available * 100) / 100, entry_stage: stage,
                          cost_basis: basis, reception_id, pool_key, label });
      } else {
        picked.delete(key);
      }
      redraw();
    });
    kgInput.addEventListener('input', () => {
      const v = Number(kgInput.value);
      const cur = picked.get(key);
      if (cur) cur.kg = Number.isFinite(v) && v > 0 ? v : 0;
      paintFooter();
    });

    return el('div', {
      class: `grid grid-cols-[auto_1fr_7rem_6rem_7rem] items-center gap-2 py-2 border-t border-sand `
           + `${disabled ? 'opacity-50' : ''}`,
    }, [
      box,
      el('div', { class: 'min-w-0' }, [
        el('div', { class: 'font-mono text-[12px] text-navy truncate', text: label }),
        el('div', { class: 'text-[10px] text-ink-500 truncate', text: sub }),
        warn ? el('div', { class: 'text-[10px] text-crit', text: warn }) : null,
      ]),
      el('span', { class: 'font-mono text-[12px] text-right', text: fmtKg2(available) }),
      el('span', { class: 'font-mono text-[11px] text-right text-ink-500',
                   text: costPerKg == null ? '—' : cop(costPerKg) }),
      kgInput,
    ]);
  }

  const footer = el('div', { class: 'ctrm-card ctrm-card-pad mt-3 flex items-center justify-between gap-3' });
  function paintFooter() {
    clear(footer);
    const total = selectedTotal();
    const stage = selectedStage();
    const sendBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Enviar a procesar']);
    if (!(total > 0)) sendBtn.setAttribute('disabled', 'true');
    sendBtn.addEventListener('click', () => sendFlow(stage, total));
    footer.append(
      el('div', {}, [
        el('span', { class: 'text-[12px] text-ink-500', text: 'Seleccionado: ' }),
        el('strong', { class: 'font-mono text-navy', text: fmtKg2(total) }),
        stage ? el('span', { class: 'text-[12px] text-ink-500', text: ` · ${STAGE_LABEL[stage] || stage}` }) : null,
        picked.size > 0
          ? el('span', { class: 'text-[11px] text-ink-500', text: ` · ${picked.size} material(es)` })
          : null,
      ]),
      sendBtn,
    );
  }

  // ── Enviar: crea el bache por el camino de siempre y después manda
  // las fuentes. Si lo segundo falla, el bache queda creado y listable
  // en "baches sin fuente", igual que hoy.
  async function sendFlow(stage, total) {
    const sources = [...picked.values()].map((p) => ({
      cost_basis: p.cost_basis, reception_id: p.reception_id, pool_key: p.pool_key,
      kg: p.kg, entry_stage: stage,
    }));
    const bad = sources.find((s) => !(Number(s.kg) > 0));
    if (bad) { toast('Hay un material con kg en cero', 'warning'); return; }

    const lot = await newLotModal({ stage, total, varieties, count: sources.length });
    if (!lot) return;

    let created;
    try {
      created = await api.lotCreate({ ...lot, processing_stage: stage, kg_input_amount: total });
    } catch (e) {
      toast(`No se pudo crear el bache: ${e.message}`, 'error', 8000);
      return;
    }
    const info = created && created.lot;
    const code = (info && (info.bache_code || info.lot_code)) || lot.bache_code;

    try {
      const r = await api.yardSend({ production_lot_id: info.id, entry_stage: stage, sources });
      toast(`Bache ${code} creado con ${fmtKg2(r.kg_total)} de ${r.count} material(es)`, 'success', 6000);
      for (const w of r.warnings || []) toast(w, 'warning', 10000);
    } catch (e) {
      toast(`Bache ${code} creado, pero NO se registró de dónde salió la materia: ${e.message}. `
          + 'Queda en "baches sin fuente" para completarlo.', 'error', 12000);
    }
    await reload();
  }

  async function undo(draw) {
    try {
      const r = await api.lotSourcesDelete({ id: draw.id });
      toast(`Deshecho: ${fmtKg2(r.kg_restored)} volvieron al disponible`, 'success', 5000);
      await reload();
    } catch (e) {
      toast(e.message || 'No se pudo deshacer', 'error', 9000);
    }
  }

  function redraw() {
    clear(root);

    const sections = [];

    if (yard.identified && yard.identified.length > 0) {
      sections.push(section('Identificadas', 'Se consumen de esa recepción, a su propio precio.',
        yard.identified.map((r) => pickableRow({
          key: `rec:${r.reception_id}`, stage: r.entry_stage,
          label: `${r.reception_code} · ${STAGE_LABEL[r.entry_stage] || r.entry_stage}`,
          sub: `${fmtDate(r.received_date)} · ${r.supplier_name || 'sin proveedor'}`
             + (r.hours_waiting != null ? ` · ${r.hours_waiting} h` : ''),
          available: r.kg_available, costPerKg: r.cost_per_kg,
          basis: 'purchase_identified', reception_id: r.reception_id,
          warn: r.overdrawn ? `Sobregirada en ${fmtKg2(-r.kg_available)}` : (r.aging ? 'Lleva demasiado sin procesar' : null),
        }))));
    }

    if (yard.pools && yard.pools.length > 0) {
      sections.push(section('Pools', 'El costo sale del promedio ponderado, no de una recepción puntual.',
        yard.pools.map((p) => pickableRow({
          key: `pool:${p.pool_key}`, stage: 'cereza',
          label: p.pool_key,
          sub: `recibido ${fmtKg2(p.total_received_kg)} · consumido ${fmtKg2(p.total_drawn_kg)}`,
          available: p.kg_available, costPerKg: p.cost_per_kg,
          basis: 'purchase_pool', pool_key: p.pool_key,
          warn: p.is_short ? 'Sin saldo: puede faltar cargar una recepción' : null,
        }))));
    }

    if (yard.own && yard.own.length > 0) {
      sections.push(section('Propio', 'Sin precio de compra: lo cobra la tarifa T2 en la salida en seco.',
        yard.own.map((r) => pickableRow({
          key: `own:${r.reception_id}`, stage: r.entry_stage,
          label: `${r.reception_code} · ${STAGE_LABEL[r.entry_stage] || r.entry_stage}`,
          sub: `${fmtDate(r.received_date)}`
             + (r.hours_waiting != null ? ` · ${r.hours_waiting} h` : ''),
          available: r.kg_available, costPerKg: null,
          basis: 'own', reception_id: r.reception_id,
          warn: r.aging ? 'Lleva demasiado sin procesar' : null,
        }))));
    }

    root.append(
      balancePanel(yard.balance || {}, yard.alerts || []),
      ...(sections.length > 0 ? sections : [emptyState()]),
      footer,
      recentPanel(yard.recent_draws || [], undo),
    );
    paintFooter();
  }

  redraw();
  return chrome(el('div', {}, [
    pageTitle('Cereza por procesar', 'Lo que llegó y todavía no entra a un bache'),
    root,
  ]));
}

// ── Balance de masas ────────────────────────────────────────────────
function balancePanel(b, alerts) {
  const line = (label, value, cls = '') => el('div', {
    class: 'flex items-baseline justify-between gap-3 text-[12px]',
  }, [
    el('span', { class: 'text-ink-500', text: label }),
    el('strong', { class: `font-mono ${cls || 'text-ink-700'}`, text: value }),
  ]);
  const onHand = Number(b.kg_on_hand) || 0;

  return el('section', { class: 'ctrm-card ctrm-card-pad space-y-1' }, [
    el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Balance de masas' }),
    line('Recibido bruto', fmtKg2(b.kg_gross_received)),
    line('− Flotes separados', `− ${fmtKg2(b.kg_byproduct)}`, 'text-crit'),
    line('= Recibido neto', fmtKg2(b.kg_net_received), 'font-semibold'),
    line('− Enviado a procesar', `− ${fmtKg2(b.kg_sent_to_production)}`),
    el('div', { class: 'border-t border-sand my-1' }),
    line('= Sin procesar', fmtKg2(onHand), onHand < 0 ? 'text-crit font-semibold' : 'font-semibold text-navy'),
    ...(alerts || []).map((a) => el('p', {
      class: 'text-[11px] rounded-md border px-2 py-1.5 mt-1',
      style: 'background:#fffbeb;border-color:#fcd34d;color:#92400e;',
      text: a.message,
    })),
  ]);
}

function section(title, hint, rows) {
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3' }, [
    el('p', { class: 'eyebrow text-[10px]', text: title }),
    el('p', { class: 'text-[11px] text-ink-500 mb-1', text: hint }),
    el('div', { class: 'grid grid-cols-[auto_1fr_7rem_6rem_7rem] gap-2 text-[10px] uppercase tracking-eyebrow text-ink-500' }, [
      el('span', {}, []), el('span', { text: 'Material' }),
      el('span', { class: 'text-right', text: 'Disponible' }),
      el('span', { class: 'text-right', text: 'COP/kg' }),
      el('span', { text: 'Mandar' }),
    ]),
    ...rows,
  ]);
}

function emptyState() {
  return el('div', { class: 'ctrm-card ctrm-card-pad mt-3 text-center' }, [
    el('p', { class: 'text-[12px] text-ink-300 italic',
      text: 'No hay material sin procesar. Registra una recepción para que aparezca acá.' }),
  ]);
}

// ── Últimos envíos, con deshacer ────────────────────────────────────
function recentPanel(draws, onUndo) {
  if (!draws || draws.length === 0) return el('div', {});
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3' }, [
    el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Últimos envíos' }),
    el('p', { class: 'text-[11px] text-ink-500 mb-1',
      text: 'Deshacer devuelve los kg al disponible. No se puede si el bache ya tiene costo congelado.' }),
    ...draws.map((d) => el('div', {
      class: 'grid grid-cols-[1fr_6rem_auto] items-center gap-2 py-2 border-t border-sand',
    }, [
      el('div', { class: 'min-w-0' }, [
        el('div', { class: 'font-mono text-[12px] truncate', text: `${d.origin} → ${d.lot_code || 'bache'}` }),
        el('div', { class: 'text-[10px] text-ink-500', text: STAGE_LABEL[d.entry_stage] || d.entry_stage }),
      ]),
      el('span', { class: 'font-mono text-[12px] text-right', text: fmtKg2(d.kg) }),
      el('button', {
        class: 'ctrm-btn ctrm-btn-soft ctrm-btn-xs', type: 'button',
        onClick: () => onUndo(d),
      }, ['Deshacer']),
    ])),
  ]);
}

// ── Modal de bache nuevo ────────────────────────────────────────────
// Solo lo que production-lots-create exige. Tanques, tipos de
// fermentación, ubicaciones y referencia se completan después desde el
// bache, como ya se puede: duplicar el formulario grande acá sería dos
// versiones de las mismas validaciones.
function newLotModal({ stage, total, varieties, count }) {
  return openModal(({ close }) => {
    const codeInput = el('input', { type: 'text', class: 'ctrm-input mono', maxlength: '60',
                                    placeholder: 'ej: 26-345' });
    const dateInput = el('input', { type: 'date', class: 'ctrm-input', value: todayYmd() });
    const procSelect = el('select', { class: 'ctrm-select' },
      PROCESS_TYPES.map((p) => el('option', { value: p, selected: p === 'Natural' }, [p])));
    const hoursInput = el('input', { type: 'number', min: '0', step: '0.5', class: 'ctrm-input mono', value: '0' });
    const varSelect = el('select', { class: 'ctrm-select', multiple: true, size: '5' },
      varieties.map((v) => el('option', { value: v.id }, [v.name])));

    const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Crear y enviar']);
    saveBtn.addEventListener('click', () => {
      const bache_code = codeInput.value.trim();
      if (!bache_code) { toast('El bache necesita código', 'warning'); return; }
      const variety_ids = [...varSelect.selectedOptions].map((o) => o.value);
      if (variety_ids.length === 0) { toast('Elige al menos una variedad', 'warning'); return; }
      const fermentation_hours = Number(hoursInput.value);
      if (!Number.isFinite(fermentation_hours) || fermentation_hours < 0) {
        toast('Las horas de fermentación deben ser 0 o más', 'warning'); return;
      }
      close({ bache_code, start_date: dateInput.value, process_type: procSelect.value,
              fermentation_hours, variety_ids });
    });

    return el('div', { class: 'space-y-3' }, [
      el('p', { class: 'text-[12px] text-ink-500',
        text: `${fmtKg2(total)} de ${count} material(es) en ${STAGE_LABEL[stage] || stage}. `
            + 'Los kg y la etapa salen de lo que seleccionaste.' }),
      el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [
        labelled('Código del bache', codeInput),
        labelled('Fecha de inicio', dateInput),
        labelled('Proceso', procSelect),
        labelled('Horas de fermentación', hoursInput),
      ]),
      labelled('Variedades', varSelect),
      el('p', { class: 'text-[11px] text-ink-500',
        text: 'Tanques, tipos de fermentación y ubicaciones se completan después desde el bache.' }),
      el('div', { class: 'flex justify-end gap-2 pt-1' }, [
        el('button', { class: 'ctrm-btn', type: 'button', onClick: () => close(null) }, ['Cancelar']),
        saveBtn,
      ]),
    ]);
  }, { title: 'Bache nuevo', wide: true });
}

function labelled(label, control) {
  return el('div', {}, [el('label', { class: 'ctrm-label', text: label }), control]);
}

function emptyYard() {
  return { identified: [], own: [], pools: [], misfiled: [], alerts: [], recent_draws: [],
           balance: { kg_gross_received: 0, kg_byproduct: 0, kg_net_received: 0,
                      kg_sent_to_production: 0, kg_on_hand: 0 } };
}

function todayYmd() {
  return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
