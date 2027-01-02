// El balance de masas, dentro de Inventario.
//
// Tres balances, no uno. La cereza pierde ~75 % de su peso al
// secarse: un solo "entró = salió" nunca cuadra y no sirve de
// control. Cada balance compara cosas del mismo peso.
//
// Arriba el estado de un vistazo; abajo el detalle renglón por
// renglón. Los colores de estado NUNCA van solos: llevan ícono,
// palabra y cifra — medí los de la app y el ámbar y el rojo son
// casi el mismo color para un ojo daltónico (ΔE 1,2 en deutan).

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { fmtKg2, fmtDate } from '../ui/format.js';

const NUM0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const PCT = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function balanceMasas() {
  const caja = el('div', { class: 'space-y-3' }, [
    el('div', { class: 'ctrm-skeleton', style: 'height:90px' }),
  ]);

  (async () => {
    try {
      const d = await api.massBalance({});
      clear(caja);
      caja.append(semaforo(d), ...detalle(d));
    } catch (e) {
      clear(caja);
      caja.append(el('p', { class: 'ctrm-card ctrm-card-pad text-[12px] text-crit', text: e.message }));
    }
  })();

  return caja;
}

// ── El estado de un vistazo ─────────────────────────────────────

function semaforo(d) {
  return el('div', { class: 'ctrm-sem' }, [
    tarjeta('Cereza', estadoCereza(d.cereza), d.cereza.estado === 'sin_conteo'
      ? { grande: fmtKg2(d.cereza.debe_quedar), sub: 'debe quedar en patio · sin conteo físico' }
      : { grande: firmado(d.cereza.diferencia), sub: `${fmtKg2(d.cereza.contado)} contados` }),
    // El neto en kg manda, no la cuenta de alertas: si lo que sobra
    // compensa lo que falta, el café cambió de bache y no se perdió.
    tarjeta('Secado', estadoSecado(d.secado), {
      grande: firmado(d.secado.neto_kg),
      sub: (d.secado.fuera_de_rango || []).length > 0
        ? `neto · ${NUM0.format(d.secado.fuera_de_rango.length)} `
          + `${d.secado.fuera_de_rango.length === 1 ? 'bache' : 'baches'} fuera de su cohorte`
        : 'neto · ningún bache fuera de su cohorte',
    }),
    tarjeta('Bodega', estadoBodega(d.bodega), d.bodega.diferencia == null
      ? { grande: fmtKg2(confiable(d.bodega)), sub: 'debe quedar · sin conteo aprobado' }
      : { grande: firmado(d.bodega.diferencia),
          sub: `${fmtKg2(d.bodega.contado)} contados de ${fmtKg2(confiable(d.bodega))}` }),
  ]);
}

function tarjeta(nombre, est, { grande, sub }) {
  // Ícono + palabra + cifra. El color nunca carga el significado
  // solo: en esta paleta el ámbar y el rojo casi no se distinguen.
  return el('div', { class: `ctrm-st ${est.clase}` }, [
    el('div', { class: 'ctrm-st-top' }, [
      el('span', { class: 'ctrm-st-ic', text: est.icono }),
      el('span', { class: 'ctrm-st-nm', text: nombre }),
      el('span', { class: 'ctrm-st-et', text: est.palabra }),
    ]),
    el('p', { class: 'ctrm-st-big', text: grande }),
    el('p', { class: 'ctrm-st-sub', text: sub }),
  ]);
}

const OK   = { clase: 'ok',   icono: '✓', palabra: 'cuadra' };
const AVI  = { clase: 'warn', icono: '!', palabra: 'revisar' };
const MAL  = { clase: 'bad',  icono: '✕', palabra: 'falta' };
const GRIS = { clase: 'mute', icono: '–', palabra: 'sin contar' };

function estadoCereza(c) {
  if (!c || c.estado !== 'completo') return GRIS;
  return Math.abs(c.diferencia || 0) < 0.01 ? OK : (c.diferencia < 0 ? MAL : AVI);
}
function estadoSecado(s) {
  const n = (s.fuera_de_rango || []).length;
  if (n === 0 && Math.abs(s.neto_kg || 0) < 0.01) return OK;
  // Si se compensan, el café cambió de bache: hay qué revisar, pero
  // no es pérdida. Pintarlo rojo mandaría a buscar café que está.
  if (s.se_compensan) return { clase: 'warn', icono: '≈', palabra: 'se compensan' };
  if ((s.neto_kg || 0) < 0) return MAL;
  return AVI;
}
function estadoBodega(b) {
  if (b.diferencia == null) return GRIS;
  if (Math.abs(b.diferencia) < 0.01) return OK;
  return b.diferencia < 0 ? MAL : AVI;
}

// ── El detalle ──────────────────────────────────────────────────

function detalle(d) {
  return [
    bloque('1 · Cereza', 'Lo que entró al patio contra lo que se mandó a procesar', [
      ['+', 'Recibido (neto)', fmtKg2(d.cereza.recibido)],
      ['−', 'Consumido en baches', fmtKg2(d.cereza.consumido)],
      ['=', 'Debe quedar en patio', fmtKg2(d.cereza.debe_quedar), true],
    ], d.cereza.estado === 'sin_conteo'
      ? 'El patio todavía no se cuenta físicamente. Sin conteo, esta línea dice '
        + 'cuánto debería haber, pero no la compara contra nada.'
      : null),

    bloque('2 · Secado', 'El rendimiento de cada bache contra los de su mismo proceso y etapa', [
      ['·', 'Baches comparables',
        `${NUM0.format(d.secado.baches_comparables ?? d.secado.baches)} de ${NUM0.format(d.secado.baches)}`],
      ['·', 'Cereza que entró', fmtKg2(d.secado.kg_entrada)],
      ['·', 'Seco que salió', fmtKg2(d.secado.kg_seco)],
      ['+', 'Les sobró', fmtKg2(d.secado.exceso_kg || 0)],
      ['−', 'Les faltó', fmtKg2(d.secado.faltante_kg || 0)],
      ['=', 'Neto', firmado(d.secado.neto_kg), true],
      ['!', `Fuera de su cohorte (±${d.secado.umbral_pct} %)`,
        NUM0.format((d.secado.fuera_de_rango || []).length)],
    ], d.secado.nota, d.secado.nota_metodo),

    ...((d.secado.fuera_de_rango || []).length > 0 ? [tablaFuera(d.secado.fuera_de_rango)] : []),

    bloque('3 · Bodega', 'Lo seco: producido contra lo que salió', [
      ['+', 'Seco producido', fmtKg2(d.bodega.producido)],
      ['−', 'Consumido en mezclas', fmtKg2(d.bodega.mezclado)],
      ['−', 'Despachado', fmtKg2(d.bodega.despachado)],
      ['−', 'Apartado en borradores', fmtKg2(d.bodega.apartado)],
      ...(d.bodega.sin_respaldo_kg > 0
        // No es café: es despacho sin registrar. Dejarlo dentro del
        // total hace ver un faltante que no existe.
        ? [['=', 'Saldo según el sistema', fmtKg2(d.bodega.debe_quedar)],
           ['−', 'Sin respaldo de despacho', fmtKg2(d.bodega.sin_respaldo_kg)]]
        : []),
      ['=', 'Debe quedar en bodega', fmtKg2(confiable(d.bodega)), true],
      ...(d.bodega.contado != null
        ? [['✓', `Contado el ${fmtDate(d.bodega.conteo.fecha)}`, fmtKg2(d.bodega.contado)],
           ['', 'Diferencia', firmado(d.bodega.diferencia), true]]
        : []),
    ], notaBodega(d.bodega)),

    ...(d.bodega.sin_respaldo_kg > 0 ? [tablaSinRespaldo(d.bodega)] : []),
  ];
}

/** Lo que de verdad debería estar, sin el café sin respaldo. */
function confiable(b) {
  return b.debe_quedar_confiable != null ? b.debe_quedar_confiable : b.debe_quedar;
}

function tablaSinRespaldo(b) {
  const filas = b.sin_respaldo || [];
  return el('div', { class: 'ctrm-card' }, [
    el('div', { class: 'px-3 py-2 border-b border-sand' }, [
      el('p', { class: 'eyebrow', text: `Sin respaldo de despacho · ${filas.length}` }),
      el('p', { class: 'text-[10.5px] text-ink-500 mt-[2px]',
        text: 'El sistema dice tener este café, pero su despacho no cuadra. '
            + 'Casi siempre es registro faltante, no café perdido: búscalo en los '
            + 'papeles del despacho antes de buscarlo en la bodega.' }),
    ]),
    el('div', { class: 'ctrm-tabla-scroll' }, [
      el('table', { class: 'responsive-stack w-full border-collapse text-[11.5px]' }, [
        el('thead', {}, [el('tr', {}, ['Bache', 'Qué pasa', 'kg'].map((h, i) => el('th', {
          class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${i === 2 ? ' text-right' : ''}`,
          text: h,
        })))]),
        el('tbody', {}, filas.map((f) => el('tr', {}, [
          td(f.code, 'mono text-[10.5px] text-navy', 'Bache'),
          td(f.motivo || '—', 'text-ink-500', 'Qué pasa'),
          td(fmtKg2(f.kg), 'text-right mono text-crit', 'kg'),
        ]))),
      ]),
    ]),
  ]);
}

function notaBodega(b) {
  if (b.sin_respaldo_kg > 0 && b.estado === 'sin_conteo') {
    return `${fmtKg2(b.sin_respaldo_kg)} salieron del cálculo porque su despacho no cuadra. `
      + 'Ningún conteo aprobado todavía.';
  }
  if (b.estado === 'sin_conteo') {
    return 'Ningún conteo aprobado todavía. Un conteo cerrado sin aprobar no cuenta: '
         + 'nadie ha revisado sus diferencias.';
  }
  if (b.estado === 'parcial') {
    // Sin esto, el faltante se lee como pérdida cuando en realidad
    // es que nadie pesó esos baches.
    return `El conteo dejó ${b.conteo.sin_contar} `
      + `${b.conteo.sin_contar === 1 ? 'bache' : 'baches'} sin pesar. `
      + 'Esos kg no están en el contado y por eso la diferencia se ve más grande de lo real.';
  }
  return null;
}

/**
 * @param nota    el hallazgo: qué dicen estos números
 * @param metodo  de dónde sale la referencia y qué NO puede ver.
 *                Va aparte y más tenue: es una advertencia sobre el
 *                método, no sobre el café. Pegada al hallazgo las dos
 *                se leen como una sola frase confusa.
 */
function bloque(titulo, sub, filas, nota, metodo) {
  return el('div', { class: 'ctrm-card overflow-hidden' }, [
    el('div', { class: 'px-[18px] py-[12px] border-b border-sand' }, [
      el('p', { class: 'eyebrow', text: titulo }),
      el('p', { class: 'text-[10.5px] text-ink-500 mt-[2px]', text: sub }),
    ]),
    ...filas.map(([signo, texto, valor, fuerte]) =>
      el('div', { class: `ctrm-bl-ln${fuerte ? ' tot' : ''}` }, [
        el('span', { class: 's', text: signo }),
        el('span', { text: texto }),
        el('span', { class: 'v', text: valor }),
      ])),
    ...(nota ? [el('p', { class: 'ctrm-bl-nota', text: nota })] : []),
    ...(metodo ? [el('p', { class: 'ctrm-bl-nota metodo', text: metodo })] : []),
  ]);
}

function tablaFuera(filas) {
  // Cinco columnas y tope de diez a la vista: la lista puede traer
  // decenas de baches y empujaba el resto de la pantalla fuera del
  // alcance. El scroll vive DENTRO de la tabla, no en la página.
  const head = ['Bache', 'Proceso', 'Esperado', 'Real', 'Desv.'];
  return el('div', { class: 'ctrm-card' }, [
    el('div', { class: 'flex justify-between items-baseline gap-3 px-3 py-2 border-b border-sand flex-wrap' }, [
      el('p', { class: 'eyebrow', text: `Fuera de su cohorte · ${filas.length}` }),
      el('p', { class: 'mono text-[10px] text-ink-300',
        text: filas.length > 10 ? 'los 10 de mayor diferencia · desplaza para ver el resto' : '' }),
    ]),
    el('div', { class: 'ctrm-tabla-scroll' }, [
    el('table', { class: 'responsive-stack w-full border-collapse text-[11.5px]' }, [
      el('thead', {}, [el('tr', {}, head.map((h, i) => el('th', {
        class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${i >= 2 ? ' text-right' : ''}`,
        text: h,
      })))]),
      el('tbody', {}, filas.map((f) => el('tr', {}, [
        td(f.code, 'mono text-[10.5px] text-navy', 'Bache'),
        td(`${f.process_type || '—'} · ${f.processing_stage || '—'}`, '', 'Proceso'),
        td(fmtKg2(f.kg_seco_esperado), 'text-right mono', 'Esperado'),
        td(fmtKg2(f.kg_seco), `text-right mono ${f.kg_diferencia < 0 ? 'text-crit' : ''}`, 'Real'),
        td(`${f.desviacion_pct > 0 ? '+' : ''}${PCT.format(f.desviacion_pct)} %`,
          `text-right mono ${f.kg_diferencia < 0 ? 'text-crit' : 'text-ink-500'}`, 'Desv.'),
      ]))),
    ]),
    ]),
  ]);
}

function td(texto, clase, etiqueta) {
  return el('td', {
    class: `px-2 py-[7px] border-b border-ink-50 ${clase || ''}`,
    'data-label': etiqueta || '', text: texto,
  });
}
function firmado(n) {
  if (n == null) return '—';
  return `${n > 0 ? '+' : ''}${fmtKg2(n)}`;
}
