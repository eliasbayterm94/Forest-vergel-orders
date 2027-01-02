// Las metas de planta, mes a mes.
//
// Es lo que define CONTRA QUÉ se mide todo el tablero de KPI. Sin
// metas cargadas, el tablero puede mostrar cuánto se produjo pero no
// si alcanzó.
//
// Dos cosas que la pantalla tiene que resolver:
//
//   · Las metas llegan por TRIMESTRE (330.000 kg para Q1), pero el
//     KPI las necesita por mes. El prorrateo lo hace la pantalla, no
//     el usuario con una calculadora. Ojo: los kg se dividen entre
//     tres, los DÍAS no — una meta de 30 días no son 10 días por mes.
//
//   · La producción real se puede cargar a mano cuando el sistema no
//     la tiene completa. Exige un motivo, porque esa cifra va a
//     sustentar una conversación de desempeño.
//
// Nada se guarda a medias y nada se borra por descuido: un campo
// vacío se SALTA; para quitar una meta hay que vaciarla a propósito
// y el servidor recibe null.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
               'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TRIMESTRES = [
  { q: 1, meses: [1, 2, 3],    label: 'Q1 · ene–mar' },
  { q: 2, meses: [4, 5, 6],    label: 'Q2 · abr–jun' },
  { q: 3, meses: [7, 8, 9],    label: 'Q3 · jul–sep' },
  { q: 4, meses: [10, 11, 12], label: 'Q4 · oct–dic' },
];
const KG0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const NUM1 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });

export async function adminMetasView() {
  const hoy = new Date();
  const estado = { year: hoy.getUTCFullYear(), filas: new Map() };

  const campos = new Map();      // mes -> { kg, dias, real, motivo }
  const panel = el('div', { class: 'space-y-3' });
  const filtros = el('div', { class: 'flex flex-wrap items-end gap-4' });
  const guardarBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Guardar metas']);
  const resumen = el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-[10px]' });

  function sucio() {
    for (const [mes, c] of campos) {
      const orig = estado.filas.get(mes) || {};
      if (str(c.kg.value) !== str(orig.kg_cherry_equivalent)) return true;
      if (str(c.dias.value) !== str(orig.rotation_days)) return true;
      if (str(c.real.value) !== str(orig.kg_manual_override)) return true;
      if (str(c.motivo.value) !== str(orig.manual_reason)) return true;
    }
    return false;
  }

  function confirmarDescarte() {
    if (!sucio()) return true;
    return window.confirm(
      'Cambiaste metas sin guardar.\n\nSi recargas se pierden. ¿Seguir de todas formas?');
  }

  async function cargar() {
    try {
      const r = await api.kpiTargetsList({ year: String(estado.year) });
      if (r.table_missing) {
        clear(panel);
        panel.append(el('p', { class: 'ctrm-card ctrm-card-pad text-[12px] text-warn',
          text: 'Falta correr la migración 0057 para poder cargar metas.' }));
        return;
      }
      estado.filas = new Map((r.targets || []).map((t) => [Number(t.month), t]));
      pintar();
    } catch (e) {
      clear(panel);
      panel.append(el('p', { class: 'ctrm-card ctrm-card-pad text-[12px] text-crit', text: e.message }));
    }
  }

  function pintar() {
    clear(panel);
    campos.clear();

    const tabla = el('table', { class: 'w-full border-collapse text-[11.5px]' }, [
      el('thead', {}, [el('tr', {}, [
        th('Mes'), th('Meta kg eq.', true), th('Rotación días', true),
        th('Producción real', true), th('Motivo'),
      ])]),
      el('tbody', {}, TRIMESTRES.flatMap((t) => [
        filaTrimestre(t),
        ...t.meses.map((m) => filaMes(m)),
      ])),
      el('tfoot', {}, [filaAnio()]),
    ]);

    panel.append(
      el('div', { class: 'ctrm-card overflow-x-auto' }, [tabla]),
      el('p', { class: 'text-[10px] text-ink-300 mono mt-[6px]',
        text: 'un campo vacío no borra nada · para quitar una meta, bórrala y guarda' }),
    );
    recalcular();
  }

  /** La fila del trimestre: su total y el botón de prorratear. */
  function filaTrimestre(t) {
    const total = el('span', { class: 'mono text-[11px] text-ink-500' });
    const rot = el('span', { class: 'mono text-[11px] text-ink-500' });
    const entrada = el('input', {
      type: 'number', min: '0', step: '1000', class: 'ctrm-input mono w-32 text-right',
      placeholder: 'total del trimestre', 'aria-label': `Meta total de ${t.label}`,
    });
    // Cuatro botones que dicen lo mismo son indistinguibles para un
    // lector de pantalla, y para quien navega con teclado.
    const btn = el('button', {
      type: 'button', class: 'ctrm-btn ctrm-btn-sm',
      'aria-label': `Prorratear el total de ${t.label} entre sus tres meses`,
      'data-q': String(t.q),
    }, ['Prorratear']);
    btn.addEventListener('click', () => {
      const v = Number(entrada.value);
      if (!Number.isFinite(v) || v <= 0) { toast('Escribe el total del trimestre.', 'warn'); return; }
      // Los KG se reparten entre los tres meses. Los DÍAS no: una
      // meta de 30 días no son 10 días por mes.
      const porMes = Math.round(v / 3);
      for (const m of t.meses) campos.get(m).kg.value = String(porMes);
      entrada.value = '';
      recalcular();
      toast(`${t.label}: ${KG0.format(porMes)} kg por mes`, 'ok');
    });

    t._total = total; t._rot = rot;
    return el('tr', { class: 'bg-ink-50' }, [
      el('td', { class: 'px-2 py-[7px] eyebrow', text: t.label }),
      el('td', { class: 'px-2 py-[7px] text-right' }, [total]),
      el('td', { class: 'px-2 py-[7px] text-right' }, [rot]),
      el('td', { class: 'px-2 py-[7px] text-right', colspan: '2' }, [
        el('div', { class: 'flex items-center gap-2 justify-end' }, [entrada, btn]),
      ]),
    ]);
  }

  function filaMes(m) {
    const orig = estado.filas.get(m) || {};
    const kg = num(orig.kg_cherry_equivalent, 'Meta kg de ' + MESES[m - 1]);
    const dias = num(orig.rotation_days, 'Días de rotación de ' + MESES[m - 1]);
    const real = num(orig.kg_manual_override, 'Producción real de ' + MESES[m - 1]);
    const motivo = el('input', {
      type: 'text', class: 'ctrm-input w-full', maxlength: '200',
      value: orig.manual_reason || '',
      placeholder: 'por qué se carga a mano',
      'aria-label': 'Motivo de ' + MESES[m - 1],
    });
    // El motivo solo aplica si hay cifra a mano; se habilita solo.
    const sincronizar = () => {
      const hayReal = real.value !== '';
      motivo.disabled = !hayReal;
      motivo.placeholder = hayReal ? 'por qué se carga a mano (mín. 10)' : '—';
      if (!hayReal) motivo.value = '';
    };
    real.addEventListener('input', () => { sincronizar(); recalcular(); });
    kg.addEventListener('input', recalcular);
    dias.addEventListener('input', recalcular);
    sincronizar();

    campos.set(m, { kg, dias, real, motivo });
    return el('tr', { class: 'hover:bg-[#fcfcfa]' }, [
      el('td', { class: 'px-2 py-[7px] border-b border-ink-50 pl-5', text: MESES[m - 1] }),
      tdIn(kg), tdIn(dias), tdIn(real),
      el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [motivo]),
    ]);
  }

  function filaAnio() {
    const total = el('span', { class: 'mono text-[12px] text-navy font-semibold' });
    const rot = el('span', { class: 'mono text-[12px] text-navy font-semibold' });
    const real = el('span', { class: 'mono text-[12px] text-navy font-semibold' });
    filaAnio._t = total; filaAnio._r = rot; filaAnio._real = real;
    return el('tr', { class: 'bg-ink-50' }, [
      el('td', { class: 'px-2 py-[9px] eyebrow', text: 'Año' }),
      el('td', { class: 'px-2 py-[9px] text-right' }, [total]),
      el('td', { class: 'px-2 py-[9px] text-right' }, [rot]),
      el('td', { class: 'px-2 py-[9px] text-right' }, [real]),
      el('td', {}),
    ]);
  }

  /** Los totales se recalculan mientras se escribe, no al guardar. */
  function recalcular() {
    let anioKg = 0, anioReal = 0;
    const diasAnio = [];
    for (const t of TRIMESTRES) {
      let kg = 0; const dias = [];
      for (const m of t.meses) {
        const c = campos.get(m);
        if (!c) continue;
        const k = Number(c.kg.value); if (Number.isFinite(k)) kg += k;
        const d = Number(c.dias.value); if (Number.isFinite(d) && d > 0) dias.push(d);
        const r = Number(c.real.value); if (Number.isFinite(r)) anioReal += r;
      }
      anioKg += kg;
      if (t._total) t._total.textContent = kg > 0 ? KG0.format(kg) : '—';
      // La meta de rotación es un TECHO de días: manda la más
      // exigente del trimestre, no la suma ni el promedio.
      if (t._rot) t._rot.textContent = dias.length ? `${NUM1.format(Math.min(...dias))} d` : '—';
      diasAnio.push(...dias);
    }
    if (filaAnio._t) filaAnio._t.textContent = anioKg > 0 ? KG0.format(anioKg) : '—';
    if (filaAnio._r) filaAnio._r.textContent = diasAnio.length ? `${NUM1.format(Math.min(...diasAnio))} d` : '—';
    if (filaAnio._real) filaAnio._real.textContent = anioReal > 0 ? KG0.format(anioReal) : '—';
    pintarResumen(anioKg, diasAnio);
  }

  function pintarResumen(anioKg, diasAnio) {
    clear(resumen);
    const cargados = [...campos.values()].filter((c) => c.kg.value !== '').length;
    resumen.append(
      dato('Meta del año', anioKg > 0 ? `${KG0.format(anioKg)} kg eq.` : 'sin cargar'),
      dato('Meses con meta', `${cargados} de 12`, cargados === 12 ? 'text-ok' : 'text-warn'),
      dato('Rotación más exigente', diasAnio.length ? `${NUM1.format(Math.min(...diasAnio))} d` : '—'),
      dato('Año', String(estado.year)),
    );
  }

  async function guardar() {
    const targets = [];
    for (const [mes, c] of campos) {
      targets.push({
        month: mes,
        kg_cherry_equivalent: c.kg.value === '' ? null : c.kg.value,
        rotation_days: c.dias.value === '' ? null : c.dias.value,
        kg_manual_override: c.real.value === '' ? null : c.real.value,
        manual_reason: c.motivo.value.trim() === '' ? null : c.motivo.value.trim(),
      });
    }
    await withBusy(guardarBtn, 'Guardando…', async () => {
      try {
        const r = await api.kpiTargetsSave({ year: estado.year, targets });
        if (r.table_missing) { toast('Falta correr la migración 0057.', 'warn'); return; }
        toast(`Metas de ${estado.year} guardadas`, 'ok');
        await cargar();
      } catch (e) {
        toast(e.message, 'crit', 8000);
      }
    });
  }

  function pintarFiltros() {
    clear(filtros);
    const anios = [estado.year - 1, estado.year, estado.year + 1];
    filtros.append(
      el('div', { class: 'flex flex-col gap-[5px]' }, [
        el('span', { class: 'eyebrow', text: 'Año' }),
        el('div', { class: 'flex gap-1' }, anios.map((y) => {
          const on = y === estado.year;
          const b = el('button', { type: 'button', class: `ctrm-chip${on ? ' is-on' : ''}`,
            text: String(y), 'aria-pressed': on ? 'true' : 'false' });
          b.addEventListener('click', () => {
            if (on || !confirmarDescarte()) return;
            estado.year = y; pintarFiltros(); cargar();
          });
          return b;
        })),
      ]),
      el('div', { class: 'flex-1' }),
      guardarBtn,
    );
  }

  guardarBtn.addEventListener('click', guardar);
  const avisoSalida = (ev) => {
    if (!sucio()) return undefined;
    ev.preventDefault(); ev.returnValue = ''; return '';
  };
  window.addEventListener('beforeunload', avisoSalida);
  window.addEventListener('hashchange', function quitar() {
    window.removeEventListener('beforeunload', avisoSalida);
    window.removeEventListener('hashchange', quitar);
  });

  pintarFiltros();
  await cargar();

  return chrome(el('div', {}, [
    pageTitle('Metas de planta', 'Lo que el tablero de KPI usa para medir'),
    el('section', { class: 'ctrm-card ctrm-card-pad space-y-3' }, [filtros, resumen]),
    panel,
  ]));
}

function th(texto, derecha) {
  return el('th', {
    class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${derecha ? ' text-right' : ''}`,
    text: texto,
  });
}
function tdIn(input) {
  return el('td', { class: 'px-2 py-[7px] border-b border-ink-50 text-right' }, [input]);
}
function num(valor, etiqueta) {
  return el('input', {
    type: 'number', min: '0', class: 'ctrm-input mono w-32 text-right',
    value: valor === null || valor === undefined ? '' : String(Number(valor)),
    'aria-label': etiqueta,
  });
}
function dato(titulo, valor, tono) {
  return el('div', {}, [
    el('p', { class: 'eyebrow', text: titulo }),
    el('p', { class: `mono text-[15px] mt-[3px] ${tono || 'text-navy'}`, text: valor }),
  ]);
}
function str(v) { return v === null || v === undefined || v === '' ? '' : String(Number.isNaN(Number(v)) ? v : Number(v)); }
