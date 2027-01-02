// Registrar de dónde salió la materia de un bache YA creado.
//
// La materia solo se escribía al CREAR el bache. Si ese paso fallaba,
// el sistema decía "complétalo desde el bache" — y esa pantalla no
// existía. El café quedaba sin origen y sin forma de arreglarlo:
// cuatro baches con 3.502 kg terminaron así.
//
// Un bache sin materia registrada:
//   · se costea en CERO al salir en seco,
//   · cuenta sus kg en el inventario pero sin valor,
//   · y arreglarlo después cuesta anular el snapshot y recostear.
//
// Por eso esto es una pantalla y no un SQL: el SQL no puede decidir
// de dónde salió el café. El selector sí muestra qué hay disponible
// en cada pool y en cada recepción.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { fmtKg2, fmtDate } from '../ui/format.js';

const ETAPAS = [
  { v: 'cereza', t: 'Cereza' },
  { v: 'despulpado', t: 'Despulpado' },
  { v: 'seco', t: 'Seco' },
];

export function materiaModal(lot) {
  return openModal((close) => cuerpo(lot, close), {
    title: `Materia de ${lot.bache_code || lot.lot_code}`,
    wide: true,
  });
}

function cuerpo(lot, close) {
  const lista = el('div', { class: 'space-y-2' });
  const resumen = el('p', { class: 'text-[11px] text-ink-500' });
  const aviso = el('div', {});
  let fuentes = [];
  let origen = { pools: [], receptions: [] };
  let cambio = false;

  const kgBache = Number(lot.kg_input_initial || 0);

  // ── El formulario de agregar ───────────────────────────────
  const selOrigen = el('select', { class: 'ctrm-select' });
  const inpKg = el('input', {
    type: 'number', min: '0', step: '0.01', class: 'ctrm-input mono',
    placeholder: 'kg netos',
  });
  const selEtapa = el('select', { class: 'ctrm-select' },
    ETAPAS.map((e) => el('option', { value: e.v }, [e.t])));
  selEtapa.value = lot.processing_stage || 'cereza';
  const agregarBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Agregar']);

  function pintarOpciones() {
    clear(selOrigen);
    selOrigen.append(
      el('option', { value: '' }, ['— Elige de dónde salió —']),
      el('option', { value: 'own' }, ['Propio de la finca']),
      ...(origen.pools || []).map((p) => el('option', { value: `pool:${p.pool_key}` },
        [`Pool ${p.pool_key}${p.kg_on_hand != null ? ` · ${fmtKg2(p.kg_on_hand)} disponibles` : ''}`])),
      ...(origen.receptions || [])
        .filter((r) => r.amount_paid_cop != null && !r.pool_key)
        .slice(0, 40)
        .map((r) => el('option', { value: `rec:${r.id}` },
          [`${r.reception_code} · ${fmtDate(r.received_date)}`])),
      el('option', { value: 'byproduct' }, ['Flotes (subproducto, costo cero)']),
    );
  }

  function pintarLista() {
    clear(lista);
    if (fuentes.length === 0) {
      lista.append(el('p', { class: 'text-[12px] text-warn',
        text: 'Este bache no tiene materia registrada. Sin ella se costea en cero al salir en seco.' }));
    } else {
      lista.append(...fuentes.map((f) => filaFuente(f)));
    }

    const suma = fuentes.reduce((s, f) => s + Number(f.kg || 0), 0);
    const falta = kgBache - suma;
    clear(resumen);
    resumen.append(
      `${fmtKg2(suma)} registrados de ${fmtKg2(kgBache)} que entraron al bache`,
      // La diferencia es lo que decide si falta algo: sin ella hay que
      // restar a mano dos cifras de cinco dígitos.
      Math.abs(falta) < 0.01
        ? el('strong', { class: 'text-ok', text: ' · cuadra' })
        : el('strong', { class: falta > 0 ? ' text-warn' : ' text-crit',
            text: falta > 0 ? ` · faltan ${fmtKg2(falta)}` : ` · sobran ${fmtKg2(-falta)}` }),
    );
    // Prellenar con lo que falta: en el caso normal es un clic.
    if (falta > 0.01 && inpKg.value === '') inpKg.value = String(Math.round(falta * 100) / 100);
  }

  function filaFuente(f) {
    const quitar = el('button', { class: 'ctrm-btn ctrm-btn-soft ctrm-btn-sm', type: 'button' }, ['Quitar']);
    quitar.addEventListener('click', async () => {
      if (!window.confirm(`¿Quitar ${fmtKg2(f.kg)} de ${etiquetaDe(f)}?`)) return;
      await withBusy(quitar, 'Quitando…', async () => {
        try {
          await api.lotSourcesDelete({ id: f.id });
          cambio = true;
          await cargar();
          toast('Materia quitada', 'ok');
        } catch (e) { toast(e.message, 'crit', 7000); }
      });
    });
    return el('div', { class: 'flex items-center justify-between gap-3 border border-sand rounded px-3 py-2' }, [
      el('div', { class: 'min-w-0' }, [
        el('p', { class: 'mono text-[12px] text-navy', text: etiquetaDe(f) }),
        el('p', { class: 'text-[10px] text-ink-500',
          text: `${fmtKg2(f.kg)} · ${f.entry_stage || '—'}${f.drawn_at ? ` · ${fmtDate(String(f.drawn_at).slice(0, 10))}` : ''}` }),
        f.notes ? el('p', { class: 'text-[10px] text-ink-300', text: f.notes }) : null,
      ].filter(Boolean)),
      quitar,
    ]);
  }

  async function cargar() {
    const [sr, pr, rr] = await Promise.all([
      api.lotSourcesList({ lot_id: lot.id }).catch(() => ({ input_sources: [] })),
      api.costPoolsList({}).catch(() => ({ pools: [] })),
      api.receptionsList({}).catch(() => ({ receptions: [] })),
    ]);
    fuentes = (sr && sr.input_sources) || [];
    origen = { pools: (pr && pr.pools) || [], receptions: (rr && rr.receptions) || [] };
    pintarOpciones();
    pintarLista();
  }

  agregarBtn.addEventListener('click', async () => {
    const val = selOrigen.value;
    if (!val) { toast('Elige de dónde salió la materia.', 'warn'); return; }
    const kg = Number(inpKg.value);
    if (!Number.isFinite(kg) || kg <= 0) { toast('Escribe los kg consumidos.', 'warn'); return; }

    const payload = { production_lot_id: lot.id, kg, entry_stage: selEtapa.value };
    if (val === 'own') payload.cost_basis = 'own';
    else if (val === 'byproduct') payload.cost_basis = 'byproduct';
    else if (val.startsWith('pool:')) {
      payload.cost_basis = 'purchase_pool';
      payload.pool_key = val.slice(5);
    } else if (val.startsWith('rec:')) {
      payload.cost_basis = 'purchase_identified';
      payload.reception_id = val.slice(4);
    }

    await withBusy(agregarBtn, 'Agregando…', async () => {
      try {
        const r = await api.lotSourcesCreate(payload);
        // El servidor avisa de un sobregiro: se muestra, no se esconde.
        if (r && r.warning) toast(r.warning, 'warn', 9000);
        cambio = true;
        inpKg.value = '';
        selOrigen.value = '';
        await cargar();
        toast('Materia registrada', 'ok');
      } catch (e) { toast(e.message, 'crit', 8000); }
    });
  });

  const cerrar = el('button', { class: 'ctrm-btn', type: 'button' }, ['Cerrar']);
  cerrar.addEventListener('click', () => close({ ok: cambio }));

  cargar();

  return el('div', { class: 'space-y-3' }, [
    el('p', { class: 'text-[11px] text-ink-500' }, [
      'Sin materia registrada el bache se costea en CERO al salir en seco, ',
      'y arreglarlo después cuesta anular el costo y recostearlo.',
    ]),
    aviso,
    el('div', {}, [resumen]),
    lista,
    el('div', { class: 'border-t border-sand pt-3 space-y-2' }, [
      el('p', { class: 'eyebrow', text: 'Agregar materia' }),
      el('div', { class: 'grid gap-2 sm:grid-cols-[1fr_130px_140px_auto]' }, [
        selOrigen, inpKg, selEtapa, agregarBtn,
      ]),
    ]),
    el('div', { class: 'flex justify-end pt-2' }, [cerrar]),
  ]);
}

function etiquetaDe(f) {
  if (f.cost_basis === 'own') return 'Propio de la finca';
  if (f.cost_basis === 'byproduct') return 'Flotes (costo cero)';
  if (f.pool_key) return `Pool ${f.pool_key}`;
  return f.reception_code || 'Recepción identificada';
}

// El cuerpo, expuesto para las pruebas: jsdom no implementa
// <dialog>.showModal, asi que abrir el modal de verdad no sirve
// para verificar lo que muestra.
export const __cuerpoParaPruebas = cuerpo;
