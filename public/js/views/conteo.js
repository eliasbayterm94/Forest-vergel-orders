// El conteo físico de bodega.
//
// Dos caras de la misma pantalla: finca captura lo pesado, admin
// revisa las diferencias y aprueba. Quien cuenta no decide.
//
// Se usa con el teléfono en una mano y la balanza en la otra, así
// que la captura va en una columna, con teclado numérico y sin
// nada que estorbe.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2, fmtDate } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';

const NUM0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });

export async function conteoView({ session } = {}) {
  const esAdmin = (session || {}).role === 'admin';
  const estado = {
    conteos: [], actual: null, lineas: [], resumen: null,
    editado: new Map(),        // line_id → kg escrito
    decidido: new Map(),       // line_id → { decision, reason }
    soloPendientes: false,
    busca: '',
  };
  const panel = el('div', { class: 'space-y-3' });

  async function cargarLista() {
    const r = await api.countsList({});
    if (r && r.table_missing) { estado.faltaMigracion = true; estado.conteos = []; return; }
    estado.conteos = r.counts || [];
  }
  async function cargarUno(id) {
    const r = await api.countsList({ id });
    estado.actual = r.count || null;
    estado.lineas = r.lines || [];
    estado.resumen = r.resumen || null;
    estado.editado.clear();
    estado.decidido.clear();
  }

  async function refrescar(id) {
    try {
      await cargarLista();
      if (estado.faltaMigracion) { pintar(); return; }
      const abierto = estado.conteos.find((c) => c.status === 'open');
      const elegido = id || (estado.actual && estado.actual.id)
        || (abierto && abierto.id) || (estado.conteos[0] && estado.conteos[0].id);
      if (elegido) await cargarUno(elegido);
      pintar();
    } catch (e) {
      clear(panel);
      panel.append(el('p', { class: 'ctrm-card ctrm-card-pad text-[12px] text-crit', text: e.message }));
    }
  }

  /** Lo escrito se pierde si recargamos sin avisar. */
  function confirmarDescarte() {
    if (estado.editado.size === 0 && estado.decidido.size === 0) return true;
    const n = estado.editado.size + estado.decidido.size;
    return window.confirm(
      `Tienes ${n} ${n === 1 ? 'cambio' : 'cambios'} sin guardar.\n\n¿Descartarlos?`);
  }

  function pintar() {
    clear(panel);
    if (estado.faltaMigracion) {
      panel.append(aviso('Falta correr la migración 0060 para poder contar.'));
      return;
    }
    panel.append(barraConteos());
    if (!estado.actual) {
      panel.append(aviso(esAdmin
        ? 'No hay ningún conteo. Abre uno para empezar.'
        : 'No hay ningún conteo abierto. Admin tiene que abrirlo.'));
      return;
    }
    panel.append(cabecera());
    if (estado.actual.status === 'open') panel.append(...capturar());
    else panel.append(...revisar());
  }

  // ── Elegir conteo ───────────────────────────────────────────

  function barraConteos() {
    const chips = estado.conteos.slice(0, 6).map((c) => {
      const on = estado.actual && c.id === estado.actual.id;
      const b = el('button', { type: 'button', class: `ctrm-chip${on ? ' on' : ''}` },
        [`${fmtDate(c.count_date)} · ${etiquetaEstado(c.status)}`]);
      b.addEventListener('click', async () => {
        if (on || !confirmarDescarte()) return;
        await cargarUno(c.id); pintar();
      });
      return b;
    });
    if (esAdmin) {
      const nuevo = el('button', { type: 'button', class: 'ctrm-chip', text: '+ Abrir conteo' });
      nuevo.addEventListener('click', abrirConteo);
      chips.push(nuevo);
    }
    return el('div', { class: 'ctrm-chips' }, chips);
  }

  async function abrirConteo() {
    const hoy = new Date().toISOString().slice(0, 10);
    const fecha = window.prompt('¿De qué fecha es el conteo?', hoy);
    if (!fecha) return;
    try {
      const r = await api.countOpen({ count_date: fecha.trim() });
      toast(`Conteo abierto · ${r.lineas} baches por pesar`, 'ok', 5000);
      await refrescar(r.count && r.count.id);
    } catch (e) { toast(e.message, 'crit', 8000); }
  }

  // ── Cabecera ────────────────────────────────────────────────

  function cabecera() {
    const c = estado.actual, r = estado.resumen || {};
    const filas = [
      ['Pesados', `${NUM0.format(r.contadas || 0)} de ${NUM0.format(r.total || 0)}`],
      // Sin contar NO es cero: se nombra, no se suma como faltante.
      ['Sin pesar', NUM0.format(r.sin_contar || 0)],
    ];
    if (c.status !== 'open') {
      filas.push(['Cuadran', NUM0.format(r.cuadran || 0)]);
      filas.push(['Con diferencia', NUM0.format(r.con_diferencia || 0)]);
      filas.push(['Diferencia', fmtKg2(r.kg_diferencia || 0)]);
    }
    return el('div', { class: 'ctrm-card ctrm-card-pad' }, [
      el('div', { class: 'flex justify-between items-baseline gap-3 flex-wrap mb-2' }, [
        el('div', {}, [
          el('p', { class: 'eyebrow', text: `Bodega · ${fmtDate(c.count_date)}` }),
          el('p', { class: 'text-[11px] text-ink-500 mt-[2px]', text: quienes(c) }),
        ]),
        el('span', { class: `ctrm-pill ${pillDe(c.status)}`, text: etiquetaEstado(c.status) }),
      ]),
      el('div', { class: 'grid grid-cols-2 sm:grid-cols-5 gap-2' }, filas.map(([k, v]) =>
        el('div', {}, [
          el('p', { class: 'eyebrow', text: k }),
          el('p', { class: 'mono text-[13px] text-navy mt-[2px]', text: v }),
        ]))),
    ]);
  }

  // ── Capturar (finca) ────────────────────────────────────────

  function capturar() {
    const visibles = filtradas();
    const lista = el('div', { class: 'ctrm-card overflow-hidden' },
      visibles.length === 0
        ? [el('p', { class: 'ctrm-card-pad text-[12px] text-ink-500', text: 'Nada con ese filtro.' })]
        : visibles.map(filaCaptura));

    return [filtros(), lista, barraGuardar()];
  }

  function filaCaptura(l) {
    const inp = el('input', {
      type: 'number', step: '0.01', min: '0', inputmode: 'decimal',
      class: 'ctrm-input text-right mono',
      placeholder: 'kg',
      value: estado.editado.has(l.id) ? estado.editado.get(l.id)
        : (l.kg_counted != null ? String(l.kg_counted) : ''),
      'data-line': l.id,
    });
    inp.addEventListener('input', () => {
      estado.editado.set(l.id, inp.value);
      hecho.textContent = '';
    });
    inp.addEventListener('keydown', (ev) => {
      // Enter baja a la siguiente, como en una hoja de cálculo: se
      // pesa un bache tras otro.
      if (ev.key !== 'Enter' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      ev.preventDefault();
      const todos = [...lista0().querySelectorAll('input[data-line]')];
      const i = todos.indexOf(inp);
      const sig = todos[ev.key === 'ArrowUp' ? i - 1 : i + 1];
      if (sig) { sig.focus(); sig.select(); }
    });

    const hecho = el('span', { class: 'mono text-[10px] text-ok',
      text: l.kg_counted != null && !estado.editado.has(l.id) ? '✓' : '' });

    return el('div', { class: 'ctrm-conteo-fila' }, [
      el('div', { class: 'min-w-0' }, [
        el('p', { class: 'mono text-[12px] text-navy', text: l.code }),
        el('p', { class: 'text-[10px] text-ink-500 mt-[1px]',
          text: [l.process_type, l.warehouse_location].filter(Boolean).join(' · ') || '—' }),
        // Tu decisión: quien pesa ve lo que el sistema dice.
        el('p', { class: 'mono text-[10px] text-ink-300 mt-[1px]',
          text: l.kg_system != null ? `sistema ${fmtKg2(l.kg_system)}` : '' }),
      ]),
      // El visto va junto al peso, no en su propia columna: en el
      // telefono una columna de 20 px se come el ancho del campo.
      el('div', { class: 'ctrm-conteo-peso' }, [hecho, inp]),
    ]);
  }
  function lista0() { return panel; }

  function barraGuardar() {
    const guardar = el('button', { type: 'button', class: 'ctrm-btn ctrm-btn-primary',
      text: 'Guardar lo pesado' });
    guardar.addEventListener('click', () => withBusy(guardar, 'Guardando…', async () => {
      if (estado.editado.size === 0) { toast('No hay nada nuevo que guardar.', 'info'); return; }
      const lines = [...estado.editado.entries()].map(([line_id, v]) => ({
        line_id, kg_counted: String(v).trim() === '' ? null : v,
      }));
      try {
        const r = await api.countLinesSave({ count_id: estado.actual.id, lines });
        toast(`${r.guardadas} ${r.guardadas === 1 ? 'pesaje guardado' : 'pesajes guardados'}`, 'ok');
        await refrescar(estado.actual.id);
      } catch (e) { toast(e.message, 'crit', 9000); }
    }));

    const cerrar = el('button', { type: 'button', class: 'ctrm-btn', text: 'Cerrar conteo' });
    cerrar.addEventListener('click', () => withBusy(cerrar, 'Cerrando…', async () => {
      const r = estado.resumen || {};
      if (estado.editado.size > 0) {
        toast('Guarda lo pesado antes de cerrar.', 'warn', 6000); return;
      }
      const falta = r.sin_contar || 0;
      if (!window.confirm(
        `Cerrar el conteo del ${fmtDate(estado.actual.count_date)}.\n\n`
        + (falta > 0
          ? `${falta} ${falta === 1 ? 'bache queda' : 'baches quedan'} sin pesar. `
            + 'No cuentan como faltante: quedan fuera del cálculo.\n\n'
          : '')
        + 'Después NO se puede editar lo pesado. ¿Seguir?')) return;
      try {
        const res = await api.countClose({ count_id: estado.actual.id });
        toast(`Conteo cerrado · ${res.congeladas} líneas`
          + (res.movidos_durante_el_conteo
            ? ` · ${res.movidos_durante_el_conteo} se movieron durante el conteo` : ''),
          'ok', 7000);
        await refrescar(estado.actual.id);
      } catch (e) { toast(e.message, 'crit', 9000); }
    }));

    return el('div', { class: 'flex gap-2 flex-wrap items-center' }, [
      guardar, cerrar,
      el('span', { class: 'text-[11px] text-ink-500',
        text: estado.editado.size > 0
          ? `${estado.editado.size} sin guardar` : '' }),
    ]);
  }

  // ── Revisar (admin) ─────────────────────────────────────────

  function revisar() {
    const aprobado = estado.actual.status === 'approved';
    const conDif = estado.lineas.filter((l) => l.diferencia != null && Math.abs(l.diferencia) > 0.009);
    if (conDif.length === 0) {
      return [aviso('Ninguna diferencia: todo lo pesado cuadra con el sistema.'),
        ...(aprobado || !esAdmin ? [] : [barraAprobar(0)])];
    }
    const filas = el('div', { class: 'ctrm-card overflow-hidden' },
      conDif.map((l) => filaDiferencia(l, aprobado)));
    return [
      el('p', { class: 'eyebrow', text: `Diferencias · ${conDif.length}` }),
      filas,
      ...(aprobado || !esAdmin ? [] : [barraAprobar(conDif.length)]),
    ];
  }

  function filaDiferencia(l, bloqueado) {
    const actual = estado.decidido.get(l.id) || { decision: l.decision, reason: l.decision_reason };
    const chips = ['adjust', 'keep', 'recount'].map((d) => {
      const b = el('button', { type: 'button',
        class: `ctrm-chip${actual.decision === d ? ' on' : ''}`,
        disabled: bloqueado || !esAdmin,
        text: { adjust: 'Ajustar', keep: 'Dejar', recount: 'Recontar' }[d] });
      b.addEventListener('click', () => {
        let reason = actual.reason || '';
        if (d === 'adjust') {
          // Ajustar el inventario sin decir por qué deja a quien lo
          // lea después sin forma de entenderlo.
          reason = window.prompt(
            `Ajustar ${l.code} a ${fmtKg2(l.kg_counted)}.\n¿Por qué? (mínimo 10 caracteres)`,
            reason || 'Conteo físico de bodega') || '';
          if (reason.trim().length < 10) { toast('Falta el motivo.', 'warn'); return; }
        }
        estado.decidido.set(l.id, { decision: d, reason });
        pintar();
      });
      return b;
    });

    return el('div', { class: 'ctrm-conteo-dif' }, [
      el('div', { class: 'min-w-0' }, [
        el('p', { class: 'mono text-[12px] text-navy', text: l.code }),
        el('p', { class: 'text-[10px] text-ink-500 mt-[1px]',
          text: l.moved_during_count
            ? 'se movió durante el conteo · la diferencia puede venir de ahí'
            : (l.process_type || '') }),
      ]),
      el('span', { class: 'mono text-[11px] text-ink-500 text-right', text: fmtKg2(l.kg_system) }),
      el('span', { class: 'mono text-[11px] text-ink-700 text-right', text: fmtKg2(l.kg_counted) }),
      el('span', { class: `mono text-[11.5px] text-right font-semibold ${l.diferencia < 0 ? 'text-crit' : 'text-warn'}`,
        text: `${l.diferencia > 0 ? '+' : ''}${fmtKg2(l.diferencia)}` }),
      el('div', { class: 'flex gap-1 justify-end flex-wrap' }, chips),
    ]);
  }

  function barraAprobar(nDif) {
    const guardar = el('button', { type: 'button', class: 'ctrm-btn', text: 'Guardar decisiones' });
    guardar.addEventListener('click', () => withBusy(guardar, 'Guardando…', async () => {
      if (estado.decidido.size === 0) { toast('No hay decisiones nuevas.', 'info'); return; }
      try {
        const r = await api.countDecide({
          count_id: estado.actual.id,
          decisions: [...estado.decidido.entries()].map(([line_id, d]) =>
            ({ line_id, decision: d.decision, reason: d.reason })),
        });
        toast(`${r.guardadas} ${r.guardadas === 1 ? 'decisión guardada' : 'decisiones guardadas'}`, 'ok');
        await refrescar(estado.actual.id);
      } catch (e) { toast(e.message, 'crit', 9000); }
    }));

    const aprobar = el('button', { type: 'button', class: 'ctrm-btn ctrm-btn-primary',
      text: 'Aprobar conteo' });
    aprobar.addEventListener('click', () => withBusy(aprobar, 'Aprobando…', async () => {
      if (estado.decidido.size > 0) { toast('Guarda las decisiones primero.', 'warn', 6000); return; }
      const aAjustar = estado.lineas.filter((l) => l.decision === 'adjust');
      if (!window.confirm(
        `Aprobar el conteo del ${fmtDate(estado.actual.count_date)}.\n\n`
        + (aAjustar.length > 0
          ? `${aAjustar.length} ${aAjustar.length === 1 ? 'bache tiene' : 'baches tienen'} `
            + 'ajuste marcado. Aplícalos desde el bache antes de aprobar: '
            + 'aprobar verifica que hayan quedado, no los aplica.\n\n'
          : '')
        + 'La diferencia queda registrada aunque se ajuste. ¿Seguir?')) return;
      try {
        const r = await api.countApprove({ count_id: estado.actual.id });
        toast(`Conteo aprobado · ${r.ajustados} ajustados, ${r.sin_cambio} sin cambio`, 'ok', 7000);
        await refrescar(estado.actual.id);
      } catch (e) { toast(e.message, 'crit', 10000); }
    }));

    return el('div', { class: 'flex gap-2 flex-wrap items-center' }, [
      guardar, aprobar,
      el('span', { class: 'text-[11px] text-ink-500',
        text: estado.decidido.size > 0 ? `${estado.decidido.size} sin guardar` : '' }),
    ]);
  }

  // ── Filtros ─────────────────────────────────────────────────

  function filtros() {
    const busca = el('input', { type: 'search', class: 'ctrm-input',
      placeholder: 'Buscar bache…', value: estado.busca });
    busca.addEventListener('input', () => {
      estado.busca = busca.value;
      const foco = document.activeElement === busca;
      pintar();
      if (foco) {
        const n = panel.querySelector('input[type="search"]');
        if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
      }
    });
    const pend = el('button', { type: 'button',
      class: `ctrm-chip${estado.soloPendientes ? ' on' : ''}`, text: 'Solo sin pesar' });
    pend.addEventListener('click', () => {
      if (!confirmarDescarte()) return;
      estado.soloPendientes = !estado.soloPendientes;
      estado.editado.clear();
      pintar();
    });
    return el('div', { class: 'flex gap-2 items-center flex-wrap' }, [
      el('div', { class: 'flex-1 min-w-[180px]' }, [busca]), pend,
    ]);
  }

  function filtradas() {
    const q = estado.busca.trim().toLowerCase();
    return estado.lineas.filter((l) => {
      if (estado.soloPendientes && l.kg_counted != null) return false;
      if (!q) return true;
      return String(l.code).toLowerCase().includes(q)
        || String(l.warehouse_location || '').toLowerCase().includes(q);
    });
  }

  window.addEventListener('beforeunload', (ev) => {
    if (estado.editado.size === 0 && estado.decidido.size === 0) return;
    ev.preventDefault(); ev.returnValue = '';
  });

  await refrescar();

  return chrome(el('div', {}, [
    pageTitle('Conteo de bodega', 'Finca pesa, admin revisa y aprueba'),
    panel,
  ]));
}

function aviso(texto) {
  return el('div', { class: 'ctrm-card ctrm-card-pad' },
    [el('p', { class: 'text-[12px] text-ink-500', text: texto })]);
}
function etiquetaEstado(s) {
  return { open: 'abierto', closed: 'cerrado', approved: 'aprobado' }[s] || s;
}
function pillDe(s) {
  return { open: 'roll', closed: 'warn', approved: 'ok' }[s] || 'muted';
}
function quienes(c) {
  const p = [];
  if (c.opened_by) p.push(`abrió ${c.opened_by}`);
  if (c.closed_by) p.push(`cerró ${c.closed_by}`);
  if (c.approved_by) p.push(`aprobó ${c.approved_by}`);
  return p.join(' · ') || '—';
}
