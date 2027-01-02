// El centro de costeo.
//
// Todo lo que no tiene costo, agrupado por POR QUÉ. Una lista de 292
// baches no dice qué hacer; cinco causas con su acción, sí — y cada
// una se arregla distinto.
//
// Las causas tienen ORDEN. Una mezcla no se puede costear hasta que
// sus componentes lo estén, y un bache sin materia no se puede
// recostear por mucho que se insista. La pantalla lo dice en vez de
// dejar que alguien choque contra el error.

import { el, clear, etiquetarFila } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2, fmtDate } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { materiaModal } from './_materia-modal.js';

const NUM0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });

export async function adminCosteoView() {
  const estado = { causa: null, sel: new Set(), datos: null };
  const panel = el('div', { class: 'space-y-3' });

  async function cargar() {
    try {
      const r = await api.costingCenter({});
      estado.datos = r;
      // Al recargar, la causa elegida puede haber quedado vacía: se
      // salta a la primera que tenga algo, en vez de dejar la
      // pantalla en blanco sin decir por qué.
      const viva = (r.causas || []).find((c) => c.clave === estado.causa && c.baches > 0);
      if (!viva) estado.causa = (r.causas || []).find((c) => c.baches > 0)?.clave || null;
      estado.sel.clear();
      pintar();
    } catch (e) {
      clear(panel);
      panel.append(el('p', { class: 'ctrm-card ctrm-card-pad text-[12px] text-crit', text: e.message }));
    }
  }

  function pintar() {
    clear(panel);
    const d = estado.datos || {};
    const causas = d.causas || [];
    if (d.total_sin_costear === 0) {
      panel.append(el('div', { class: 'ctrm-card ctrm-card-pad' }, [
        el('p', { class: 'text-[13px] text-ok font-semibold', text: 'Todo costeado.' }),
        el('p', { class: 'text-[11px] text-ink-500 mt-1',
          text: 'Ningún bache queda sin costo. Los que están en proceso se costean solos al salir en seco.' }),
      ]));
      return;
    }
    panel.append(tarjetaCausas(causas, d), ...(estado.causa ? tablaDe(causas) : []));
  }

  function tarjetaCausas(causas, d) {
    const totalBaches = d.total_sin_costear || 0;
    const filas = causas.map((c) => {
      const on = c.clave === estado.causa;

      // La accion de la causa ES un boton (o un enlace). Por eso la
      // FILA no puede serlo: un <button> o un <a> dentro de otro
      // <button> es HTML invalido, y WebKit lo reubica y lo termina
      // dibujando encima del resto. Elegir la causa es su propio
      // boton, hermano de la accion, no su padre.
      // NO es un <button>. WebKit no calcula bien el alto de un
      // <button> que contiene maquetacion, y el contenido se le sale
      // por debajo: en el iPhone la accion quedaba dibujada sobre la
      // linea de kg. Un <div> se mide igual en todos los motores.
      const vivo = c.baches > 0;
      const sel = el('div', {
        class: 'c-sel',
        role: 'button',
        tabindex: vivo ? '0' : '-1',
        'aria-pressed': on ? 'true' : 'false',
        'aria-disabled': vivo ? 'false' : 'true',
      }, [
        // Y el <span> interno tampoco sobra: WebKit ignora
        // display:grid y flex en un <button> y encina los hijos.
        el('span', { class: 'c-in' }, [
          el('span', { class: 'c-num', text: String(c.orden) }),
          el('span', { class: 'c-tit' }, [c.titulo, el('small', { class: 'c-det', text: c.detalle })]),
          el('span', { class: 'c-nb', 'data-label': c.baches === 1 ? 'bache' : 'baches',
            text: NUM0.format(c.baches) }),
          el('span', { class: 'c-kg', text: kgDe(c) }),
        ]),
      ]);
      if (vivo) {
        const elegir = () => { estado.causa = c.clave; estado.sel.clear(); pintar(); };
        sel.addEventListener('click', elegir);
        // Un <div role="button"> no responde solo al teclado.
        sel.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); elegir(); }
        });
      }
      return el('div', { class: `ctrm-causa${on ? ' is-on' : ''}` }, [
        sel,
        el('span', { class: 'c-ac' }, [botonCausa(c)]),
      ]);
    });

    // La nota de dependencia va bajo las mezclas: son las únicas que
    // se destraban solas al resolver las otras.
    const mezclas = causas.find((c) => c.clave === 'mezcla_bloqueada');
    const i = causas.indexOf(mezclas);
    if (mezclas && mezclas.baches > 0 && i >= 0) {
      filas.splice(i + 1, 0, el('p', { class: 'ctrm-dep',
        text: '↑ se destraban solas al resolver 1, 2 y 4' }));
    }

    return el('div', { class: 'ctrm-card overflow-hidden' }, [
      el('div', { class: 'flex justify-between items-baseline gap-3 px-[18px] py-[13px] border-b border-sand flex-wrap' }, [
        el('div', {}, [
          el('p', { class: 'eyebrow', text: 'Sin costear' }),
          el('p', { class: 'text-[11px] text-ink-500 mt-[2px]',
            text: `${NUM0.format(totalBaches)} ${totalBaches === 1 ? 'bache' : 'baches'}` }),
        ]),
        d.hay_tarifas === false
          ? el('a', { class: 'ctrm-pill crit', href: '#/admin/config',
              text: 'no hay ninguna tarifa creada' })
          : el('span', { class: 'ctrm-pill crit', text: 'valor desconocido' }),
      ]),
      ...filas,
    ]);
  }

  function botonCausa(c) {
    if (c.baches === 0) return el('span', { class: 'ctrm-pill ok', text: 'nada pendiente' });
    if (c.accion === null) return el('span', { class: 'ctrm-pill muted', text: 'bloqueadas' });
    if (c.accion === 'ver_tarifas') {
      return el('a', { class: 'ctrm-chip', href: '#/admin/config', text: 'Ver tarifas' });
    }
    if (c.accion === 'costear') {
      const b = el('button', { type: 'button', class: 'ctrm-chip',
        text: `Costear ${NUM0.format(c.baches)}` });
      b.addEventListener('click', () => costearTodos(c));
      return b;
    }
    // Registrar y corregir materia se hacen bache por bache: es una
    // decisión, no una operación repetida.
    return el('span', { class: 'ctrm-chip',
      text: c.accion === 'registrar_materia' ? 'Registrar materia' : 'Corregir' });
  }

  /**
   * Costear en masa, en dos pasos: primero el plan, después la
   * escritura. Congelar el costo de 273 baches sin ver antes qué va
   * a pasar no es una decisión que se tome con un clic.
   */
  async function costearTodos(c) {
    const codes = (c.lotes || []).map((l) => l.code);
    if (codes.length === 0) return;
    try {
      const plan = await api.lotsRecost({ bache_codes: codes });
      if (plan && plan.table_missing) { toast('Falta correr la migración del costeo.', 'warn'); return; }

      const van = (plan.plan || []).length;
      const fuera = (plan.skipped || []).length;
      if (van === 0) {
        toast(`Ninguno se puede costear todavía${fuera ? ` · ${fuera} sin materia o sin tarifa` : ''}`,
          'warn', 7000);
        return;
      }
      if (!window.confirm(
        `Se van a costear ${van} ${van === 1 ? 'bache' : 'baches'}`
        + (fuera ? `, y ${fuera} quedan fuera por falta de materia o tarifa` : '') + '.\n\n'
        + 'El costo queda CONGELADO: para cambiarlo después hay que anularlo y rehacerlo.\n\n'
        + '¿Seguir?')) return;

      const r = await api.lotsRecost({ bache_codes: codes, confirm: true });
      const hechos = (r.done || []).length;
      const fallados = (r.failed || []).length;
      toast(`${hechos} costeado${hechos === 1 ? '' : 's'}`
        + (fallados ? ` · ${fallados} ${fallados === 1 ? 'falló' : 'fallaron'}` : ''),
        fallados ? 'warn' : 'ok', 7000);
      await cargar();
    } catch (e) { toast(e.message, 'crit', 8000); }
  }

  function tablaDe(causas) {
    const c = causas.find((x) => x.clave === estado.causa);
    if (!c) return [];
    const filas = c.lotes || [];

    const head = ['Bache', 'Estado', 'Entró', 'Seco', 'kg', 'Qué falta', ''];
    // responsive-stack: en el telefono cada fila se vuelve una
    // tarjeta con sus etiquetas, en vez de siete columnas que hay
    // que arrastrar de lado.
    const tabla = el('table', { class: 'responsive-stack w-full border-collapse text-[11.5px]' }, [
      el('thead', {}, [el('tr', {}, head.map((h, i) => el('th', {
        class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${i === 4 ? ' text-right' : ''}`,
        text: h,
      })))]),
      el('tbody', {}, filas.map((l) => etiquetarFila(filaLote(l, c), head))),
    ]);

    return [
      el('div', { class: 'flex justify-between items-baseline gap-3 flex-wrap mt-[22px] mb-[9px]' }, [
        el('div', {}, [
          el('p', { class: 'eyebrow', text: `${c.titulo} · ${NUM0.format(c.baches)} ${c.baches === 1 ? 'bache' : 'baches'}` }),
          el('p', { class: 'text-[11px] text-ink-500 mt-[2px]', text: c.detalle }),
        ]),
      ]),
      el('div', { class: 'ctrm-card overflow-x-auto' }, [tabla]),
    ];
  }

  function filaLote(l, c) {
    return el('tr', { class: 'hover:bg-[#fcfcfa]' }, [
      td(l.code, 'mono text-[10.5px] text-navy font-medium'),
      el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [
        el('span', { class: 'ctrm-pill roll', text: l.status }),
      ]),
      td(l.start_date ? fmtDate(l.start_date) : '—'),
      td(l.ready_date ? fmtDate(l.ready_date) : '—'),
      el('td', { class: 'px-2 py-[7px] border-b border-ink-50 text-right mono text-[10.5px] tabular-nums',
        text: kgLote(l) }),
      td(queFalta(l, c), 'text-crit'),
      el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [accionLote(l, c)]),
    ]);
  }

  function accionLote(l, c) {
    if (c.accion === 'registrar_materia' || c.accion === 'corregir_materia') {
      const b = el('button', { type: 'button', class: 'ctrm-chip',
        text: c.accion === 'registrar_materia' ? 'Registrar' : 'Corregir' });
      b.addEventListener('click', async () => {
        const r = await materiaModal({
          id: l.id, bache_code: l.code,
          kg_input_initial: l.kg_input_initial,
          processing_stage: l.processing_stage,
        });
        if (r && r.ok) await cargar();
      });
      return b;
    }
    if (c.clave === 'mezcla_bloqueada') {
      return el('span', { class: 'ctrm-pill muted',
        text: `${l.componentes_sin_costear} sin costear` });
    }
    return el('span', { class: 'text-[10px] text-ink-300', text: '—' });
  }

  await cargar();

  return chrome(el('div', {}, [
    pageTitle('Centro de costeo', 'Lo que no tiene costo, y qué lo destraba'),
    panel,
  ]));
}

function kgDe(c) {
  // Los kg de un terminado son los SECOS; los de uno en proceso, los
  // de entrada. Sumarlos juntos sería mezclar dos cosas distintas.
  if (c.kg_seco > 0 && c.kg_entrada > 0) return `${fmtKg2(c.kg_entrada)} ent.`;
  if (c.kg_seco > 0) return `${fmtKg2(c.kg_seco)} seco`;
  if (c.kg_entrada > 0) return fmtKg2(c.kg_entrada);
  return '—';
}
function kgLote(l) {
  if (l.kg_dried_output != null && l.kg_dried_output > 0) return fmtKg2(l.kg_dried_output);
  if (l.kg_input_initial != null) return fmtKg2(l.kg_input_initial);
  return '—';
}
function queFalta(l, c) {
  if (c.clave === 'sin_materia') return 'sin materia';
  if (c.clave === 'materia_corta') return `faltan ${fmtKg2(l.kg_faltantes || 0)}`;
  if (c.clave === 'sin_tarifa') return 'sin tarifa';
  if (c.clave === 'mezcla_bloqueada') return 'componentes sin costo';
  return 'sin costo cerrado';
}
function td(texto, clase) {
  return el('td', { class: `px-2 py-[7px] border-b border-ink-50 ${clase || ''}`, text: texto });
}
