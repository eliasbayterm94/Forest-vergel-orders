// El formulario de crear bache, compartido.
//
// Vive aparte porque lo usan dos pantallas: los lotes de la finca, donde
// la materia se elige con un menú, y "Cereza por procesar", donde la
// materia ya viene seleccionada y los kg y la etapa salen de ahí.
//
// Tener dos copias de este formulario sería tener dos versiones de sus
// validaciones — los tanques, los tipos de fermentación, la
// reconciliación de "Secado directo" con las horas, el equipo de secado
// obligatorio cuando la fermentación es 0 — y se desincronizarían en la
// primera corrección que se hiciera en una sola.
//
// Lo que cambia por pantalla entra por parámetros: el menú de origen
// (`origin`), los kg y la etapa prefijados (`prefill`), y qué hacer con
// la materia después de crear el bache (`onCreated`).

import { el } from '../ui/el.js';
import { toast } from '../ui/toast.js';
import { openModal } from '../ui/modal.js';
import { createCombobox, createMultiCombobox } from '../ui/combobox.js';
import { fmtKg, fmtKg2, fmtDate } from '../ui/format.js';
import { withBusy } from '../ui/busy.js';
import { api } from '../api.js';
import { infusionAmountKg } from '../infusion.js';
import { roomForAllocation, sumOtherInputs } from '../allocation.js';
import { filterOrders, effectiveReferenceId, orderAssignability } from '../order-picker.js';
import { INPUT_STAGE_DIVISORS } from './_bache-actions.js';

export const PROCESS_TYPES = ['Natural', 'Honey', 'Lavado'];

export const STAGE_OPTIONS = [
  { value: 'cereza',     label: 'Cereza fresca',  inputLabel: 'kg de cereza fresca' },
  { value: 'despulpado', label: 'Despulpado',     inputLabel: 'kg de café despulpado' },
  { value: 'seco',       label: 'Seco',           inputLabel: 'kg de café seco' },
];

export function stageInputLabelOf(stage) {
  return (STAGE_OPTIONS.find((s) => s.value === stage) || {}).inputLabel || 'kg de café';
}

export function stageHintEmpty(stage) {
  const div = INPUT_STAGE_DIVISORS[stage];
  return `Verde esperado: ÷ ${div.toFixed(2)}`;
}

function labelled(label, child) {
  return el('div', {}, [
    el('label', { class: 'ctrm-label', text: label }),
    child,
  ]);
}

export function openLotFormModal(opts = {}) {
  const {
    refs = [], varieties = [], tanks = [], fermTypes = [], infusions = [],
    // origin: { pools, receptions } muestra el menú "¿de dónde sale la
    // materia?"; null lo oculta — en "Cereza por procesar" la materia
    // ya viene seleccionada.
    origin = null,
    // prefill: { processing_stage, kg, lockStageAndKg } para cuando los
    // kg y la etapa los decide la pantalla, no el formulario.
    prefill = null,
    // onCreated(lot, { entry_stage, kg }) — cada pantalla registra las
    // fuentes de materia a su manera.
    onCreated = null,
    title = 'Nuevo lote',
    submitLabel = 'Crear lote',
    intro = null,
  } = opts;

  let allInfusions = [...infusions];
  const lockedKg = !!(prefill && prefill.lockStageAndKg);

  return openModal(({ close }) => {
      let chosenRef = null;
      let chosenStage = (prefill && prefill.processing_stage) || 'cereza';
      let candidateOrders = [];      // lazy-loaded when reference + process settle
      const assignmentInputs = new Map();   // order_id → input element

      const bacheInput = el('input', {
        type: 'text', placeholder: 'Ej: B-23, BACHE-2026-04',
        class: 'ctrm-input mono uppercase',
        maxlength: '60', required: 'true',
      });

      const refCombo = createCombobox({
        placeholder: 'Buscar referencia...',
        items: refs,
        onChange: (item) => {
          chosenRef = item;
          if (item?.process_type) procSelect.value = item.process_type;
          if (item?.fermentation_hours != null && fermInput.value === '') {
            fermInput.value = String(item.fermentation_hours);
          }
          if (item?.prefermentation_hours != null && prefermInput.value === '') {
            prefermInput.value = String(item.prefermentation_hours);
          }
          maybeRefreshCandidates();
        },
        onCreate: async (text) => {
          const name = (text || '').trim();
          if (!name) return null;
          try {
            const r = await api.referenceSave({
              name,
              process_type: procSelect.value || null,
              fermentation_hours: fermInput.value === '' ? null : Number(fermInput.value),
              prefermentation_hours: prefermInput.value === '' ? null : Number(prefermInput.value),
            });
            toast(`Referencia "${r.reference.name}" lista`, 'success');
            // Append to local list y refrescar el combo
            if (!refs.some((x) => x.id === r.reference.id)) {
              refs.push(r.reference);
              refs.sort((a, b) => a.name.localeCompare(b.name));
              refCombo.setItems(refs);
            }
            return r.reference;
          } catch (e) { toast(e.message, 'error'); return null; }
        },
        createLabel: '+ Usar este nombre como nueva referencia',
      });

      const procSelect = el('select', { class: 'ctrm-select' }, [
        el('option', { value: '', disabled: true, selected: true }, ['Selecciona proceso...']),
        ...PROCESS_TYPES.map((p) => el('option', { value: p }, [p])),
      ]);
      procSelect.addEventListener('change', () => {
        maybeRefreshCandidates();
        // El proceso decide sobre qué peso va el % de infusión.
        refreshInfusionHint();
      });

      // Tipo de café — segmented control. min-w-0 + text wrap por si la
      // pantalla es muy angosta (mobile <340px) para no desbordar la card.
      const stageButtons = STAGE_OPTIONS.map((opt) => el('button', {
        type: 'button',
        class: `ctrm-btn flex-1 min-w-0 uppercase tracking-eyebrow text-[10px] px-2 ${opt.value === chosenStage ? 'ctrm-btn-primary' : 'ctrm-btn-soft'}`,
        style: 'white-space:normal;line-height:1.15;',
        onClick: () => {
          // En "Cereza por procesar" la etapa la fija el material
          // seleccionado: cambiarla acá dejaría el rendimiento esperado
          // calculado con el divisor equivocado.
          if (lockedKg) return;
          chosenStage = opt.value; refreshStageUI();
        },
      }, [opt.label]));

      const kgInput = el('input', {
        type: 'number', min: '0', step: '0.01',
        class: `ctrm-input mono${lockedKg ? ' bg-cream' : ''}`,
        value: prefill && prefill.kg != null ? String(prefill.kg) : '',
      });
      if (lockedKg) kgInput.setAttribute('readonly', 'true');
      const kgLabelEl = el('label', { class: 'ctrm-label', text: stageInputLabelOf(chosenStage) });
      const kgGreenHint = el('p', { class: 'ctrm-hint', text: stageHintEmpty(chosenStage) });
      const recomputeGreen = () => {
        const v = Number(kgInput.value || 0);
        const div = INPUT_STAGE_DIVISORS[chosenStage];
        kgGreenHint.textContent = v > 0
          ? `Verde esperado: ${fmtKg(v / div)}  (÷ ${div.toFixed(2)})`
          : stageHintEmpty(chosenStage);
      };
      kgInput.addEventListener('input', recomputeGreen);

      function refreshStageUI() {
        stageButtons.forEach((btn, i) => {
          const opt = STAGE_OPTIONS[i];
          btn.className = `ctrm-btn flex-1 uppercase tracking-eyebrow text-[10px] ${opt.value === chosenStage ? 'ctrm-btn-primary' : 'ctrm-btn-soft'}`;
        });
        kgLabelEl.textContent = stageInputLabelOf(chosenStage);
        recomputeGreen();
        // La etapa también decide la base del % de infusión.
        refreshInfusionHint();
      }

      const startInput = el('input', {
        type: 'date', value: new Date().toISOString().slice(0, 10),
        class: 'ctrm-input',
      });

      const fermInput = el('input', {
        type: 'number', min: '0', step: '0.5', value: '0',
        placeholder: '0 = entra directo a Secado',
        class: 'ctrm-input mono',
      });
      // ¿De dónde sale la materia? Un solo menú: en el caso normal es
      // un clic, no una decisión. Alimenta el costeo (migración 0051);
      // si no hay nada configurado, el bache se crea igual.
      const originSelect = !origin ? null : el('select', { class: 'ctrm-select' }, [
        el('option', { value: '', selected: true }, ['— Sin registrar —']),
        el('option', { value: 'own' }, ['Propio de la finca']),
        ...(origin.pools || []).map((p) => el('option', { value: `pool:${p.pool_key}` },
          [`Pool ${p.pool_key}`])),
        ...(origin.receptions || []).filter((r) => r.amount_paid_cop != null && !r.pool_key)
          .slice(0, 30)
          .map((r) => el('option', { value: `rec:${r.id}` },
            [`${r.reception_code} · ${r.received_date}`])),
        el('option', { value: 'byproduct' }, ['Flotes (subproducto, costo cero)']),
      ]);
      const originKgInput = !origin ? null : el('input', {
        type: 'number', min: '0', step: '0.01', placeholder: 'kg netos consumidos',
        class: 'ctrm-input mono',
      });
      // Por defecto consume lo mismo que pesó el bache: lo normal.
      //
      // El sync corre en CADA tecla de kgInput. Mirar solo si el campo
      // está vacío lo rompía: al teclear "85", el "8" lo llenaba y el
      // "5" ya no actualizaba, así que quedaba en 8. Eso dejó 36 baches
      // con la materia declarada en 1-9 kg contra lotes de 18 a 630, y
      // su costo salió ~46 veces por debajo. Hay que seguir si el
      // usuario lo tocó, no si tiene algo escrito.
      let originKgTouched = false;
      if (originKgInput) {
        originKgInput.addEventListener('input', () => { originKgTouched = true; });
      }
      const syncOriginKg = () => {
        if (!originKgInput || originKgTouched) return;
        originKgInput.value = kgInput.value;
      };

      // Prefermentación: horas ANTES de que arranque la fermentación
      // inicial. Descriptivo — no mueve el estado del bache.
      const prefermInput = el('input', {
        type: 'number', min: '0', step: '0.5',
        placeholder: 'Opcional',
        class: 'ctrm-input mono',
      });
      // Sección que aparece cuando fermentation_hours === 0
      // (skip-fermentation → lote nace en Drying directo).
      const dryingStartTimeInput = el('input', {
        type: 'datetime-local',
        class: 'ctrm-input mono text-[12px]',
      });
      const dryingTanksLoaderHint = el('span', { class: 'text-[10px] text-ink-300 italic', text: 'Cargando…' });
      let dryingCombo = null;
      // Cargamos los tipos de secado solo si se va a usar (skip-ferm).
      let dryingTypesLoaded = false;
      const dryingTanksWrap = el('div', { class: 'min-h-[40px]' }, [dryingTanksLoaderHint]);
      const ensureDryingTypesLoaded = async () => {
        if (dryingTypesLoaded) return;
        dryingTypesLoaded = true;
        let types = [];
        try {
          const r = await api.dryingTypesList({});
          types = (r && r.drying_types) || [];
        } catch { types = []; }
        const items = types.map((t) => ({ id: t.id, name: t.name }));
        dryingCombo = createMultiCombobox({
          placeholder: items.length > 0 ? 'Equipo / lugar de secado…' : 'Sin tipos (admin en /admin/config)',
          items,
        });
        dryingTanksWrap.replaceChildren(dryingCombo.el);
      };
      const skipSection = el('div', {
        class: 'p-3 rounded-md border border-warn/40 bg-warn/5 space-y-2',
        style: 'display:none;',
      }, [
        el('p', { class: 'text-[11px] text-warn font-semibold',
          text: '⚠ Como las horas de fermentación son 0, el bache entrará directo a Secado.' }),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Equipo / lugar de secado *' }),
          dryingTanksWrap,
        ]),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Hora exacta de inicio de secado (opcional)' }),
          dryingStartTimeInput,
        ]),
      ]);
      kgInput.addEventListener('input', syncOriginKg);
      fermInput.addEventListener('input', () => {
        const v = Number(fermInput.value);
        if (Number.isFinite(v) && v === 0) {
          skipSection.style.display = '';
          ensureDryingTypesLoaded();
        } else {
          skipSection.style.display = 'none';
        }
      });

      const vCombo = createMultiCombobox({
        placeholder: 'Variedades...',
        items: varieties,
        onCreate: async (text) => {
          try {
            const r = await api.varietyAdd(text);
            toast(`Variedad creada: ${r.variety.name}`, 'success');
            return r.variety;
          } catch (e) { toast(e.message, 'error'); return null; }
        },
        createLabel: '+ Crear variedad',
      });

      // Tanques de fermentación (multi-select, sin onCreate — el
      // admin los gestiona en /admin/config).
      const tanksCombo = createMultiCombobox({
        placeholder: tanks.length > 0 ? 'Selecciona tanques…' : 'Sin tanques configurados (admin en /admin/config)',
        items: tanks,
      });

      // Tipos de fermentación (multi-select).
      const fermTypesCombo = createMultiCombobox({
        placeholder: fermTypes.length > 0 ? 'Tipos de fermentación…' : 'Sin tipos configurados (admin en /admin/config)',
        items: fermTypes,
      });

      // Infusion: combobox opcional + input % que aparece solo cuando
      // hay infusion elegida. La masa base para el calculo es el kg
      // del stage de entrada (kgInput).
      let chosenInfusion = null;
      const infusionPctInput = el('input', {
        type: 'number', min: '0.5', step: '0.5', max: '100',
        placeholder: '% sobre el peso del café',
        class: 'ctrm-input mono',
      });
      const infusionHint = el('p', { class: 'ctrm-hint mt-1' });
      const refreshInfusionHint = () => {
        const pct = Number(infusionPctInput.value || 0);
        // El % va sobre el peso que de verdad toca la infusión: en
        // Honey entrando en cereza, el despulpado (cereza / 2.1).
        const r = infusionAmountKg(kgInput.value, pct, chosenStage, procSelect.value);
        if (!chosenInfusion) {
          infusionHint.textContent = 'Opcional. Si se llena, también pide el % sobre el peso del café.';
        } else if (r.kg > 0) {
          infusionHint.textContent = `${chosenInfusion.name} ${pct}% sobre ${fmtKg(r.base)}`
            + (r.divided ? ' despulpados (cereza ÷ 2.1)' : '')
            + ` → ${fmtKg(r.kg)} de insumo`;
        } else {
          infusionHint.textContent = `${chosenInfusion.name}: ingresa el % para ver la cantidad de insumo.`;
        }
      };
      infusionPctInput.addEventListener('input', refreshInfusionHint);
      const infusionWrap = el('div', { hidden: 'true' }, [
        el('label', { class: 'ctrm-label', text: '% de infusión' }),
        infusionPctInput,
        infusionHint,
      ]);
      const infusionCombo = createCombobox({
        placeholder: 'Buscar infusión... (opcional)',
        items: allInfusions,
        onChange: (item) => {
          chosenInfusion = item || null;
          if (chosenInfusion) infusionWrap.removeAttribute('hidden');
          else {
            infusionWrap.setAttribute('hidden', 'true');
            infusionPctInput.value = '';
          }
          refreshInfusionHint();
        },
        onCreate: async (name) => {
          try {
            const r = await api.infusionAdd(name.trim());
            allInfusions = [...allInfusions, r.infusion]
              .sort((a, b) => a.name.localeCompare(b.name));
            infusionCombo.setItems(allInfusions);
            toast(`Infusión "${r.infusion.name}" lista`, 'success');
            return r.infusion;
          } catch (e) { toast(e.message, 'error'); return null; }
        },
        createLabel: '+ Crear infusión',
      });
      refreshInfusionHint();
      // Si cambia kgInput, recalcular el hint
      kgInput.addEventListener('input', refreshInfusionHint);

      const notesInput = el('textarea', {
        rows: '2',
        class: 'ctrm-textarea',
      });

      // Optional assignments section
      const assignWrap = el('div', { class: 'space-y-1.5' }, [
        el('p', { class: 'ctrm-hint', text: 'Selecciona el proceso para ver los pedidos compatibles.' }),
      ]);

      async function maybeRefreshCandidates() {
        if (!procSelect.value) {
          assignWrap.innerHTML = '';
          assignWrap.append(el('p', { class: 'ctrm-hint', text: 'Selecciona proceso para ver pedidos compatibles.' }));
          return;
        }
        // Sin referencia ya NO se corta: se traen todos los pedidos del
        // proceso. La base lo permite desde la migración 0023 — un bache
        // sin referencia adopta la del primer pedido al que se le asigna
        // algo —, solo que la pantalla nunca lo expuso y había que saber
        // la referencia antes de ver un solo pedido.
        try {
          // Trae todos los lots (incluyendo Delivered) para que el
          // remaining_kg del pedido refleje las asignaciones que ya
          // se cubrieron desde lotes pasados.
          const query = {
            status: 'Accepted,PartiallyAccepted,InProduction,Completed',
            process_type: procSelect.value,
          };
          if (chosenRef) query.reference_id = chosenRef.id;
          const [r, allLotsRes] = await Promise.all([
            api.ordersList(query),
            api.lotsList({}),
          ]);
          const allLots = allLotsRes.lots || [];
          const allocByOrder = new Map();
          for (const ll of allLots) {
            for (const a of ll.assignments || []) {
              allocByOrder.set(a.demand_order_id, (allocByOrder.get(a.demand_order_id) || 0) + Number(a.kg_green_allocated || 0));
            }
          }
          candidateOrders = (r.orders || []).map((o) => {
            const allocated = allocByOrder.get(o.id) || 0;
            const remaining = Math.max(0, Number(o.kg_green_accepted || 0) - allocated);
            return { ...o, allocated_kg: allocated, remaining_kg: remaining };
          });
          // Aun con remaining = 0 el pedido es candidato (se asigna como excedente).
          renderCandidates();
        } catch (e) {
          assignWrap.innerHTML = '';
          assignWrap.append(el('p', { class: 'text-[12px] text-crit', text: e.message }));
        }
      }

      // Lo que cabe en una fila sin pasarse. Acá el tope del bache es
      // el verde ESPERADO, porque el bache todavía no existe.
      function roomForOrder(orderId, orderRemaining) {
        return roomForAllocation({
          orderRemaining,
          lotRemaining: Number(kgInput.value || 0) / INPUT_STAGE_DIVISORS[chosenStage],
          otherAllocations: sumOtherInputs(assignmentInputs, orderId),
        });
      }

      // Lo que el operario escribió en el buscador. Vive fuera de
      // renderCandidates para que repintar no lo borre.
      let orderQuery = '';
      const orderSearch = el('input', {
        type: 'search', class: 'ctrm-input', placeholder: 'Buscar pedido, referencia o cliente…',
      });
      orderSearch.addEventListener('input', () => {
        orderQuery = orderSearch.value;
        renderCandidates();
      });

      // La referencia a la que ya quedó comprometido el bache: la
      // elegida arriba, o la del primer pedido con kg escritos. Mezclar
      // referencias en un bache lo rechaza el trigger, así que la
      // pantalla lo dice antes de intentarlo.
      function currentAllocations() {
        const m = new Map();
        for (const [oid, inp] of assignmentInputs) m.set(oid, Number(inp.value || 0));
        return m;
      }

      function renderCandidates() {
        const previous = currentAllocations();
        assignWrap.innerHTML = '';
        assignmentInputs.clear();

        if (candidateOrders.length === 0) {
          assignWrap.append(el('p', { class: 'ctrm-hint',
            text: chosenRef
              ? 'No hay pedidos de esta referencia con este proceso.'
              : 'No hay pedidos activos con este proceso.' }));
          return;
        }

        const refId = effectiveReferenceId({
          lotReferenceId: chosenRef ? chosenRef.id : null,
          orders: candidateOrders,
          allocations: previous,
        });
        const refName = refId
          ? ((candidateOrders.find((x) => x.reference_id === refId) || {}).reference_name
             || (chosenRef && chosenRef.name) || null)
          : null;

        // El buscador solo tiene sentido si hay varios de donde escoger.
        if (candidateOrders.length > 4) assignWrap.append(orderSearch);

        const shown = filterOrders(candidateOrders, orderQuery);
        if (shown.length === 0) {
          assignWrap.append(el('p', { class: 'ctrm-hint',
            text: `Ningún pedido coincide con "${orderQuery}".` }));
          return;
        }

        for (const o of shown) {
          const inp = el('input', {
            type: 'number', step: '0.01', min: '0', max: String(o.remaining_kg),
            placeholder: '0',
            class: 'ctrm-input mono w-24 text-right py-1',
          });
          assignmentInputs.set(o.id, inp);
          // Restaurar lo que ya estaba escrito: repintar por el buscador
          // o por un cambio de referencia no puede perder la selección.
          const prev = previous.get(o.id);
          if (Number(prev) > 0) inp.value = String(prev);

          // Mezclar referencias en un bache lo rechaza el trigger.
          const can = orderAssignability(o, { effectiveRefId: refId, effectiveRefName: refName });
          if (!can.assignable) {
            inp.setAttribute('disabled', 'true');
            inp.value = '';
          }

          // El disponible casi nunca es redondo. Escribir a mano el
          // número que se ve redondeado es lo que hacía que el backend
          // rechazara la asignación por centavos de kg.
          const fillBtn = el('button', {
            class: 'ctrm-btn ctrm-btn-soft ctrm-btn-xs', type: 'button',
            title: 'Asignar todo lo que cabe, con sus decimales',
            onClick: () => {
              const room = roomForOrder(o.id, o.remaining_kg);
              inp.value = room > 0 ? room.toFixed(2) : '0';
              // Escribir kg especializa el bache: hay que repintar para
              // bloquear las otras referencias.
              renderCandidates();
            },
          }, ['Llenar']);
          if (!can.assignable) fillBtn.setAttribute('disabled', 'true');
          // Lo mismo al escribir a mano, pero sin repintar en cada tecla.
          inp.addEventListener('change', () => renderCandidates());
          assignWrap.append(el('div', {
            class: 'flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-sand '
                 + `last:border-b-0${can.assignable ? '' : ' opacity-50'}`,
          }, [
            el('div', { class: 'min-w-0 flex-1' }, [
              el('div', { class: 'flex items-center gap-2 mb-0.5' }, [
                el('span', { class: 'ctrm-code', text: o.order_code }),
                el('span', { class: 'text-[12px] text-ink-700 truncate', text: o.reference_name || '' }),
                o.client_name
                  ? el('span', { class: 'text-[11px] text-ink-500 truncate', text: o.client_name })
                  : null,
              ]),
              can.assignable
                ? el('div', { class: 'text-[11px] text-ink-500 font-mono' }, [
                    `Aceptado ${fmtKg2(o.kg_green_accepted)} · Asignado ${fmtKg2(o.allocated_kg)} · `,
                    el('strong', { class: 'text-ink-700' }, [`Disponible ${fmtKg2(o.remaining_kg)}`]),
                    ` · Entrega ${fmtDate(o.max_delivery_date)}`,
                  ])
                // El motivo, no solo el bloqueo: sin él la pregunta es
                // por qué no se puede escribir en esa fila.
                : el('div', { class: 'text-[11px] text-crit', text: can.reason }),
            ]),
            el('div', { class: 'flex items-center gap-1' }, [inp, fillBtn]),
          ]));
        }
        assignWrap.append(el('p', { class: 'ctrm-hint mt-2',
          text: refName
            ? `Opcional. Este bache quedó en ${refName}: solo admite pedidos de esa referencia.`
            : 'Opcional: indica cuántos kg verde se asignan a cada pedido. El bache adopta la '
              + 'referencia del primero al que le pongas kg.' }));
      }

      const body = el('div', { class: 'space-y-3' }, [
        intro ? el('p', { class: 'text-[12px] text-ink-500', text: intro }) : null,
        el('div', {}, [
          el('label', { class: 'ctrm-label' }, [
            'Código de bache ',
            el('span', { class: 'ctrm-req', text: '*' }),
          ]),
          bacheInput,
          el('p', { class: 'ctrm-hint', text: 'Único por lote. La finca lo asigna a la llegada de la cereza.' }),
        ]),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Referencia (opcional)' }),
          refCombo.el,
          el('p', { class: 'ctrm-hint',
            text: 'Si no la conoces aún, deja en blanco. El bache adoptará la referencia cuando lo asignes al primer pedido.' }),
        ]),
        labelled('Proceso', procSelect),

        // Stage selector
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Tipo de café' }),
          el('div', { class: 'flex gap-2' }, stageButtons),
        ]),

        // kg input + auto green hint
        el('div', {}, [
          kgLabelEl,
          kgInput,
          kgGreenHint,
        ]),

        labelled('Fecha de inicio', startInput),
        labelled('Horas de fermentación *', fermInput),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Horas de prefermentación' }),
          prefermInput,
          el('p', { class: 'ctrm-hint', text: 'Horas que se deja prefermentando antes de la fermentación inicial. Opcional: déjalo vacío si no aplica.' }),
        ]),
        origin ? el('div', {}, [
          el('label', { class: 'ctrm-label', text: '¿De dónde sale la materia?' }),
          el('div', { class: 'grid grid-cols-[1fr_140px] gap-2' }, [originSelect, originKgInput]),
          el('p', { class: 'ctrm-hint', text: 'Para el costeo. Si lo dejas sin registrar, el bache se crea igual pero no se podrá costear hasta que lo completes.' }),
        ]) : null,
        skipSection,
        el('div', {}, [
          el('label', { class: 'ctrm-label' }, [
            'Variedades ',
            el('span', { class: 'ctrm-req', text: '*' }),
          ]),
          vCombo.el,
          el('p', { class: 'ctrm-hint', text: 'Al menos una variedad.' }),
        ]),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Tanques de fermentación' }),
          tanksCombo.el,
          el('p', { class: 'ctrm-hint', text: 'Selecciona uno o más. Administra los disponibles en /admin/config.' }),
        ]),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Tipos de fermentación' }),
          fermTypesCombo.el,
          el('p', { class: 'ctrm-hint', text: 'Métodos aplicados durante la fermentación (Aeróbico, Anaeróbico, etc).' }),
        ]),
        el('div', {}, [
          el('label', { class: 'ctrm-label', text: 'Infusión (opcional)' }),
          infusionCombo.el,
        ]),
        infusionWrap,
        labelled('Notas', notesInput),

        // Optional pre-assignment
        el('div', { class: 'pt-3 border-t border-sand' }, [
          el('label', { class: 'ctrm-label', text: 'Asignar a pedidos (opcional)' }),
          el('div', { class: 'max-h-[40vh] overflow-y-auto' }, [assignWrap]),
        ]),

        el('div', { class: 'flex justify-end gap-2 pt-3 border-t border-sand' }, [
          el('button', { class: 'ctrm-btn ctrm-btn-ghost', type: 'button', onClick: () => close(null) }, ['Cancelar']),
          el('button', {
            class: 'ctrm-btn ctrm-btn-primary',
            type: 'button',
            onClick: async (e) => {
              const btn = e.currentTarget;
              const bacheCode = bacheInput.value.trim();
              if (!bacheCode) { toast('Falta código de bache', 'warning'); return; }
              if (!procSelect.value) { toast('Selecciona proceso', 'warning'); return; }
              const kg = Number(kgInput.value);
              if (!(kg > 0)) { toast(`${stageInputLabelOf(chosenStage)}: valor inválido`, 'warning'); return; }
              if (!startInput.value) { toast('Falta fecha de inicio', 'warning'); return; }
              if (vCombo.getValues().length === 0) {
                toast('Selecciona al menos una variedad', 'warning'); return;
              }

              // Collect assignments (filter out empty / zero rows)
              const initial_assignments = [];
              for (const [orderId, inp] of assignmentInputs) {
                const v = Number(inp.value || 0);
                if (v > 0) initial_assignments.push({ demand_order_id: orderId, kg_green_allocated: v });
              }

              // Local validation: total allocations ≤ kg verde esperado
              const greenExpected = kg / INPUT_STAGE_DIVISORS[chosenStage];
              const totalAlloc = initial_assignments.reduce((s, a) => s + a.kg_green_allocated, 0);
              if (totalAlloc > greenExpected + 0.001) {
                toast(`Asignaciones (${fmtKg2(totalAlloc)}) exceden verde esperado (${fmtKg2(greenExpected)})`, 'warning', 4500);
                return;
              }

              // Validacion infusion: si hay infusion, debe haber pct > 0
              const infusionPct = chosenInfusion ? Number(infusionPctInput.value) : null;
              if (chosenInfusion && (!Number.isFinite(infusionPct) || infusionPct <= 0 || infusionPct > 100)) {
                toast('Infusión: indica un % entre 0 y 100', 'warning');
                return;
              }

              try {
                const fermHoursNum = fermInput.value === '' ? 0 : Number(fermInput.value);
                if (!Number.isFinite(fermHoursNum) || fermHoursNum < 0) {
                  toast('Horas de fermentación: indica un número ≥ 0', 'warning'); return;
                }
                // Si skip-fermentation: drying locations es obligatorio.
                const skipFerm = fermHoursNum === 0;
                let dryingLocs = [];
                if (skipFerm) {
                  dryingLocs = dryingCombo ? dryingCombo.getValues().map((d) => d.name) : [];
                  if (dryingLocs.length === 0) {
                    toast('Con 0h de fermentación, selecciona al menos un equipo de secado', 'warning', 4500);
                    return;
                  }
                }
                const localToIso = (v) => v ? new Date(v).toISOString() : null;
                const r = await withBusy(btn, 'Creando lote…', () => api.lotCreate({
                  bache_code: bacheCode,
                  reference_id: chosenRef ? chosenRef.id : null,
                  process_type: procSelect.value,
                  processing_stage: chosenStage,
                  kg_input_amount: kg,
                  start_date: startInput.value,
                  fermentation_hours: fermHoursNum,
                  prefermentation_hours: prefermInput.value === '' ? null : Number(prefermInput.value),
                  variety_ids: [...new Set(vCombo.getValues().map((v) => v.id))],
                  fermentation_tanks: tanksCombo.getValues().map((t) => t.name),
                  fermentation_types: fermTypesCombo.getValues().map((t) => t.name),
                  drying_locations: skipFerm ? dryingLocs : undefined,
                  drying_start_at: skipFerm ? (localToIso(dryingStartTimeInput.value) || undefined) : undefined,
                  notes: notesInput.value || null,
                  infusion_id: chosenInfusion ? chosenInfusion.id : null,
                  infusion_pct: chosenInfusion ? infusionPct : null,
                  initial_assignments,
                }));
                const lotInfo = r && r.lot;
                const code = (lotInfo && (lotInfo.bache_code || lotInfo.lot_code)) || bacheCode;

                // La materia se registra en una llamada aparte, a
                // propósito: así la creación del bache no cambia en nada
                // y un fallo acá no pierde el bache — queda listable en
                // "lotes sin fuente" y se completa después. Cada pantalla
                // lo hace a su manera: el menú de origen acá, la
                // selección múltiple en "Cereza por procesar".
                if (onCreated && lotInfo && lotInfo.id) {
                  try {
                    await onCreated(lotInfo, { entry_stage: chosenStage, kg });
                  } catch (e) {
                    toast(`Bache ${code} creado, pero no se registró el origen de la materia: ${e.message}. `
                      + 'Complétalo desde el bache.', 'warning', 9000);
                  }
                } else if (originSelect && originSelect.value && lotInfo && lotInfo.id) {
                  const originKg = Number(originKgInput.value) || kg;
                  const payload = {
                    production_lot_id: lotInfo.id,
                    kg: originKg,
                    entry_stage: chosenStage,
                  };
                  const originVal = originSelect.value;
                  if (originVal === 'own') payload.cost_basis = 'own';
                  else if (originVal === 'byproduct') payload.cost_basis = 'byproduct';
                  else if (originVal.startsWith('pool:')) {
                    payload.cost_basis = 'purchase_pool';
                    payload.pool_key = originVal.slice(5);
                  } else if (originVal.startsWith('rec:')) {
                    payload.cost_basis = 'purchase_identified';
                    payload.reception_id = originVal.slice(4);
                  }
                  try {
                    const sr = await api.lotSourcesCreate(payload);
                    if (sr && sr.warning) toast(sr.warning, 'warning', 9000);
                  } catch (e) {
                    toast(`Bache ${code} creado, pero no se registró el origen de la materia: ${e.message}. `
                      + 'Complétalo desde el bache.', 'warning', 9000);
                  }
                }
                const assignedCount = ((r && r.assignments) || []).length;
                toast(`Lote ${code} creado${assignedCount ? ` · ${assignedCount} pedido(s) asignado(s)` : ''}`, 'success');
                // Quien llama recarga su propia pantalla al resolverse.
                close({ ok: true, lot: lotInfo });
              } catch (e) {
                console.error('lotCreate failed', e, e?.detail);
                const detail = e?.detail && typeof e.detail === 'object'
                  ? ` (${e.detail.detail || e.detail.message || e.code || ''})`
                  : '';
                toast(`No se pudo crear el lote: ${e.message || 'error desconocido'}${detail}`, 'error', 8000);
              }
            },
          }, [submitLabel]),
        ]),
      ]);

      refreshStageUI();
      return body;
    }, { title, wide: true });

}
