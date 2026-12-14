// Recepciones de materia prima — la pantalla "llegó café".
//
// Una sola pantalla captura la entrega y los flotes que se le
// separaron, porque el kg NETO es lo que carga el costo y tenerlo bien
// desde el primer guardado evita un segundo paso que alguien olvide.
//
// La finca NO digita plata: escribe kg y el precio de la factura, y la
// pantalla le muestra lo que eso implica. Los reportes de costo viven
// en el perfil de Forest/admin, no acá.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { sortableTable } from '../ui/sortable-table.js';
import { openModal } from '../ui/modal.js';
import { getSession } from '../auth.js';
import { receptionMailtoUrl } from '../ui/reception-email.js';
import { fmtKg, fmtKg2, fmtDate } from '../ui/format.js';

const STAGES = [['cereza', 'Cereza'], ['despulpado', 'Despulpado'], ['seco', 'Seco']];
// Standard empty sack. Sent with every reception that records the
// weighing detail, so changing it later never rewrites a past delivery.
const DEFAULT_TARE = 0.35;

const NF_COP = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const cop = (n) => (n == null ? '—' : `$ ${NF_COP.format(Math.round(Number(n)))}`);
const pct = (n) => (n == null ? '—' : `${(Number(n) * 100).toFixed(1)}%`);

export async function fincaRecepcionesView() {
  const [supRes, poolRes, recRes] = await Promise.all([
    api.suppliersList({}).catch(() => ({ suppliers: [] })),
    api.costPoolsList({}).catch(() => ({ pools: [] })),
    api.receptionsList({}).catch(() => ({ receptions: [] })),
  ]);

  const suppliers = (supRes && supRes.suppliers) || [];
  let pools = (poolRes && poolRes.pools) || [];
  let receptions = (recRes && recRes.receptions) || [];

  const root = el('div', {});

  const supSelect = el('select', { class: 'ctrm-select' }, []);
  function paintSuppliers(selectId) {
    clear(supSelect);
    supSelect.append(el('option', { value: '' }, ['Elige proveedor…']));
    for (const s of suppliers) {
      supSelect.append(el('option', { value: s.id },
        [`${s.name}${s.kind === 'own' ? ' (la finca)' : ''}`]));
    }
    if (selectId) supSelect.value = selectId;
  }
  paintSuppliers();

  // Cherry shows up from a supplier nobody set up yet, and the person at
  // the scale cannot wait for an admin. Creating it here keeps the
  // reception from being written on paper.
  const newSupBtn = el('button', {
    class: 'ctrm-btn ctrm-btn-ghost text-[11px] whitespace-nowrap', type: 'button',
    title: 'Dar de alta un proveedor nuevo',
  }, ['+ Nuevo']);
  newSupBtn.addEventListener('click', async () => {
    const sup = await newSupplierModal();
    if (!sup) return;
    const known = suppliers.find((x) => x.id === sup.id);
    if (!known) {
      suppliers.push(sup);
      suppliers.sort((a, b) => String(a.name).localeCompare(String(b.name), 'es'));
    }
    paintSuppliers(sup.id);
    syncOwn();
  });

  const supplierField = el('div', {}, [
    el('label', { class: 'ctrm-label', text: 'Proveedor' }),
    el('div', { class: 'flex gap-2 items-center' }, [
      el('div', { class: 'flex-1 min-w-0' }, [supSelect]),
      newSupBtn,
    ]),
  ]);
  const dateInput = el('input', { type: 'date', class: 'ctrm-input', value: todayYmd() });
  const stageSelect = el('select', { class: 'ctrm-select' },
    STAGES.map(([v, l]) => el('option', { value: v, selected: v === 'cereza' }, [l])));
  // The weighing chain: scale reading, sacks, and the coffee weight
  // that comes out. kg_gross (the coffee) is what the payment rides
  // on, so it is computed here and never typed by hand when the detail
  // is present — digitising the scale reading as the coffee weight
  // would spread the cost over the sacks with nothing failing.
  const scaleInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono', placeholder: '0' });
  const sacksInput = el('input', { type: 'number', min: '0', step: '1', class: 'ctrm-input mono', placeholder: '0' });
  const tareInput = el('input', { type: 'number', min: '0', max: '5', step: '0.001', class: 'ctrm-input mono', value: String(DEFAULT_TARE) });
  const grossInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono', placeholder: '0' });
  const netNote = el('p', { class: 'text-[11px] text-ink-500 mt-1' });

  function tareKg() {
    const sacks = Number(sacksInput.value);
    const tare = Number(tareInput.value);
    if (!Number.isFinite(sacks) || sacks < 0) return null;
    if (!Number.isFinite(tare) || tare < 0) return null;
    return Math.round(sacks * tare * 100) / 100;
  }
  // Present only when BOTH scale and sacks are given: a half-filled
  // chain cannot be verified, so it is not sent at all.
  function hasWeighing() {
    return scaleInput.value !== '' && sacksInput.value !== ''
      && Number(scaleInput.value) > 0 && Number(sacksInput.value) >= 0;
  }
  function syncNet() {
    if (!hasWeighing()) {
      grossInput.removeAttribute('readonly');
      grossInput.classList.remove('bg-cream');
      clear(netNote);
      netNote.append(document.createTextNode('Sin detalle de pesaje: escribe directo los kg de café.'));
      refresh();
      return;
    }
    const t = tareKg();
    const net = Math.round((Number(scaleInput.value) - (t || 0)) * 100) / 100;
    grossInput.value = net > 0 ? net.toFixed(2) : '';
    grossInput.setAttribute('readonly', 'true');
    grossInput.classList.add('bg-cream');
    clear(netNote);
    netNote.append(document.createTextNode(
      `${fmtKg2(Number(scaleInput.value))} en balanza − ${sacksInput.value} lonas × ${tareInput.value} kg `
      + `(${fmtKg2(t || 0)}) = ${fmtKg2(net)}`));
    syncBp();
  }
  for (const i of [scaleInput, sacksInput, tareInput]) i.addEventListener('input', syncNet);

  // Quality readings from the delivery. Traceability only — none of
  // this enters the cost.
  const convInput = el('input', { type: 'number', min: '0', max: '1', step: '0.001', class: 'ctrm-input mono', placeholder: 'ej: 0.544' });
  const brixInput = el('input', { type: 'number', min: '0', max: '100', step: '0.1', class: 'ctrm-input mono', placeholder: 'ej: 16.0' });
  const phInput = el('input', { type: 'number', min: '0', max: '14', step: '0.01', class: 'ctrm-input mono', placeholder: 'ej: 5.31' });
  const convNote = el('p', { class: 'text-[11px] text-ink-500 mt-1' });
  convInput.addEventListener('input', () => {
    clear(convNote);
    const v = Number(convInput.value);
    if (convInput.value === '') return;
    if (!(v > 0) || v > 1) {
      convNote.append(document.createTextNode('Va entre 0 y 1: 54.4% se escribe 0.544.'));
      return;
    }
    convNote.append(document.createTextNode(`${(v * 100).toFixed(1)}% de cereza a despulpado.`));
  });
  const priceInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono', placeholder: 'COP por kg' });
  const discInput = el('input', { type: 'number', min: '0', max: '100', step: '0.1', class: 'ctrm-input mono', placeholder: '0' });
  // The lab reports a percentage ("prueba de flotes: 9.8%"), the scale
  // reports kg. Both are accepted and kg is what gets stored, because
  // kg is the physical quantity the by-product lot inherits.
  const bpInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono', placeholder: '0 si no hubo' });
  const bpUnit = el('select', { class: 'ctrm-select w-20' }, [
    el('option', { value: 'kg', selected: true }, ['kg']),
    el('option', { value: 'pct' }, ['%']),
  ]);
  const bpNote = el('p', { class: 'text-[11px] text-ink-500' });

  // Floater kg, whichever unit was typed. Rounded to 2 decimals so the
  // stored figure matches what the note showed.
  function bpKg() {
    const v = Number(bpInput.value);
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (bpUnit.value !== 'pct') return Math.round(v * 100) / 100;
    const gross = Number(grossInput.value) || 0;
    return Math.round(gross * (v / 100) * 100) / 100;
  }
  function syncBp() {
    clear(bpNote);
    const v = Number(bpInput.value);
    const gross = Number(grossInput.value) || 0;
    if (!Number.isFinite(v) || v <= 0) { refresh(); return; }
    if (bpUnit.value === 'pct') {
      if (!(gross > 0)) {
        bpNote.append(document.createTextNode('Escribe primero los kg de café para convertir el %.'));
      } else {
        bpNote.append(document.createTextNode(`${v}% de ${fmtKg(gross)} = ${fmtKg(bpKg())}`));
      }
    } else if (gross > 0) {
      bpNote.append(document.createTextNode(`${fmtKg(v)} sobre ${fmtKg(gross)} = ${(v / gross * 100).toFixed(1)}%`));
    }
    refresh();
  }
  bpUnit.addEventListener('change', () => {
    bpInput.setAttribute('placeholder', bpUnit.value === 'pct' ? 'ej: 9.8' : '0 si no hubo');
    bpInput.setAttribute('step', bpUnit.value === 'pct' ? '0.1' : '0.01');
    syncBp();
  });

  const bpWeighed = el('input', { type: 'radio', name: 'bpm', value: 'weighed', checked: true, class: 'mr-1' });
  const bpEstim = el('input', { type: 'radio', name: 'bpm', value: 'estimated', class: 'mr-1' });

  const poolKeys = [...new Set(pools.map((p) => p.pool_key).filter(Boolean))];
  const poolSelect = el('select', { class: 'ctrm-select' }, [
    el('option', { value: '' }, ['Identificado (sin pool)']),
    el('option', { value: 'regional', selected: true }, ['Regional']),
    ...poolKeys.filter((k) => k !== 'regional').map((k) => el('option', { value: k }, [k])),
    el('option', { value: '__new__' }, ['Otro…']),
  ]);
  const poolNewInput = el('input', {
    type: 'text', class: 'ctrm-input mono', placeholder: 'ej: borbon-rosado', hidden: true,
  });
  const poolNote = el('p', { class: 'text-[11px] text-ink-500 mt-1' });
  poolSelect.addEventListener('change', () => {
    if (poolSelect.value === '__new__') poolNewInput.removeAttribute('hidden');
    else poolNewInput.setAttribute('hidden', 'true');
  });

  // Café propio no lleva precio: la regla la impone la base de datos,
  // acá solo se oculta para que nadie lo intente.
  const priceWrap = el('div', {}, [labelled('Precio por kg', priceInput)]);
  const discHint = el('div', { class: 'mt-1' });
  const discWrap = el('div', {}, [labelled('Descuento %', discInput), discHint]);

  function currentSupplier() { return suppliers.find((x) => x.id === supSelect.value) || null; }
  function franchise() {
    const sup = currentSupplier();
    const v = sup && sup.floater_franchise_pct;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  // The discount the farm should ask for, given this supplier's agreed
  // franchise. Nobody should be doing this subtraction in their head at
  // the scale.
  function syncDiscHint() {
    clear(discHint);
    const gross = Number(grossInput.value) || 0;
    const bp = bpKg();
    if (!(gross > 0) || !(bp > 0) || priceInput.value === '') return;

    const bpRate = bp / gross;
    const f = franchise();
    const suggested = Math.max(0, bpRate - f);
    const typed = (Number(discInput.value) || 0) / 100;
    const already = Math.abs(typed - suggested) < 0.00005;

    const label = f > 0
      ? `Sugerido ${pct(suggested)} — flotes ${pct(bpRate)} menos franquicia ${pct(f)}`
      : `Sugerido ${pct(suggested)} — igual al % de flotes, así el costo no se mueve`;

    if (already) {
      discHint.append(el('p', { class: 'text-[11px] text-ink-500', text: `✓ ${label}` }));
      return;
    }
    const use = el('button', {
      class: 'ctrm-btn ctrm-btn-ghost text-[11px] w-full', type: 'button',
    }, [`Usar ${pct(suggested)}`]);
    use.addEventListener('click', () => {
      discInput.value = (suggested * 100).toFixed(1);
      refresh();
    });
    discHint.append(el('p', { class: 'text-[11px] text-ink-500 mb-1', text: label }), use);
  }
  function syncOwn() {
    const s = suppliers.find((x) => x.id === supSelect.value);
    const isOwn = s && s.kind === 'own';
    for (const w of [priceWrap, discWrap]) {
      if (isOwn) w.setAttribute('hidden', 'true'); else w.removeAttribute('hidden');
    }
    if (isOwn) { priceInput.value = ''; discInput.value = ''; }

    // El pool promedia lo que se pagó, así que el café propio no va a
    // uno. El default de este selector es 'regional', así que sin esto
    // bastaba olvidar un desplegable para que el propio entrara al pool
    // a costo cero y subcosteara todo lo que saliera de ahí después.
    if (isOwn) {
      poolSelect.value = '';
      poolSelect.setAttribute('disabled', 'true');
      poolNewInput.setAttribute('hidden', 'true');
      clear(poolNote);
      poolNote.append(document.createTextNode('El café propio no va a un pool: se costea con la tarifa T2.'));
    } else {
      poolSelect.removeAttribute('disabled');
      clear(poolNote);
    }
    refresh();
  }
  supSelect.addEventListener('change', syncOwn);

  const preview = el('div', { class: 'ctrm-card ctrm-card-pad space-y-1' });

  function refresh() {
    const gross = Number(grossInput.value) || 0;
    const price = priceInput.value === '' ? null : Number(priceInput.value);
    const disc = (Number(discInput.value) || 0) / 100;
    const bp = bpKg();
    const net = Math.max(0, gross - bp);

    clear(preview);
    syncDiscHint();
    if (!(gross > 0)) {
      preview.append(el('p', { class: 'text-[12px] text-ink-300 italic',
        text: 'Escribe los kg que llegaron para ver el resumen.' }));
      return;
    }

    const paid = price == null ? null : gross * price * (1 - disc);
    const perNet = paid != null && net > 0 ? paid / net : null;

    preview.append(
      row('kg que llegaron', fmtKg(gross)),
      bp > 0 ? row('Flotes separados', `− ${fmtKg(bp)}`, 'text-crit') : null,
      row('kg netos utilizables', fmtKg(net), 'font-semibold'),
    );
    if (paid != null) {
      preview.append(
        el('div', { class: 'border-t border-sand my-1' }),
        row('Pagado', cop(paid)),
        row('Costo por kg neto', cop(perNet), 'font-semibold text-navy'),
      );
      if (price != null && perNet != null && perNet > price) {
        preview.append(
          el('p', { class: 'text-[11px] text-ink-500',
            text: `Los flotes encarecen el café bueno: de ${cop(price)} a ${cop(perNet)} por kg.` }),
          row('Sobre lo pactado', `+${cop(perNet - price)} /kg  (${((perNet / price - 1) * 100).toFixed(1)}%)`,
            'text-crit font-semibold'),
        );
      }
    } else {
      preview.append(
        el('div', { class: 'border-t border-sand my-1' }),
        el('p', { class: 'text-[11px] text-ink-500',
          text: 'Café de la finca: no lleva precio de compra, se costea con la tarifa T2.' }),
      );
    }

    // La regla de oro: el descuento que empata es el % de flotes.
    if (gross > 0 && bp > 0 && price != null) {
      const bpRate = bp / gross;
      const short = bpRate - disc;
      if (Math.abs(short) < 0.0005) {
        preview.append(alertBox('ok', `Descuento ${pct(disc)} vs flotes ${pct(bpRate)}: quedaste parejo.`));
      } else if (short > 0) {
        // The gap in pesos is the number worth negotiating on: the
        // shortfall applies to the whole gross value of the delivery.
        const overpay = gross * price * short;
        const f = franchise();
        const why = f > 0 && Math.abs(short - Math.min(bpRate, f)) < 0.0005
          ? ` Es la franquicia de ${pct(f)} que tienes pactada con este proveedor.`
          : ` Para quedar parejo el descuento tendría que ser ${pct(bpRate)}.`;
        preview.append(alertBox('warn',
          `Flotes ${pct(bpRate)} y descuento ${pct(disc)}: te faltaron ${(short * 100).toFixed(1)} puntos,`
          + ` que valen ${cop(overpay)} en esta entrega.` + why));
      } else {
        preview.append(alertBox('ok',
          `Descuento ${pct(disc)} vs flotes ${pct(bpRate)}: ganaste ${(-short * 100).toFixed(1)} puntos.`));
      }
    }
  }
  for (const i of [grossInput, priceInput, discInput]) i.addEventListener('input', refresh);
  bpInput.addEventListener('input', syncBp);

  const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary w-full', type: 'button' }, ['Registrar recepción']);
  saveBtn.addEventListener('click', async () => {
    if (!supSelect.value) { toast('Elige el proveedor', 'warning'); return; }
    const gross = Number(grossInput.value);
    if (!(gross > 0)) { toast('Los kg que llegaron deben ser mayores a 0', 'warning'); return; }

    const s = suppliers.find((x) => x.id === supSelect.value);
    const isOwn = s && s.kind === 'own';
    if (!isOwn && priceInput.value === '') {
      toast('Una compra a un tercero necesita precio por kg', 'warning'); return;
    }

    const bp = bpKg();
    if (bp >= gross) { toast('Los flotes no pueden ser todo lo que llegó', 'warning'); return; }

    let pool_key = poolSelect.value;
    if (pool_key === '__new__') {
      pool_key = poolNewInput.value.trim().toLowerCase();
      if (!pool_key) { toast('Escribe el nombre del pool, o elige Identificado', 'warning'); return; }
    }

    const payload = {
      supplier_id: supSelect.value,
      received_date: dateInput.value,
      entry_stage: stageSelect.value,
      kg_gross: gross,
      pool_key: pool_key || null,
    };
    // All three or none: the server re-checks the arithmetic, and a
    // partial chain would fail that check.
    if (hasWeighing()) {
      payload.kg_scale_gross = Number(scaleInput.value);
      payload.sacks_count = Number(sacksInput.value);
      payload.tare_per_sack_kg = Number(tareInput.value);
    }
    const conv = convInput.value === '' ? null : Number(convInput.value);
    if (conv != null) {
      if (!(conv > 0) || conv > 1) { toast('La conversión va entre 0 y 1 (0.544 = 54.4%)', 'warning'); return; }
      payload.cherry_to_pulped_ratio = conv;
    }
    if (brixInput.value !== '') payload.brix_pct = Number(brixInput.value);
    if (phInput.value !== '') payload.ph = Number(phInput.value);
    if (!isOwn) {
      payload.price_per_kg = Number(priceInput.value);
      payload.discount_pct = (Number(discInput.value) || 0) / 100;
    }
    if (bp > 0) {
      payload.byproduct = { kg: bp, measurement: bpEstim.checked ? 'estimated' : 'weighed' };
    }

    try {
      const r = await withBusy(saveBtn, 'Guardando…', () => api.receptionsCreate(payload));
      toast(`Recepción ${r.reception.reception_code} registrada · ${fmtKg(r.reception.kg_net)} netos`, 'success', 5000);
      if (r.warning) toast(r.warning, 'warning', 9000);
      for (const i of [scaleInput, sacksInput, grossInput, priceInput, discInput, bpInput, convInput, brixInput, phInput]) {
        i.value = '';
      }
      tareInput.value = String(DEFAULT_TARE);
      syncNet();
      await reload();
    } catch (e) {
      toast(e.message || 'No se pudo registrar', 'error', 6000);
    }
  });

  // Corregir una entrega mal digitada. Si ya se mandó a procesar, el
  // servidor responde 409 y el mensaje dice que hay que pedirle a un
  // admin — esa es la autorización, no un permiso que se adivine acá.
  async function editReception(r) {
    const changed = await editReceptionModal(r, suppliers);
    if (!changed) return;
    try {
      const res = await api.receptionsUpdate({ id: r.id, ...changed });
      toast(`Recepción ${res.reception.reception_code} corregida · ${fmtKg2(res.reception.kg_net)} netos`,
        'success', 5000);
      if (res.warning) toast(res.warning, 'warning', 12000);
      await reload();
    } catch (e) {
      toast(e.message || 'No se pudo corregir la recepción', 'error', 12000);
    }
  }

  // Corregir un pool mal elegido. Operación aparte porque también mueve
  // los consumos: si la recepción se va y ellos se quedan, el pool nuevo
  // reporta un saldo que no descuenta lo ya consumido y esos kg quedan
  // apuntando a un pool que puede no aparecer en ningún listado.
  async function fixPool(r) {
    const done = await fixPoolModal(r, pools);
    if (!done) return;
    toast(done.message, 'success', 7000);
    if (done.warning) toast(done.warning, 'warning', 12000);
    await reload();
  }

  async function reload() {
    const [p, r] = await Promise.all([
      api.costPoolsList({}).catch(() => ({ pools: [] })),
      api.receptionsList({}).catch(() => ({ receptions: [] })),
    ]);
    pools = (p && p.pools) || [];
    receptions = (r && r.receptions) || [];
    redraw();
  }

  function redraw() {
    clear(root);
    root.append(
      el('div', { class: 'grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4' }, [
        el('section', { class: 'ctrm-card ctrm-card-pad space-y-3' }, [
          el('p', { class: 'eyebrow text-[10px]', text: 'Llegó café' }),
          el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [
            supplierField,
            labelled('Fecha', dateInput),
            labelled('Entra como', stageSelect),
          ]),
          el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-3' }, [
            labelled('kg bruto (balanza)', scaleInput),
            labelled('No. lonas', sacksInput),
            labelled('kg por lona', tareInput),
            el('div', {}, [
              el('label', { class: 'ctrm-label', text: 'kg neto de café' }),
              grossInput,
            ]),
          ]),
          netNote,
          el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [priceWrap, discWrap]),
          el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [
            el('div', {}, [
              el('label', { class: 'ctrm-label', text: 'Flotes separados' }),
              el('div', { class: 'flex gap-2' }, [
                el('div', { class: 'flex-1 min-w-0' }, [bpInput]),
                bpUnit,
              ]),
              bpNote,
              el('div', { class: 'flex gap-3 mt-1 text-[11px] text-ink-500' }, [
                el('label', { class: 'inline-flex items-center' }, [bpWeighed, 'Pesados']),
                el('label', { class: 'inline-flex items-center' }, [bpEstim, 'Estimados']),
              ]),
            ]),
            el('div', {}, [labelled('Pool de costo', poolSelect), poolNewInput, poolNote]),
          ]),
          el('details', { class: 'border-t border-sand pt-2' }, [
            el('summary', { class: 'eyebrow text-[10px] cursor-pointer', text: 'Calidad de la entrega (opcional)' }),
            el('div', { class: 'grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2' }, [
              el('div', {}, [labelled('Conversión cereza → despulpado', convInput), convNote]),
              labelled('Brix %', brixInput),
              labelled('pH', phInput),
            ]),
          ]),
          saveBtn,
        ]),
        el('div', { class: 'space-y-3' }, [preview, poolsPanel(pools)]),
      ]),
      receptionsTable(receptions, suppliers, editReception, fixPool),
    );
    refresh();
  }

  syncOwn();
  syncNet();
  redraw();

  return chrome(el('div', {}, [
    pageTitle('Recepciones', 'Materia prima que entra a la planta'),
    root,
  ]));
}

function poolsPanel(pools) {
  if (!pools || pools.length === 0) {
    return el('section', { class: 'ctrm-card ctrm-card-pad' }, [
      el('p', { class: 'eyebrow text-[10px] mb-1', text: 'Pools de costo' }),
      el('p', { class: 'text-[12px] text-ink-300 italic', text: 'Sin recepciones en pool todavía.' }),
    ]);
  }
  return el('section', { class: 'ctrm-card ctrm-card-pad space-y-2' }, [
    el('p', { class: 'eyebrow text-[10px]', text: 'Pools de costo' }),
    ...pools.map((p) => el('div', { class: 'border-t border-sand pt-2 first:border-0 first:pt-0' }, [
      el('div', { class: 'flex items-baseline justify-between gap-2' }, [
        el('span', { class: 'font-mono text-[12px] text-navy font-semibold', text: p.pool_key }),
        el('span', { class: 'font-mono text-[12px]', text: `${cop(p.avg_cost_per_kg)} /kg` }),
      ]),
      el('p', { class: 'text-[10px] text-ink-500 font-mono',
        text: `saldo ${fmtKg(p.kg_on_hand)} · recibido ${fmtKg(p.total_received_kg)} · consumido ${fmtKg(p.total_drawn_kg)}` }),
      // La alerta de operación: casi siempre es una recepción sin cargar.
      (p.is_short || p.went_negative)
        ? alertBox('warn', p.is_short
            ? 'Sin saldo: probablemente falta cargar una recepción.'
            : 'Estuvo en negativo en algún momento.')
        : null,
      // Recepciones que el pool no puede promediar porque no tienen
      // precio. Se dejan fuera en vez de entrar a costo cero, pero hay
      // que arreglarles el pool: el café propio no va a un pool.
      Number(p.excluded_kg) > 0
        ? alertBox('warn',
            `${fmtKg(p.excluded_kg)} sin precio quedaron FUERA de este pool `
            + `(${(p.excluded_receptions || []).length} recepción(es)). El café propio no va a un pool: `
            + 'córrigele el pool a "Identificado" o el saldo no cuadra.')
        : null,
    ])),
  ]);
}

function receptionsTable(receptions, suppliers, onEdit, onFixPool) {
  if (!receptions || receptions.length === 0) {
    return el('div', { class: 'ctrm-card ctrm-card-pad mt-4 text-center' }, [
      el('p', { class: 'text-[12px] text-ink-300 italic', text: 'Todavía no hay recepciones registradas.' }),
    ]);
  }

  const cell = (label, classes, content) => {
    const td = el('td', { class: classes });
    td.setAttribute('data-label', label);
    if (content instanceof Node) td.append(content);
    else td.append(document.createTextNode(String(content == null ? '—' : content)));
    return td;
  };
  const bpKg = (r) => Number((r.byproduct_summary && r.byproduct_summary.kg_byproduct) || 0);

  const t = sortableTable({
    headers: [
      { label: 'Código', sortGetter: (r) => r.reception_code },
      { label: 'Fecha', sortGetter: (r) => r.received_date || '' },
      { label: 'Entra', sortGetter: (r) => r.entry_stage },
      { label: 'Bruto', sortGetter: (r) => Number(r.kg_gross || 0), cls: 'text-right' },
      { label: 'Flotes', sortGetter: bpKg, cls: 'text-right' },
      { label: 'Neto', sortGetter: (r) => Number(r.kg_net || 0), cls: 'text-right' },
      { label: 'Pagado', sortGetter: (r) => Number(r.amount_paid_cop || 0), cls: 'text-right' },
      { label: '$/kg neto', sortGetter: (r) => costPerNet(r) ?? -1, cls: 'text-right' },
      { label: 'Pool', sortGetter: (r) => r.pool_key || '' },
      { label: '' },
      { label: '' },
      { label: '' },
    ],
    items: receptions,
    defaultSort: { index: 1, dir: 'desc' },
    totals: [
      { label: 'Total', value: () => 'Total', cls: 'font-semibold text-ink-700' },
      null, null,
      { value: (a) => fmtKg(a.reduce((s, r) => s + Number(r.kg_gross || 0), 0)), cls: 'text-right font-mono' },
      { value: (a) => fmtKg(a.reduce((s, r) => s + bpKg(r), 0)), cls: 'text-right font-mono' },
      { value: (a) => fmtKg(a.reduce((s, r) => s + Number(r.kg_net || 0), 0)), cls: 'text-right font-mono font-semibold' },
      { value: (a) => cop(a.reduce((s, r) => s + Number(r.amount_paid_cop || 0), 0)), cls: 'text-right font-mono font-semibold' },
      null, null,
    ],
    renderRow: (r) => {
      const bs = r.byproduct_summary || {};
      const short = Number(bs.shortfall_pct || 0);
      const perNet = costPerNet(r);
      return el('tr', { class: 'border-t border-sand' }, [
        cell('Código', 'px-2 py-2 font-mono text-[12px] text-navy', r.reception_code),
        cell('Fecha', 'px-2 py-2 font-mono text-[12px]', r.received_date ? fmtDate(r.received_date) : '—'),
        cell('Entra', 'px-2 py-2 text-[12px]', r.entry_stage),
        cell('Bruto', 'px-2 py-2 text-right font-mono', fmtKg(r.kg_gross)),
        cell('Flotes', 'px-2 py-2 text-right font-mono', bpKg(r) > 0
          ? el('span', {}, [
              fmtKg(bs.kg_byproduct),
              el('span', { class: 'text-[10px] text-ink-300', text: ` (${pct(bs.byproduct_pct)})` }),
              bs.has_estimates ? el('span', { class: 'text-[10px] text-ink-300', text: ' est.' }) : null,
            ])
          : '—'),
        cell('Neto', 'px-2 py-2 text-right font-mono font-semibold', fmtKg(r.kg_net)),
        cell('Pagado', 'px-2 py-2 text-right font-mono',
          r.amount_paid_cop == null ? '— propio' : cop(r.amount_paid_cop)),
        cell('$/kg neto', 'px-2 py-2 text-right font-mono',
          perNet == null ? '—' : el('span', { class: short > 0.0005 ? 'text-warn font-semibold' : '' }, [cop(perNet)])),
        cell('Pool', 'px-2 py-2 font-mono text-[11px]', r.pool_key || 'identificado'),
        cell('', 'px-2 py-2 text-right', mailDraftButton(r, suppliers)),
        cell('', 'px-2 py-2 text-right', el('button', {
          class: 'ctrm-btn ctrm-btn-soft ctrm-btn-xs', type: 'button',
          title: 'Corregir kg, flotes, precio o descuento de esta entrega',
          onClick: () => onEdit(r),
        }, ['Editar'])),
        // Corregir el pool es su propia operación: también mueve los
        // consumos y les recalcula el precio.
        cell('', 'px-2 py-2 text-right', r.pool_key
          ? el('button', {
              class: 'ctrm-btn ctrm-btn-soft ctrm-btn-xs whitespace-nowrap', type: 'button',
              title: 'Mover esta entrega a otro pool, llevándose sus consumos',
              onClick: () => onFixPool(r),
            }, ['Pool'])
          : ''),
      ]);
    },
  });

  return el('div', { class: 'mt-4' }, [
    el('p', { class: 'eyebrow text-[10px] mb-2', text: 'Recepciones registradas' }),
    t.el,
  ]);
}

function costPerNet(r) {
  const paid = Number(r.amount_paid_cop);
  const net = Number(r.kg_net);
  if (!Number.isFinite(paid) || !(net > 0)) return null;
  return paid / net;
}

function labelled(label, control) {
  return el('div', {}, [el('label', { class: 'ctrm-label', text: label }), control]);
}

function row(label, value, extraCls = '') {
  return el('div', { class: 'flex items-baseline justify-between gap-3 text-[12px]' }, [
    el('span', { class: 'text-ink-500', text: label }),
    el('strong', { class: `font-mono ${extraCls || 'text-ink-700'}`, text: value }),
  ]);
}

function alertBox(kind, text) {
  const style = kind === 'warn'
    ? 'background:#fffbeb;border-color:#fcd34d;color:#92400e;'
    : 'background:#f0fdf4;border-color:#86efac;color:#166534;';
  return el('p', { class: 'text-[11px] rounded-md border px-2 py-1.5 mt-1', style, text });
}

function todayYmd() {
  // Bogotá no tiene horario de verano, así que el offset es fijo.
  return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Create a supplier without leaving the reception.
 *
 * The farm may only register third parties: 'kind' decides how every
 * lot fed by this supplier gets costed ('own' at the T2 agricultural
 * rate, a third party at the price actually paid), so mislabelling one
 * would quietly cost purchased cherry as if it were the farm's. The
 * server enforces it too — this only keeps the choice off the screen.
 */
function newSupplierModal() {
  const session = getSession();
  const isAdmin = !!(session && session.role === 'admin');

  return openModal(({ close }) => {
    const nameInput = el('input', { type: 'text', class: 'ctrm-input', placeholder: 'ej: Finca La Esperanza', maxlength: '120' });
    const regionInput = el('input', { type: 'text', class: 'ctrm-input', placeholder: 'ej: Manzanares, Caldas', maxlength: '80' });
    const kindSelect = el('select', { class: 'ctrm-select' }, [
      el('option', { value: 'third_party', selected: true }, ['Tercero (le compramos)']),
      el('option', { value: 'own' }, ['Propio (es nuestra finca)']),
    ]);
    const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Crear proveedor']);

    saveBtn.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) { toast('Escribe el nombre del proveedor', 'warning'); return; }
      const payload = {
        name,
        kind: isAdmin ? kindSelect.value : 'third_party',
        region: regionInput.value.trim() || null,
      };
      try {
        const r = await withBusy(saveBtn, 'Creando…', () => api.suppliersCreate(payload));
        toast(r.created ? `Proveedor ${r.supplier.name} creado` : `${r.supplier.name} ya existía, lo seleccioné`,
          'success', 4000);
        close(r.supplier);
      } catch (e) {
        toast(e.message || 'No se pudo crear el proveedor', 'error', 6000);
      }
    });

    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveBtn.click(); });

    return el('div', { class: 'space-y-3' }, [
      labelled('Nombre', nameInput),
      labelled('Región (opcional)', regionInput),
      isAdmin
        ? labelled('Tipo', kindSelect)
        : el('p', { class: 'text-[11px] text-ink-500',
            text: 'Se crea como tercero. Un proveedor propio (la finca) solo lo puede crear un admin, porque cambia cómo se costea el café.' }),
      el('div', { class: 'flex justify-end gap-2 pt-1' }, [
        el('button', { class: 'ctrm-btn', type: 'button', onClick: () => close(null) }, ['Cancelar']),
        saveBtn,
      ]),
    ]);
  }, { title: 'Nuevo proveedor' });
}

/**
 * Abre un borrador de correo con los datos de la recepción.
 *
 * No envía: compone en el cliente de correo de quien lo aprieta, como
 * él mismo. El correo real lo manda la persona que pesó el café — el
 * precio se confirma con alguien y a veces hay que explicar un
 * percance, y un correo que sale solo no deja espacio para eso.
 *
 * Tampoco pasa por el Gmail del sistema: ese envía desde una sola
 * cuenta fija, y el correo quedaría firmado por quien no pesó.
 */
function mailDraftButton(reception, suppliers) {
  const sup = (suppliers || []).find((x) => x.id === reception.supplier_id) || null;
  const btn = el('button', {
    class: 'ctrm-btn ctrm-btn-ghost ctrm-btn-xs whitespace-nowrap',
    type: 'button',
    title: 'Abre un borrador de correo con los datos de esta recepción. No lo envía.',
  }, ['✉ Correo']);
  btn.addEventListener('click', () => {
    const url = receptionMailtoUrl(reception, sup);
    // Si el equipo no tiene cliente de correo configurado, mailto: no
    // hace nada visible. Se avisa en vez de dejarlo en silencio.
    const opened = window.open(url, '_self');
    if (!opened) window.location.href = url;
    toast('Borrador abierto en tu correo. Revísalo, agrega los destinatarios y envíalo.', 'info', 6000);
  });
  return btn;
}

/**
 * Modal para corregir una recepción.
 *
 * Solo manda los campos que realmente cambiaron: el servidor mezcla el
 * parche sobre la fila actual y valida el resultado, así que mandar todo
 * sin necesidad solo aumenta las formas de romper algo.
 *
 * La cadena de pesaje se recalcula igual que al crear: si hay balanza y
 * lonas, los kg de café salen de la resta y no se digitan.
 */
function editReceptionModal(r, suppliers) {
  return openModal(({ close }) => {
    const num = (v) => (v == null || v === '' ? '' : String(v));

    const scaleInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono',
                                     value: num(r.kg_scale_gross) });
    const sacksInput = el('input', { type: 'number', min: '0', step: '1', class: 'ctrm-input mono',
                                     value: num(r.sacks_count) });
    const tareInput = el('input', { type: 'number', min: '0', max: '5', step: '0.001', class: 'ctrm-input mono',
                                    value: r.tare_per_sack_kg == null ? String(DEFAULT_TARE) : num(r.tare_per_sack_kg) });
    const grossInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono',
                                     value: num(r.kg_gross) });
    const chainNote = el('p', { class: 'text-[11px] text-ink-500 mt-1' });

    const hasChain = () => scaleInput.value !== '' && sacksInput.value !== ''
      && Number(scaleInput.value) > 0 && Number(sacksInput.value) >= 0;
    function syncChain() {
      clear(chainNote);
      if (!hasChain()) {
        grossInput.removeAttribute('readonly');
        grossInput.classList.remove('bg-cream');
        chainNote.append(document.createTextNode('Sin detalle de pesaje: los kg de café se escriben directo.'));
        return;
      }
      const tare = Math.round(Number(sacksInput.value) * Number(tareInput.value) * 100) / 100;
      const net = Math.round((Number(scaleInput.value) - tare) * 100) / 100;
      grossInput.value = net > 0 ? net.toFixed(2) : '';
      grossInput.setAttribute('readonly', 'true');
      grossInput.classList.add('bg-cream');
      chainNote.append(document.createTextNode(
        `${fmtKg2(Number(scaleInput.value))} − ${sacksInput.value} × ${tareInput.value} kg (${fmtKg2(tare)}) = ${fmtKg2(net)}`));
    }
    for (const i of [scaleInput, sacksInput, tareInput]) i.addEventListener('input', syncChain);

    // El tipo del proveedor decide si lleva precio: cambiarlo cambia el
    // camino de costeo, así que el formulario tiene que mostrar u
    // ocultar el precio al vuelo y mandar el cambio COMPLETO.
    const supSelect = el('select', { class: 'ctrm-select' },
      (suppliers || []).map((x) => el('option', {
        value: x.id, selected: x.id === r.supplier_id,
      }, [`${x.name}${x.kind === 'own' ? ' (la finca)' : ''}`])));
    const supNote = el('p', { class: 'text-[11px] text-ink-500 mt-1' });

    const kindOf = (id) => {
      const x = (suppliers || []).find((y) => y.id === id);
      return x ? x.kind : null;
    };
    const isOwn = () => kindOf(supSelect.value) === 'own';
    const priceInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono',
                                     value: num(r.price_per_kg) });
    const discInput = el('input', { type: 'number', min: '0', max: '100', step: '0.1', class: 'ctrm-input mono',
                                    value: r.discount_pct == null ? '' : String(Math.round(Number(r.discount_pct) * 1000) / 10) });
    const priceWrap = el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [
      labelled('Precio por kg', priceInput),
      labelled('Descuento %', discInput),
    ]);
    const poolNote = el('p', { class: 'text-[11px] text-crit mt-1' });

    function syncSupplier() {
      clear(supNote);
      clear(poolNote);
      if (isOwn()) {
        priceWrap.setAttribute('hidden', 'true');
        priceInput.value = '';
        discInput.value = '';
        supNote.append(document.createTextNode(
          'Café propio: no lleva precio de compra, lo cobra la tarifa T2 en la salida en seco.'));
        // El propio no va a un pool, y el pool no se edita desde acá.
        if (r.pool_key) {
          poolNote.append(document.createTextNode(
            `Esta entrega está en el pool "${r.pool_key}" y el café propio no va a un pool. `
            + 'Hay que sacarla del pool antes de pasarla a propio.'));
        }
      } else {
        priceWrap.removeAttribute('hidden');
        supNote.append(document.createTextNode('Compra a un tercero: necesita precio por kg.'));
      }
    }
    supSelect.addEventListener('change', syncSupplier);

    const bpKgNow = Number((r.byproduct_summary && r.byproduct_summary.kg_byproduct) || 0);
    const bpInput = el('input', { type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono',
                                  value: bpKgNow > 0 ? String(bpKgNow) : '' });
    const bpMeasured = (r.byproducts && r.byproducts[0] && r.byproducts[0].measurement) || 'weighed';
    const bpSelect = el('select', { class: 'ctrm-select' }, [
      el('option', { value: 'weighed', selected: bpMeasured === 'weighed' }, ['Pesados']),
      el('option', { value: 'estimated', selected: bpMeasured === 'estimated' }, ['Estimados']),
    ]);

    const convInput = el('input', { type: 'number', min: '0', max: '1', step: '0.001', class: 'ctrm-input mono',
                                    value: num(r.cherry_to_pulped_ratio) });
    const brixInput = el('input', { type: 'number', min: '0', max: '100', step: '0.1', class: 'ctrm-input mono',
                                    value: num(r.brix_pct) });
    const phInput = el('input', { type: 'number', min: '0', max: '14', step: '0.01', class: 'ctrm-input mono',
                                  value: num(r.ph) });

    const saveBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Guardar corrección']);
    saveBtn.addEventListener('click', () => {
      const fields = {};
      const put = (key, raw, current, transform = (x) => Number(x)) => {
        const empty = raw === '' || raw == null;
        const next = empty ? null : transform(raw);
        const cur = current == null ? null : Number(current);
        if (next === null && cur === null) return;
        if (next !== null && cur !== null && Math.abs(next - cur) < 1e-9) return;
        fields[key] = next;
      };

      put('kg_gross', grossInput.value, r.kg_gross);
      put('kg_scale_gross', scaleInput.value, r.kg_scale_gross);
      put('sacks_count', sacksInput.value, r.sacks_count);
      put('tare_per_sack_kg', hasChain() ? tareInput.value : '', r.tare_per_sack_kg);
      // El proveedor y el precio van JUNTOS: el servidor exige que el
      // cambio venga completo en vez de borrar el precio por detrás.
      if (supSelect.value !== r.supplier_id) fields.supplier_id = supSelect.value;
      if (isOwn()) {
        if (r.price_per_kg != null) fields.price_per_kg = null;
        if (Number(r.discount_pct) > 0) fields.discount_pct = 0;
      } else {
        put('price_per_kg', priceInput.value, r.price_per_kg);
        put('discount_pct', discInput.value, r.discount_pct, (x) => Number(x) / 100);
      }
      put('cherry_to_pulped_ratio', convInput.value, r.cherry_to_pulped_ratio);
      put('brix_pct', brixInput.value, r.brix_pct);
      put('ph', phInput.value, r.ph);

      const payload = {};
      if (Object.keys(fields).length > 0) payload.fields = fields;

      const bpNext = bpInput.value === '' ? 0 : Number(bpInput.value);
      if (Math.abs(bpNext - bpKgNow) > 0.005 || (bpNext > 0 && bpSelect.value !== bpMeasured)) {
        payload.byproduct = bpNext > 0 ? { kg: bpNext, measurement: bpSelect.value } : { kg: 0 };
      }

      if (!payload.fields && !payload.byproduct) { toast('No cambiaste nada', 'info'); return; }
      close(payload);
    });

    syncChain();
    syncSupplier();

    return el('div', { class: 'space-y-3' }, [
      el('p', { class: 'text-[12px] text-ink-500',
        text: `${r.reception_code} · ${fmtDate(r.received_date)}`
            + (r.pool_key ? ` · pool ${r.pool_key}` : '') }),
      el('p', { class: 'text-[11px] text-ink-500',
        text: 'Si esta entrega ya se mandó a procesar, el sistema no te va a dejar: el costo de esos '
            + 'baches se calculó con estos números y hay que pedirle a un admin.' }),
      el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-3' }, [
        labelled('kg bruto (balanza)', scaleInput),
        labelled('No. lonas', sacksInput),
        labelled('kg por lona', tareInput),
        labelled('kg neto de café', grossInput),
      ]),
      chainNote,
      el('div', {}, [labelled('Proveedor', supSelect), supNote, poolNote]),
      priceWrap,
      el('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, [
        labelled('Flotes (kg) — 0 los borra', bpInput),
        labelled('Medición', bpSelect),
      ]),
      el('details', { class: 'border-t border-sand pt-2' }, [
        el('summary', { class: 'eyebrow text-[10px] cursor-pointer', text: 'Calidad de la entrega' }),
        el('div', { class: 'grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2' }, [
          labelled('Conversión cereza → despulpado', convInput),
          labelled('Brix %', brixInput),
          labelled('pH', phInput),
        ]),
      ]),
      el('div', { class: 'flex justify-end gap-2 pt-1' }, [
        el('button', { class: 'ctrm-btn', type: 'button', onClick: () => close(null) }, ['Cancelar']),
        saveBtn,
      ]),
    ]);
  }, { title: 'Corregir recepción', wide: true });
}

/**
 * Modal para corregir el pool de una recepción.
 *
 * Dos pasos a propósito: primero se elige el pool y se ve QUÉ va a
 * pasar — cuáles consumos se mueven, a qué precio quedan, cuáles baches
 * ya tienen el costo cerrado — y solo después se confirma. Mover
 * consumos cambia el costo de baches, así que no se hace a ciegas.
 *
 * Si el pool viejo tenía más recepciones, el servidor no adivina cuáles
 * consumos salieron de esta: devuelve la lista y acá se marcan.
 */
function fixPoolModal(r, pools) {
  return openModal(({ close }) => {
    const keys = [...new Set((pools || []).map((p) => p.pool_key).filter(Boolean))]
      .filter((k) => k !== r.pool_key);

    const poolSelect = el('select', { class: 'ctrm-select' }, [
      el('option', { value: '' }, ['Elige el pool correcto…']),
      ...keys.map((k) => el('option', { value: k }, [k])),
      el('option', { value: '__new__' }, ['Otro…']),
    ]);
    const poolNewInput = el('input', {
      type: 'text', class: 'ctrm-input mono', placeholder: 'ej: borbon-rosado', hidden: true,
    });
    poolSelect.addEventListener('change', () => {
      if (poolSelect.value === '__new__') poolNewInput.removeAttribute('hidden');
      else poolNewInput.setAttribute('hidden', 'true');
    });

    const panel = el('div', { class: 'space-y-2' });
    const actions = el('div', { class: 'flex justify-end gap-2 pt-1' });
    // Las casillas de los consumos, cuando hay que elegir.
    let drawBoxes = null;

    function targetPool() {
      if (poolSelect.value === '__new__') return poolNewInput.value.trim().toLowerCase();
      return poolSelect.value;
    }

    function paintActions(onNext, label) {
      clear(actions);
      const next = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, [label]);
      next.addEventListener('click', () => onNext(next));
      actions.append(
        el('button', { class: 'ctrm-btn', type: 'button', onClick: () => close(null) }, ['Cancelar']),
        next,
      );
    }

    async function preview(btn, drawIds) {
      const newPool = targetPool();
      if (!newPool) { toast('Elige el pool correcto', 'warning'); return; }
      try {
        const res = await withBusy(btn, 'Revisando…', () => api.receptionPoolChange({
          id: r.id, new_pool_key: newPool, ...(drawIds ? { draw_ids: drawIds } : {}),
        }));
        if (res.needs_selection) { paintSelection(res); return; }
        paintPreview(res, drawIds);
      } catch (e) {
        toast(e.message || 'No se pudo revisar el cambio', 'error', 10000);
      }
    }

    function paintSelection(res) {
      clear(panel);
      drawBoxes = new Map();
      panel.append(
        el('p', { class: 'text-[12px] text-crit', text: res.message }),
        ...res.draws.map((d) => {
          const box = el('input', { type: 'checkbox', class: 'mr-2' });
          drawBoxes.set(d.id, box);
          return el('label', {
            class: 'flex items-center gap-2 py-1.5 border-t border-sand text-[12px]',
          }, [
            box,
            el('span', { class: 'font-mono text-navy', text: d.lot_code || '(sin código)' }),
            el('span', { class: 'font-mono', text: fmtKg2(d.kg) }),
            el('span', { class: 'text-[11px] text-ink-500', text: fmtDate(d.drawn_at) }),
            d.cost_frozen
              ? el('span', { class: 'text-[10px] text-crit', text: 'costo cerrado' })
              : null,
          ]);
        }),
      );
      paintActions((btn) => {
        const ids = [...drawBoxes.entries()].filter(([, b]) => b.checked).map(([id]) => id);
        preview(btn, ids);
      }, 'Revisar');
    }

    function paintPreview(res, drawIds) {
      clear(panel);
      const d = res.destination_pool_after || {};
      panel.append(
        el('p', { class: 'text-[12px] text-ink-700' }, [
          `${r.reception_code} pasa de `,
          el('strong', { text: res.reception.pool_key }),
          ' a ',
          el('strong', { class: 'text-navy', text: res.new_pool_key }),
          '.',
        ]),
        res.draws.length === 0
          ? el('p', { class: 'text-[12px] text-ink-500',
              text: 'No tiene consumos: solo se mueve la recepción.' })
          : el('div', { class: 'space-y-1' }, [
              el('p', { class: 'text-[12px] text-ink-500',
                text: `Se mueven ${res.draws.length} consumo(s) y se les recalcula el precio al `
                    + 'promedio del pool correcto:' }),
              ...res.draws.map((x) => el('div', {
                class: 'flex items-baseline justify-between gap-2 text-[11px] font-mono py-1 border-t border-sand',
              }, [
                el('span', { class: 'text-navy', text: x.lot_code || '(sin código)' }),
                el('span', { text: fmtKg2(x.kg) }),
                el('span', { class: 'text-ink-500',
                  text: `${cop(x.current_cost_per_kg)} → ${cop(x.new_cost_per_kg)}` }),
              ])),
            ]),
        el('div', { class: 'border-t border-sand pt-1' }),
        el('p', { class: 'text-[11px] text-ink-500',
          text: `El pool "${res.new_pool_key}" queda con ${fmtKg2(d.kg_on_hand)} y `
              + `${cop(d.avg_cost_per_kg)} /kg.` }),
        d.went_negative
          ? alertBox('warn', 'Ojo: el pool destino queda en negativo en algún momento. '
                           + 'Puede faltar cargar una recepción.')
          : null,
        (res.frozen_lots || []).length > 0
          ? alertBox('warn',
              `${res.frozen_lots.join(', ')} ya tiene(n) el costo cerrado: el snapshot es inmutable, `
              + 'así que no toma el precio nuevo. Para recostearlo hay que deshacer la salida en seco.')
          : null,
      );
      paintActions(async (btn) => {
        try {
          const done = await withBusy(btn, 'Aplicando…', () => api.receptionPoolChange({
            id: r.id, new_pool_key: res.new_pool_key, confirm: true,
            ...(drawIds ? { draw_ids: drawIds } : {}),
          }));
          close({
            message: `${r.reception_code} pasó a "${done.reception.pool_key}"`
                   + (done.moved_kg > 0 ? ` · ${fmtKg2(done.moved_kg)} de consumos movidos` : ''),
            warning: done.warning || null,
          });
        } catch (e) {
          toast(e.message || 'No se pudo aplicar el cambio', 'error', 10000);
        }
      }, 'Aplicar cambio');
    }

    paintActions((btn) => preview(btn, null), 'Revisar');

    return el('div', { class: 'space-y-3' }, [
      el('p', { class: 'text-[12px] text-ink-500',
        text: `${r.reception_code} · ${fmtDate(r.received_date)} · pool actual "${r.pool_key}"` }),
      el('p', { class: 'text-[11px] text-ink-500',
        text: 'Mover el pool se lleva los consumos que salieron de esta entrega y les recalcula el '
            + 'precio. Primero vas a ver qué cambia.' }),
      el('div', {}, [labelled('Pool correcto', poolSelect), poolNewInput]),
      panel,
      actions,
    ]);
  }, { title: 'Corregir pool', wide: true });
}
