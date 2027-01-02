// Cargar puntajes de catación, en tabla.
//
// El laboratorio cata por TANDAS: una hoja con decenas de lotes.
// Cargarlos de a uno es el motivo por el que dos años de cataciones
// vivieron en un Excel y no en el sistema.
//
// Dos columnas, una por fuente. Finca y Forest cargan cada uno la
// suya y el de Forest es el que cuenta para el KPI; el guardia está
// en el servidor, acá solo se esconde lo que no se puede tocar.
//
// NADA se guarda a medias: si una celda está mal, el servidor
// rechaza la tanda entera y marca las filas. Guardar la mitad
// dejaría al usuario revisando fila por fila para saber qué quedó.

import { el, clear, etiquetarFila } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2, fmtDate } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';
import { getSession } from '../auth.js';

const NUM2 = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function calidadView({ session } = {}) {
  // El rol lo manda el router; getSession es el respaldo. Leer solo
  // el respaldo deja la pantalla desalineada con la sesión que el
  // router ya resolvió.
  const sesion = session || getSession() || {};
  const rol = sesion.role || 'finca';
  // Qué columnas puede escribir este perfil. El servidor manda; esto
  // solo evita ofrecer lo que va a rechazar.
  const puede = rol === 'admin' ? ['finca', 'forest'] : [rol];

  const hoy = new Date().toISOString().slice(0, 10);
  const hace90 = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);

  const estado = { from: hace90, to: hoy, pending: true, q: '', filas: [], errores: new Map() };
  const editado = new Map();   // `${lotId}|${source}` -> { score, cupped_on, notes }

  const desdeInput = el('input', { type: 'date', class: 'ctrm-input mono', value: estado.from });
  const hastaInput = el('input', { type: 'date', class: 'ctrm-input mono', value: estado.to });
  const buscarInput = el('input', {
    type: 'search', class: 'ctrm-input', placeholder: 'Bache o referencia…',
  });
  const pendCheck = el('input', { type: 'checkbox', checked: true });
  // El laboratorio cata por TANDA, en un día. Una fecha por fila
  // serían cuarenta selectores para escribir cuarenta veces lo
  // mismo. Si una fila lleva otra fecha, va en una segunda tanda.
  const fechaInput = el('input', { type: 'date', max: hoy, value: hoy, class: 'ctrm-input mono' });
  const verBtn = el('button', { class: 'ctrm-btn', type: 'button' }, ['Ver']);
  const guardarBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button', disabled: true },
    ['Guardar']);

  const resumen = el('p', { class: 'text-[11px] text-ink-500' });
  const cuerpo = el('div', { class: 'ctrm-card overflow-x-auto' });
  const avisos = el('div', {});

  function pendientes() {
    return [...editado.entries()]
      .filter(([, v]) => v.score !== '' && v.score !== null && v.score !== undefined)
      .map(([k, v]) => {
        const [production_lot_id, source] = k.split('|');
        return { production_lot_id, source, score: Number(v.score),
                 cupped_on: fechaInput.value || undefined, notes: v.notes || undefined };
      });
  }

  function refrescarBoton() {
    const n = pendientes().length;
    guardarBtn.disabled = n === 0;
    guardarBtn.textContent = n === 0 ? 'Guardar' : `Guardar ${n} ${n === 1 ? 'puntaje' : 'puntajes'}`;
  }

  /**
   * Recargar BORRA lo escrito. Con 40 puntajes digitados, tocar un
   * filtro sin querer perdía el trabajo de media mañana en silencio.
   * Ahora se pregunta; si el usuario dice que no, el filtro se
   * revierte a como estaba.
   */
  function confirmarDescarte() {
    const n = pendientes().length;
    if (n === 0) return true;
    return window.confirm(
      `Tienes ${n} ${n === 1 ? 'puntaje escrito' : 'puntajes escritos'} sin guardar.\n\n`
      + 'Si recargas la lista se pierden. ¿Seguir de todas formas?');
  }

  async function cargar() {
    await withBusy(verBtn, 'Cargando…', async () => {
      try {
        const r = await api.lotQualityList({
          from: desdeInput.value || undefined,
          to: hastaInput.value || undefined,
          ...(pendCheck.checked ? { pending: '1' } : {}),
          ...(buscarInput.value.trim() ? { q: buscarInput.value.trim() } : {}),
        });
        if (r.table_missing) {
          clear(cuerpo);
          cuerpo.append(el('p', { class: 'ctrm-card-pad text-[12px] text-warn',
            text: 'Falta correr la migración 0057 para poder guardar puntajes.' }));
          return;
        }
        estado.filas = r.baches || [];
        estado.errores = new Map();
        editado.clear();
        clear(resumen);
        resumen.append(
          `${r.total} ${r.total === 1 ? 'bache' : 'baches'}`,
          r.sin_forest > 0
            ? ` · ${r.sin_forest} sin puntaje de Forest (${fmtKg2(r.kg_sin_forest)})`
            : ' · todos con puntaje de Forest',
        );
        pintar();
        refrescarBoton();
      } catch (e) {
        clear(cuerpo);
        cuerpo.append(el('p', { class: 'ctrm-card-pad text-[12px] text-crit', text: e.message }));
      }
    });
  }

  function pintar() {
    clear(cuerpo);
    if (estado.filas.length === 0) {
      cuerpo.append(el('p', { class: 'ctrm-card-pad text-[12px] text-ink-500',
        text: 'Ningún bache en ese rango. Prueba ampliando las fechas o quitando "solo pendientes".' }));
      return;
    }

    // Variedad, origen y estado van junto al bache: son lo que
    // identifica el café que se está catando, no metadatos.
    const cols = ['Bache', 'Variedad', 'Origen', 'Estado',
                  'Referencia', 'Proceso', 'Seco', 'kg', 'Hum.'];
    const thead = el('tr', {}, [
      ...cols.map((c, i) => el('th', {
        class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${i >= 7 ? ' text-right' : ''}`,
        text: c,
      })),
      ...['finca', 'forest'].map((s) => el('th', {
        class: 'eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap',
        text: s === 'forest' ? 'Forest · cuenta' : 'Finca',
      })),
    ]);

    const filas = estado.filas.map((b) => {
      const err = estado.errores.get(b.id);
      const tr = el('tr', { class: err ? 'bg-crit-bg' : 'hover:bg-[#fcfcfa]' }, [
        td(b.bache_code, 'mono text-[10.5px] text-navy font-medium'),
        // Un bache puede tener varias variedades: se listan todas.
        td((b.varieties || []).join(', ') || '—'),
        td((b.origen || []).join(', ') || '—'),
        el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [
          b.despachado
            ? el('span', { class: 'ctrm-pill muted', text: 'Despachado' })
            : el('span', { class: 'ctrm-pill roll', text: 'Bodega' }),
        ]),
        td(b.reference_name || '—'),
        td(b.process_type || '—'),
        td(b.ready_date ? fmtDate(b.ready_date) : '—'),
        tdNum(b.kg_dried_output),
        tdNum(b.final_humidity),
        celdaPuntaje(b, 'finca'),
        celdaPuntaje(b, 'forest'),
      ]);
      if (err) {
        tr.append();
        tr.setAttribute('title', err);
      }
      // Once columnas no caben en un telefono: en angosto cada fila
      // se vuelve una tarjeta, y cada celda necesita su etiqueta.
      return etiquetarFila(tr, [...cols, 'Finca', 'Forest · cuenta']);
    });

    const errFilas = [];
    for (const b of estado.filas) {
      const err = estado.errores.get(b.id);
      if (err) errFilas.push(el('li', { text: `${b.bache_code}: ${err}` }));
    }

    cuerpo.append(el('table', { class: 'responsive-stack w-full border-collapse text-[11.5px]' }, [
      el('thead', {}, [thead]),
      el('tbody', {}, filas),
    ]));

    clear(avisos);
    if (errFilas.length > 0) {
      avisos.append(el('div', { class: 'ctrm-card ctrm-card-pad bg-crit-bg border-crit/30' }, [
        el('p', { class: 'text-[11px] text-crit font-semibold mb-1',
          text: `No se guardó nada. ${errFilas.length} ${errFilas.length === 1 ? 'fila' : 'filas'} por corregir:` }),
        el('ul', { class: 'text-[11px] text-crit list-disc pl-4' }, errFilas),
      ]));
    }
  }

  function celdaPuntaje(b, source) {
    const actual = b[source];
    const editable = puede.includes(source);
    if (!editable) {
      return el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [
        actual
          ? el('span', { class: 'mono text-[11px] text-ink-700', text: NUM2.format(actual.score) })
          : el('span', { class: 'text-[10px] text-ink-300', text: 'sin catar' }),
      ]);
    }
    const input = el('input', {
      type: 'number', step: '0.25', min: '0', max: '100',
      class: 'ctrm-input mono w-20 text-right',
      placeholder: actual ? NUM2.format(actual.score) : '—',
      'aria-label': `Puntaje ${source} de ${b.bache_code}`,
      'data-col': source,
    });
    input.addEventListener('input', () => {
      const k = `${b.id}|${source}`;
      const prev = editado.get(k) || {};
      if (input.value === '') editado.delete(k);
      else editado.set(k, { ...prev, score: input.value });
      refrescarBoton();
    });
    // Enter baja a la fila siguiente, como en cualquier hoja de
    // cálculo. Sin esto, cargar 40 cataciones es 40 tabulaciones
    // que además pasan por los otros campos de la fila.
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      ev.preventDefault();
      const todos = [...cuerpo.querySelectorAll(`input[data-col="${source}"]`)];
      const i = todos.indexOf(input);
      const siguiente = todos[i + (ev.key === 'ArrowUp' ? -1 : 1)];
      if (siguiente) { siguiente.focus(); siguiente.select(); }
      else if (!guardarBtn.disabled) guardarBtn.focus();   // al final, al botón
    });
    return el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [
      el('div', { class: 'flex items-center gap-2' }, [
        input,
        actual
          ? el('span', { class: 'text-[9px] text-ink-300 mono whitespace-nowrap',
              text: `hay ${NUM2.format(actual.score)}` })
          : null,
      ].filter(Boolean)),
    ]);
  }


  async function guardar() {
    const scores = pendientes();
    if (scores.length === 0) return;
    await withBusy(guardarBtn, 'Guardando…', async () => {
      try {
        const r = await api.lotQualityBulkSave({ scores });
        if (r.table_missing) { toast('Falta correr la migración 0057.', 'warn'); return; }
        estado.errores = new Map();
        const partes = [];
        if (r.creados > 0) partes.push(`${r.creados} ${r.creados === 1 ? 'nuevo' : 'nuevos'}`);
        if (r.actualizados > 0) partes.push(`${r.actualizados} ${r.actualizados === 1 ? 'actualizado' : 'actualizados'}`);
        toast(`${r.guardados} ${r.guardados === 1 ? 'puntaje guardado' : 'puntajes guardados'}`
              + (partes.length ? ` · ${partes.join(', ')}` : ''), 'ok', 5000);
        if ((r.fallidos || []).length > 0) {
          toast(`${r.fallidos.length} no se pudieron guardar. Revisa la lista.`, 'warn', 8000);
        }
        await cargar();
      } catch (e) {
        // El servidor rechaza la tanda ENTERA y dice cuáles filas.
        const errores = (e.detail && e.detail.errores) || [];
        if (errores.length > 0) {
          const mapa = new Map();
          for (const x of errores) {
            const id = x.production_lot_id || (scores[x.indice] && scores[x.indice].production_lot_id);
            if (id) mapa.set(id, x.error);
          }
          estado.errores = mapa;
          pintar();
          toast(e.message, 'crit', 8000);
        } else {
          toast(e.message, 'crit', 6000);
        }
      }
    });
  }

  verBtn.addEventListener('click', () => { if (confirmarDescarte()) cargar(); });
  guardarBtn.addEventListener('click', guardar);
  buscarInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && confirmarDescarte()) cargar();
  });
  pendCheck.addEventListener('change', () => {
    if (confirmarDescarte()) { cargar(); return; }
    // El usuario dijo que no: la casilla vuelve a como estaba, o
    // quedaría mostrando un filtro que no se aplicó.
    pendCheck.checked = !pendCheck.checked;
  });

  // Cerrar la pestaña o navegar fuera también pierde lo escrito.
  const avisoSalida = (ev) => {
    if (pendientes().length === 0) return undefined;
    ev.preventDefault();
    ev.returnValue = '';      // lo que exigen los navegadores
    return '';
  };
  window.addEventListener('beforeunload', avisoSalida);
  // Y se quita al salir de la vista, o seguiría avisando en otras
  // pantallas donde no hay nada escrito.
  window.addEventListener('hashchange', function quitar() {
    window.removeEventListener('beforeunload', avisoSalida);
    window.removeEventListener('hashchange', quitar);
  });

  await cargar();

  return chrome(el('div', {}, [
    pageTitle('Calidad', 'Puntajes de catación, por tandas'),
    el('section', { class: 'ctrm-card ctrm-card-pad' }, [
      el('div', { class: 'flex flex-wrap items-end gap-3' }, [
        campo('Desde', desdeInput),
        campo('Hasta', hastaInput),
        campo('Buscar', buscarInput),
        el('label', { class: 'flex items-center gap-2 text-[11px] text-ink-500 pb-2' }, [
          pendCheck, 'Solo pendientes',
        ]),
        verBtn,
        el('div', { class: 'flex-1' }),
        campo('Catado el', fechaInput),
        guardarBtn,
      ]),
      el('div', { class: 'mt-2' }, [resumen]),
    ]),
    avisos,
    cuerpo,
  ]));
}

function campo(titulo, input) {
  return el('div', { class: 'flex flex-col gap-1' }, [
    el('label', { class: 'ctrm-label', text: titulo }), input,
  ]);
}
function td(texto, clase) {
  return el('td', { class: `px-2 py-[7px] border-b border-ink-50 ${clase || ''}`, text: texto });
}
function tdNum(v) {
  // Un null NO es cero: "sin pesar" y "pesó cero" son cosas distintas.
  return el('td', {
    class: 'px-2 py-[7px] border-b border-ink-50 text-right mono text-[10.5px] tabular-nums',
    text: v === null || v === undefined ? '—' : NUM2.format(Number(v)),
  });
}
