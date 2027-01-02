// El tablero de KPI de planta.
//
// Mide, no paga: el bono en plata se calcula fuera de este sistema.
//
// Tres indicadores con reglas distintas, y la pantalla tiene que
// dejar clara cuál es cuál sin párrafos que nadie lee. Lo hace el
// propio gráfico: el umbral que decide va dibujado en el medidor,
// con su nombre.
//   · Producción 60 % — se gana desde el 90 %, que es un UMBRAL.
//     89 % no paga el 89 %: no paga nada.
//   · Rotación   40 % — acá MENOS es mejor. Llegar a 30 días con
//     meta 35 es cumplir, no sobre-cumplir.
//   · Calidad         — % del VOLUMEN sobre cada umbral de puntaje,
//     y también en kilos: "83 %" no se negocia, 22.045 kg sí.
//
// El año y el trimestre se ven juntos: la franja de arriba son los
// cuatro trimestres y el clic cambia el detalle sin salir de la
// vista.

import { el, clear, etiquetarFila } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2, fmtDate } from '../ui/format.js';
import { withBusy } from '../ui/busy.js';

const TRIMESTRES = [
  { q: 1, sub: 'ene – mar' }, { q: 2, sub: 'abr – jun' },
  { q: 3, sub: 'jul – sep' }, { q: 4, sub: 'oct – dic' },
];

// Los niveles son una escala ORDENADA, no categorías: una rampa de
// un solo tono, de claro a oscuro. Validada para daltonismo.
const BANDAS = {
  n3:   { color: '#1b203d', texto: '#fff',     label: '≥ 88 pts · Nivel 3' },
  n2:   { color: '#4a6b8a', texto: '#fff',     label: '87 – 87,9 · Nivel 2' },
  n1:   { color: '#95b5ce', texto: '#2a2a28',  label: '86 – 86,9 · Nivel 1' },
  bajo: { color: '#e8e8e2', texto: '#5a5a55',  label: 'bajo 86' },
};

const NUM2 = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const NUM0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const KG2  = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Las cifras del año son millones: dos decimales ahí son ruido que
// estorba para comparar "2.479.418" contra "3.003.000".
const KG0  = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
// Los salarios son plata: dos decimales, siempre. "0,4 salarios" se
// lee como un redondeo; "0,40" se lee como una cifra.
const SAL  = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function sal(v) { return hay(v) ? SAL.format(Number(v)) : '—'; }

// Intl.format(undefined) devuelve "NaN", que en una pantalla de
// desempeño se lee como un dato roto. Un campo que no vino es un
// guion, no un NaN.
function pct(v)  { return hay(v) ? `${NUM0.format(Number(v))}%` : '—'; }
// El % del año es el numero que cierra el anio: 82,6 y 83 no dicen
// lo mismo cuando faltan medio millon de kilos.
function pct1(v) { return hay(v) ? `${NUM2.format(Number(v))}%` : '—'; }
function num2(v) { return hay(v) ? NUM2.format(Number(v)) : '—'; }
function kg2(v)  { return hay(v) ? KG2.format(Number(v)) : '—'; }
function hay(v)  { return v !== null && v !== undefined && Number.isFinite(Number(v)); }

export async function kpiPlantaView() {
  const now = new Date();
  const estado = {
    year: now.getUTCFullYear(),
    quarter: Math.floor(now.getUTCMonth() / 3) + 1,
    process: null,
    banda: null,           // filtra solo la tabla de detalle
  };

  const panel = el('div', { class: 'space-y-3' });
  const filtros = el('div', { class: 'flex flex-wrap items-end gap-4' });
  let cargando = false;

  // Volver a un trimestre ya visto no tiene por qué pedir nada: los
  // datos del año no cambian mientras uno los mira. Sin esto, cada
  // clic en la franja era una llamada completa.
  const cache = new Map();
  const clave = () => [estado.year, estado.quarter ?? 'anio', estado.process ?? ''].join('|');

  async function load() {
    if (cargando) return;
    const k = clave();
    if (cache.has(k)) {
      clear(panel);
      panel.append(...render(cache.get(k), estado, load));
      pintarFiltros();
      return;
    }
    cargando = true;
    // Se deja lo anterior en pantalla, atenuado, en vez de vaciarlo:
    // un panel en blanco se siente más lento que uno que espera.
    panel.setAttribute('aria-busy', 'true');
    panel.style.opacity = '.55';
    try {
      const r = await api.plantKpiReport({
        year: String(estado.year),
        ...(estado.quarter ? { quarter: String(estado.quarter) } : {}),
        ...(estado.process ? { process: estado.process } : {}),
      });
      cache.set(k, r);
      clear(panel);
      panel.append(...render(r, estado, load));
    } catch (e) {
      clear(panel);
      panel.append(el('p', { class: 'text-[12px] text-crit', text: e.message }));
    } finally {
      cargando = false;
      panel.removeAttribute('aria-busy');
      panel.style.opacity = '';
      pintarFiltros();
    }
  }

  // ── Los filtros, en una fila sobre todo ───────────────────────
  function pintarFiltros() {
    clear(filtros);
    const anios = [estado.year - 1, estado.year, estado.year + 1];
    filtros.append(
      grupoChips('Año', anios.map((y) => ({ v: y, t: String(y) })),
        estado.year, (v) => { estado.year = v; estado.banda = null; cache.clear(); load(); }),
      grupoChips('Periodo',
        [{ v: null, t: 'Año' }, ...TRIMESTRES.map((t) => ({ v: t.q, t: `Q${t.q}` }))],
        estado.quarter, (v) => { estado.quarter = v; estado.banda = null; load(); }, true),
      grupoChips('Proceso',
        [{ v: null, t: 'Todos' }, { v: 'Natural', t: 'Natural' },
         { v: 'Honey', t: 'Honey' }, { v: 'Lavado', t: 'Lavado' }],
        estado.process, (v) => { estado.process = v; estado.banda = null; load(); }),
    );
  }

  pintarFiltros();
  await load();

  return chrome(el('div', {}, [
    pageTitle('KPI de planta', 'Producción, rotación y calidad'),
    filtros,
    panel,
  ]));
}

function grupoChips(titulo, opciones, activo, onPick, acento = false) {
  return el('div', { class: 'flex flex-col gap-[5px]' }, [
    el('span', { class: 'eyebrow', text: titulo }),
    el('div', { class: 'flex gap-1' }, opciones.map((o) => {
      const on = o.v === activo;
      const b = el('button', {
        type: 'button',
        class: `ctrm-chip${on ? ' is-on' : ''}${on && acento && o.v !== null ? ' accent' : ''}`,
        text: o.t,
        'aria-pressed': on ? 'true' : 'false',
      });
      b.addEventListener('click', () => { if (!on) onPick(o.v); });
      return b;
    })),
  ]);
}

function render(r, estado, reload) {
  const out = [];

  // ── La meta del año ─────────────────────────────────────────
  // Va primero porque es contra lo que se mide todo lo demás, y
  // antes había que sumarla a mano desde cuatro tarjetas.
  out.push(bandaMetas(r));

  // ── La franja del año ───────────────────────────────────────
  const strip = el('div', { class: 'ctrm-yearstrip' },
    (r.anio?.trimestres || []).map((t) => {
      const meta = TRIMESTRES.find((x) => x.q === t.quarter);
      const cell = el('button', {
        type: 'button',
        class: `ctrm-qcell${estado.quarter === t.quarter ? ' is-on' : ''}`
             + (t.premio && !t.premio.nivel && !t.premio.sin_calidad_medida ? ' sin-nivel' : ''),
        'aria-pressed': estado.quarter === t.quarter ? 'true' : 'false',
      }, [
        el('p', { class: 'q-name', text: `Q${t.quarter}` }),
        el('p', { class: 'q-bono', text: pct(t.bono) }),
        el('p', { class: 'q-sub', text: meta ? meta.sub : '' }),
        // Logrado / meta: el número solo no dice si el trimestre cumplió.
        el('p', { class: 'q-meta', text: logradoSobreMeta(t) }),
        el('div', { class: 'mt-[9px] space-y-[3px]' }, [
          miniMeter('P', t.produccion.pct, t.produccion.cumple),
          miniMeter('R', t.rotacion.pct, t.rotacion.cumple),
        ]),
        el('p', { class: 'q-rot', text: nivelCorto(t) }),
      ].filter(Boolean));
      cell.addEventListener('click', () => {
        estado.quarter = estado.quarter === t.quarter ? null : t.quarter;
        estado.banda = null;
        reload();
      });
      return cell;
    }));
  out.push(strip);
  out.push(el('p', {
    class: 'text-[10px] text-ink-300 mono mt-[5px]',
    text: 'logrado / meta · P producción · R rotación · clic cambia el detalle',
  }));

  if (r.filtrado) {
    out.push(el('div', { class: 'ctrm-card ctrm-card-pad bg-warn-bg border-warn/30' }, [
      el('p', { class: 'text-[11px] text-warn' }, [
        el('strong', { text: 'Filtro puesto. ' }), r.filtrado.aviso,
      ]),
    ]));
  }

  // ── Héroe + los tres indicadores ────────────────────────────
  const etiqueta = r.quarter ? `Bono Q${r.quarter}` : `Bono ${r.year}`;
  const pr = r.premio || {};
  const hero = el('div', { class: 'ctrm-hero' }, [
    el('p', { class: 'h-lbl', text: etiqueta }),
    // El % de cumplimiento, con el multiplicador de calidad al lado.
    // Ese multiplicador no es decorativo: si la calidad no alcanza
    // nivel, lo que se gana de ese % es CERO.
    el('div', { class: 'flex items-baseline gap-3 flex-wrap' }, [
      el('p', { class: 'h-val', text: pct(r.bono) }),
      multiplicador(pr),
    ]),
    el('p', { class: 'h-sub', text: gana(pr) }),
    el('div', { class: 'mt-[14px] flex gap-[6px] flex-wrap' }, [
      pastilla('producción', r.produccion.cumple),
      pastilla('rotación', r.rotacion.cumple),
    ]),
    el('p', { class: 'h-sub mt-[10px]' }, [
      'del año: ',
      el('strong', { class: 'text-white',
        text: hay(r.anio?.salarios) ? `${sal(r.anio.salarios)} salarios` : '—' }),
    ]),
  ]);

  out.push(el('div', { class: 'grid gap-[10px] mt-[18px] md:grid-cols-[260px_1fr] items-stretch' }, [
    hero,
    el('div', { class: 'grid gap-[10px] sm:grid-cols-3' }, [
      tarjetaProduccion(r), tarjetaRotacion(r), tarjetaCalidad(r),
    ]),
  ]));

  // ── Qué falta ───────────────────────────────────────────────
  // Va antes del detalle: es lo accionable, y lo accionable no se
  // pone debajo de una tabla de 100 filas.
  if (r.pendientes) out.push(...seccionFalta(r));

  // ── Calidad en kilos ────────────────────────────────────────
  out.push(...seccionCalidad(r, estado, reload));

  // ── El detalle ──────────────────────────────────────────────
  out.push(...seccionDetalle(r, estado, reload));

  return out;
}

/**
 * La meta de rotación y el nivel de calidad, en UNA línea: la celda
 * ya lleva el bono, el periodo, logrado/meta y dos medidores.
 */
function nivelCorto(t) {
  const p = t.premio || {};
  const partes = [];
  if (hay(t.meta?.rotation_days)) partes.push(`meta rotación ${NUM0.format(t.meta.rotation_days)} d`);
  if (p.sin_calidad_medida) partes.push('calidad sin medir');
  else if (!p.nivel) partes.push('sin nivel · bono 0');
  else partes.push(`${p.nivel_etiqueta} · ${sal(p.salarios)} sal.`);
  return partes.join(' · ');
}

/** "521.818 / 330.000 · 158%", o lo que se pueda decir. */
function logradoSobreMeta(t) {
  const logrado = t.produccion?.kg_cereza_equivalente;
  const meta = t.meta?.kg_cherry_equivalent;
  if (!hay(meta) || Number(meta) <= 0) {
    return hay(logrado) ? `${KG0.format(logrado)} · sin meta` : 'sin meta';
  }
  return `${KG0.format(logrado || 0)} / ${KG0.format(meta)} · ${pct(t.produccion?.pct)}`;
}

/**
 * La banda de metas del año.
 *
 * El año NO paga nada — el bono es por trimestre —, así que su % se
 * pinta en ámbar y no en rojo: es avance, no veredicto. Pintarlo
 * rojo se leería como un incumplimiento que no existe.
 */
function bandaMetas(r) {
  const a = r.anio || {};
  const meta = a.meta?.kg_cherry_equivalent;
  const logrado = a.produccion?.kg_cereza_equivalente;
  const p = a.produccion?.pct;

  if (!hay(meta) || Number(meta) <= 0) {
    return el('div', { class: 'ctrm-metas' }, [
      el('div', { class: 'm-fila' }, [
        el('span', { class: 'm-tit', text: `Meta ${r.year} · producción` }),
        el('span', { class: 'm-nota',
          text: 'Sin metas cargadas para este año. El tablero mide el avance, pero no contra qué.' }),
        // El que ve esto es quien puede arreglarlo: se le pone el
        // camino, en vez de dejarlo buscando dónde se cargan.
        el('a', { class: 'ctrm-chip ml-auto', href: '#/admin/metas', text: 'Cargar metas' }),
      ]),
    ]);
  }

  const tono = !hay(p) ? 'none' : (Number(p) >= 90 ? 'ok' : 'warn');
  const pagaron = a.trimestres_que_pagaron_produccion;

  return el('div', { class: 'ctrm-metas' }, [
    el('div', { class: 'm-fila' }, [
      el('span', { class: 'm-tit', text: `Meta ${r.year} · producción` }),
      el('span', { class: 'm-cifra' }, [
        el('b', { text: KG0.format(logrado || 0) }),
        `de ${KG0.format(meta)} kg eq.`,
      ]),
      el('span', { class: `m-pct ${tono === 'ok' ? 'text-ok' : 'text-warn'}`, text: pct1(p) }),
    ]),
    meter(p, tono, { en: 90, texto: '90% paga' }),
    el('div', { class: 'm-fila mt-[20px]' }, [
      el('span', { class: 'm-nota',
        text: hay(a.produccion?.falta) && a.produccion.falta > 0
          ? `faltan ${KG0.format(a.produccion.falta)} kg eq. para la meta del año`
          : 'meta del año alcanzada' }),
      hay(pagaron)
        ? el('span', { class: 'm-nota ml-auto',
            text: `${pagaron} de 4 trimestres pagó producción` })
        : null,
    ].filter(Boolean)),
  ]);
}

/**
 * El multiplicador de calidad, al lado del %.
 *
 * El nivel define cuántos salarios hay en juego; el % dice qué
 * fracción se gana. Sin nivel, la fracción se aplica sobre cero.
 */
function multiplicador(pr) {
  if (pr.sin_calidad_medida) {
    return el('span', { class: 'ctrm-pill',
      style: 'background:rgba(255,255,255,.12);color:rgba(255,255,255,.75)',
      text: '× calidad sin medir' });
  }
  if (!pr.nivel) {
    // Amarillo sobre navy, no gris: sin nivel el bono es cero, y eso
    // no puede leerse como un detalle secundario.
    return el('span', { class: 'ctrm-pill crit', text: '× sin nivel = 0' });
  }
  const extra = pr.bono_adicional > 0 ? ` + ${sal(pr.bono_adicional)}` : '';
  return el('span', { class: 'ctrm-pill dark',
    text: `× ${pr.nivel_etiqueta} = ${pr.salarios_base} ${pr.salarios_base === 1 ? 'salario' : 'salarios'}${extra}` });
}

/** Lo que de verdad se gana, en salarios. */
function gana(pr) {
  if (pr.sin_calidad_medida) return 'sin puntajes de calidad no se puede calcular el bono';
  if (!pr.nivel) return 'la calidad no alcanzó ningún nivel: el bono es cero';
  return `se gana ${sal(pr.salarios)} ${pr.salarios === 1 ? 'salario' : 'salarios'}`;
}

function pastilla(nombre, cumple) {
  if (cumple === null) {
    return el('span', { class: 'ctrm-pill', style: 'background:rgba(255,255,255,.12);color:rgba(255,255,255,.75)',
      text: `${nombre} sin dato` });
  }
  return cumple > 0
    ? el('span', { class: 'ctrm-pill dark', text: `${nombre} paga` })
    : el('span', { class: 'ctrm-pill', style: 'background:rgba(255,255,255,.12);color:rgba(255,255,255,.75)',
        text: `${nombre} no` });
}

function tarjeta(titulo, peso, hijos) {
  return el('div', { class: 'stat-card flex flex-col' }, [
    el('div', { class: 'flex justify-between items-baseline gap-2' }, [
      el('span', { class: 'eyebrow', text: titulo }),
      el('span', { class: 'ctrm-pill muted', text: peso }),
    ]),
    ...hijos,
  ]);
}

function valorGrande(texto, unidad, tono) {
  return el('p', {
    class: `font-display font-bold leading-none tracking-loose mt-2 mb-[2px] text-[30px] ${tono || 'text-navy'}`,
  }, [texto, unidad ? el('span', { class: 'text-[17px]', text: unidad }) : null].filter(Boolean));
}

function meter(valor, tono, limite) {
  const ancho = hay(valor) ? Math.max(0, Math.min(100, Number(valor))) : 0;
  const m = el('div', {
    class: `ctrm-meter m-${tono}${limite ? ' has-limit' : ''} mt-[9px]`,
    role: 'img',
    'aria-label': hay(valor) ? `${NUM0.format(valor)} por ciento` : 'sin dato',
  }, [
    el('div', { class: `fill${ancho >= 100 ? ' is-full' : ''}`, style: `width:${ancho}%` }),
  ]);
  if (limite) {
    m.append(el('span', { class: 'limit', 'data-l': limite.texto, style: `left:${limite.en}%` }));
  }
  return m;
}

function miniMeter(letra, valor, cumple) {
  return el('div', { class: 'q-row' }, [
    el('span', { class: 'lbl', text: letra }),
    meter(valor, tonoDe(valor, cumple)),
  ]);
}

/** El color del medidor: lo decide si PAGA, no qué tan lleno está. */
function tonoDe(valor, cumple) {
  if (!hay(valor) || !hay(cumple)) return 'none';
  return Number(cumple) > 0 ? 'ok' : 'crit';
}

function tarjetaProduccion(r) {
  const p = r.produccion;
  const aMano = (p.meses_cargados_a_mano || []).length;
  return tarjeta('Producción', '60%', [
    valorGrande(hay(p.pct) ? NUM0.format(p.pct) : '—', hay(p.pct) ? '%' : '',
      !hay(p.pct) ? '' : (p.cumple > 0 ? 'text-ok' : 'text-crit')),
    el('p', { class: 'text-[11px] text-ink-500',
      text: `${kg2(p.kg_cereza_equivalente)} de ${kg2(r.meta.kg_cherry_equivalent)} kg eq.` }),
    meter(p.pct, tonoDe(p.pct, p.cumple), { en: 90, texto: '90% paga' }),
    el('div', { class: 'flex justify-between mono text-[10px] text-ink-300 mt-[7px]' }, [
      el('span', { text: aMano > 0 ? `${aMano} ${aMano === 1 ? 'mes' : 'meses'} a mano` : 'de la meta' }),
      puntos(p.cumple),
    ]),
  ]);
}

function tarjetaRotacion(r) {
  const x = r.rotacion;
  return tarjeta('Rotación', '40%', [
    valorGrande(num2(x.dias_promedio), hay(x.dias_promedio) ? ' d' : '',
      !hay(x.dias_promedio) ? '' : (x.cumple > 0 ? 'text-ok' : 'text-crit')),
    el('p', { class: 'text-[11px] text-ink-500',
      text: hay(r.meta.rotation_days)
        ? `meta ${NUM0.format(r.meta.rotation_days)} d · ${x.baches} baches`
        : `${x.baches} baches · sin meta` }),
    meter(x.pct, tonoDe(x.pct, x.cumple)),
    el('div', { class: 'flex justify-between mono text-[10px] text-ink-300 mt-[7px]' }, [
      el('span', { text: x.sin_fecha > 0 ? `${x.sin_fecha} sin fecha` : (x.razon || '') }),
      puntos(x.cumple),
    ]),
  ]);
}

function tarjetaCalidad(r) {
  const c = r.calidad;
  const alcanzado = [...(c.niveles || [])].reverse().find((n) => n.cumple) || null;
  const n1 = (c.niveles || []).find((n) => n.nivel === 1);
  return tarjeta('Calidad', 'nivel', [
    valorGrande(alcanzado ? alcanzado.etiqueta : (c.kg_con_puntaje > 0 ? 'ninguno' : '—'), '',
      alcanzado ? 'text-navy' : 'text-ink-300'),
    el('p', { class: 'text-[11px] text-ink-500',
      text: n1 && hay(n1.share)
        ? `${NUM0.format(n1.share)}% del volumen ≥ 86 pts`
        : 'sin volumen catado' }),
    meter(n1 ? n1.share : null, n1 && n1.cumple ? 'ok' : (n1 ? 'crit' : 'none'),
      { en: 80, texto: '80% N1' }),
    el('div', { class: 'flex justify-between mono text-[10px] text-ink-300 mt-[7px]' }, [
      el('span', { text: 'del volumen catado' }),
      alcanzado
        ? el('span', { class: 'ctrm-pill ok px-[6px] py-[1px]', text: 'alcanzado' })
        : el('span', { class: 'ctrm-pill muted px-[6px] py-[1px]', text: '—' }),
    ]),
  ]);
}

function puntos(cumple) {
  if (!hay(cumple)) return el('span', { class: 'ctrm-pill muted px-[6px] py-[1px]', text: 'sin dato' });
  const tono = cumple >= 95 ? 'ok' : (cumple > 0 ? 'warn' : 'crit');
  return el('span', { class: `ctrm-pill ${tono} px-[6px] py-[1px]`, text: `${NUM0.format(cumple)} pts` });
}

// ── Qué falta ─────────────────────────────────────────────────
//
// Nueve indicadores FIJOS, siempre los mismos y en el mismo orden.
// Los que cumplen siguen apareciendo: si desaparecieran, la lista
// cambiaría de forma cada trimestre y habría que releerla entera en
// vez de escanearla.
//
// Calidad va primero aunque el documento la liste al final: es la
// que multiplica. Sin nivel, lo que se haga en producción y rotación
// vale cero, y mandar al equipo a producir sería mandarlo a correr
// en la dirección equivocada.

function seccionFalta(r) {
  const p = r.pendientes;
  const pr = r.premio || {};
  const cab = el('div', { class: 'f-head' }, [
    el('div', {}, [
      el('p', { class: 'eyebrow',
        text: `Qué falta en ${r.quarter ? `Q${r.quarter} ` : ''}${r.year}` }),
      hay(p.dias_restantes)
        ? el('p', { class: 'mono text-[10px] text-ink-500 mt-[2px]',
            text: `quedan ${NUM0.format(p.dias_restantes)} ${p.dias_restantes === 1 ? 'día' : 'días'}` })
        : el('p', { class: 'mono text-[10px] text-ink-300 mt-[2px]', text: 'periodo cerrado' }),
    ]),
    el('span', { class: `ctrm-pill ${pr.salarios > 0 ? 'ok' : 'crit'}`,
      text: `bono hoy · ${sal(pr.salarios || 0)} ${pr.salarios === 1 ? 'salario' : 'salarios'}` }),
  ]);

  return [
    el('div', { class: 'flex justify-between items-baseline mt-[22px] mb-[9px]' }, [
      el('p', { class: 'eyebrow', text: 'Qué falta y qué tocaría hacer' }),
    ]),
    el('div', { class: 'ctrm-falta' }, [
      cab,
      grupoCalidad(p, pr),
      grupoProduccion(r, p),
      grupoRotacion(r, p),
    ]),
  ];
}

/** Una fila de indicador: etiqueta · valor · progreso · estado. */
function indicador(etiqueta, valor, progreso, estado, barra) {
  return el('div', { class: 'ctrm-ind' }, [
    el('span', { class: 'i-et', text: etiqueta }),
    el('span', { class: 'i-va' }, [
      valor,
      barra
        ? el('span', { class: 'i-bar' }, [
            el('i', { style: `width:${Math.max(0, Math.min(100, barra.pct))}%;background:var(--${barra.tono})` }),
          ])
        : null,
    ].filter(Boolean)),
    el('span', { class: 'i-pr', text: progreso || '' }),
    el('span', { class: 'i-es' }, [estado].filter(Boolean)),
  ]);
}

/** Tres estados, no cinco: con más matices nadie distingue el tercero del cuarto. */
function estadoPill(clase, texto) {
  return el('span', { class: `ctrm-pill ${clase} text-[9px] px-[7px] py-[1px]`, text: texto });
}
const FALTA = () => estadoPill('crit', 'falta');
const CERCA = () => estadoPill('warn', 'cerca');
const LISTO = () => estadoPill('ok', 'listo');

function valor(partes) {
  return el('span', {}, partes.map((x) =>
    (typeof x === 'string' ? x : el('b', { text: x.b }))));
}

function grupoCalidad(p, pr) {
  const c = p.calidad;
  const sc = c.sin_catar;
  const filas = [];

  filas.push(indicador('sin catar',
    sc.baches > 0
      ? valor([{ b: NUM0.format(sc.baches) }, ` ${sc.baches === 1 ? 'lote' : 'lotes'} · ${kg2(sc.kg)} kg`])
      : valor(['todo catado']),
    hay(sc.pct_del_volumen) && sc.baches > 0 ? `${NUM0.format(sc.pct_del_volumen)}% del vol.` : '',
    sc.baches > 0
      ? el('a', { class: 'ctrm-chip text-[10px]', href: '#/calidad', text: '→ cargar' })
      : LISTO()));

  for (const n of c.niveles) {
    const val = n.cumple
      ? valor(['alcanzado'])
      : (n.kg_faltantes > 0
          ? valor(['faltan ', { b: `${kg2(n.kg_faltantes)} kg` }, ` ≥ ${NUM0.format(n.minScore)} pts`])
          : valor(['sin volumen catado']));
    const prog = hay(n.share_actual)
      ? `${NUM0.format(n.share_actual)} / ${NUM0.format(n.share_pedido)}%`
      : `— / ${NUM0.format(n.share_pedido)}%`;
    const barra = hay(n.share_actual) && n.share_pedido > 0
      ? { pct: (n.share_actual / n.share_pedido) * 100, tono: n.cumple ? 'ok' : 'crit' }
      : null;
    filas.push(indicador(n.etiqueta, val, prog, n.cumple ? LISTO() : FALTA(), barra));
  }

  // Los salarios del nivel son enteros (1, 2, 3): "Nivel 1 1,00"
  // se lee peor que "Nivel 1 = 1".
  const vale = c.niveles.map((n) => `${n.etiqueta} = ${NUM0.format(n.salarios)}`).join(' · ');
  return el('div', { class: 'f-grupo' }, [
    el('div', { class: 'f-gh' }, [
      el('b', { text: 'Calidad' }),
      el('span', { text: pr.sin_calidad_medida
        ? 'sin medir · no se puede calcular el bono'
        : (pr.nivel ? `${pr.nivel_etiqueta} · es lo que multiplica` : 'sin nivel · hoy el bono es CERO por esto') }),
    ]),
    ...filas,
    el('p', { class: 'f-vale' }, ['vale · ', el('b', { text: vale }), ' salarios']),
  ]);
}

function grupoProduccion(r, p) {
  const pp = p.produccion;
  const filas = [];
  const pct = r.produccion.pct;

  filas.push(indicador(`para el ${NUM0.format(pp.umbral_pct)}%`,
    !hay(pp.kg_para_umbral) ? valor(['sin meta cargada'])
      : (pp.kg_para_umbral > 0
          ? valor(['faltan ', { b: `${kg2(pp.kg_para_umbral)} kg eq.` }])
          : valor(['umbral alcanzado'])),
    hay(pct) ? `${NUM0.format(pct)} / ${NUM0.format(pp.umbral_pct)}%` : '',
    !hay(pp.kg_para_umbral) ? null : (pp.kg_para_umbral > 0 ? CERCA() : LISTO()),
    hay(pct) ? { pct: (pct / pp.umbral_pct) * 100, tono: pp.kg_para_umbral > 0 ? 'warn' : 'ok' } : null));

  filas.push(indicador('ritmo',
    hay(pp.ritmo_necesario)
      ? valor([{ b: `${kg2(pp.ritmo_necesario)} kg eq./día` },
               hay(pp.ritmo_actual) ? ` · hoy ${kg2(pp.ritmo_actual)}` : ''])
      : valor(['periodo cerrado']),
    hay(p.dias_restantes) ? `${NUM0.format(p.dias_restantes)} días` : '',
    !hay(pp.ritmo_necesario) ? null
      : (hay(pp.ritmo_actual) && pp.ritmo_actual >= pp.ritmo_necesario ? LISTO() : CERCA())));

  const ep = pp.en_proceso;
  filas.push(indicador('en proceso',
    ep.baches > 0
      ? valor([{ b: NUM0.format(ep.baches) }, ` ${ep.baches === 1 ? 'bache' : 'baches'} · ${kg2(ep.kg_cereza_equivalente)} kg eq.`])
      : valor(['ninguno']),
    ep.baches > 0 ? 'aún pueden entrar' : '',
    ep.baches > 0 ? CERCA() : null));

  return el('div', { class: 'f-grupo' }, [
    el('div', { class: 'f-gh' }, [
      el('b', { text: 'Producción' }),
      el('span', { text: `${pct === null ? '—' : NUM0.format(pct) + '%'} de la meta · pesa 60%` }),
    ]),
    ...filas,
    hay(pp.kg_para_umbral) && pp.kg_para_umbral > 0
      ? el('p', { class: 'f-vale' }, ['vale · llegar al ', el('b', { text: `${NUM0.format(pp.umbral_pct)}%` }),
          ' sube el cumplimiento de ', el('b', { text: pct1(r.bono) }), ' a ',
          el('b', { text: pct1(90 * 0.6 + (Number(r.rotacion.cumple) || 0) * 0.4) })])
      : null,
  ].filter(Boolean));
}

function grupoRotacion(r, p) {
  const pr2 = p.rotacion;
  const filas = [];
  const meta = r.meta.rotation_days;
  const prom = r.rotacion.dias_promedio;

  filas.push(indicador('margen',
    hay(pr2.margen_dias)
      ? valor([{ b: `${num2(Math.abs(pr2.margen_dias))} días` }, pr2.margen_dias >= 0 ? ' de sobra' : ' pasado'])
      : valor(['sin lotes cerrados']),
    hay(prom) && hay(meta) ? `${num2(prom)} / ${NUM0.format(meta)}` : '',
    !hay(pr2.margen_dias) ? null
      : (pr2.margen_dias < 0 ? FALTA() : (pr2.margen_dias < 2 ? CERCA() : LISTO())),
    hay(prom) && hay(meta) ? { pct: (prom / meta) * 100, tono: pr2.margen_dias >= 0 ? 'warn' : 'crit' } : null));

  const sd = pr2.sin_despachar;
  filas.push(indicador('sin despachar',
    sd.baches > 0
      ? valor([{ b: NUM0.format(sd.baches) }, ` ${sd.baches === 1 ? 'bache' : 'baches'}`,
               hay(sd.dias_mas_viejo) ? ` · más viejo ${NUM0.format(sd.dias_mas_viejo)} d` : ''])
      : valor(['ninguno']),
    sd.baches > 0 ? `${kg2(sd.kg)} kg` : '',
    sd.baches > 0 ? FALTA() : LISTO()));

  return el('div', { class: 'f-grupo' }, [
    el('div', { class: 'f-gh' }, [
      el('b', { text: 'Rotación' }),
      el('span', { text: hay(prom)
        ? `${num2(prom)} días · meta ${hay(meta) ? NUM0.format(meta) : '—'} · ${r.rotacion.cumple > 0 ? 'cumple' : 'no cumple'}`
        : 'sin lotes cerrados' }),
    ]),
    ...filas,
    hay(meta)
      ? el('p', { class: 'f-vale' }, ['vale · pasar de ', el('b', { text: `${NUM0.format(meta)}` }),
          ' a ', el('b', { text: `${NUM0.format(meta + 1)} días` }), ' baja el cumplimiento de 100% a 90%'])
      : null,
  ].filter(Boolean));
}

// ── Calidad, en kilos ─────────────────────────────────────────
function seccionCalidad(r, estado, reload) {
  const c = r.calidad;
  const bandas = (c.bandas || []).filter((b) => b.kg > 0);
  const total = c.kg_con_puntaje || 0;

  const barra = el('div', { class: 'ctrm-segbar' }, bandas.map((b) => {
    const d = BANDAS[b.clave] || BANDAS.bajo;
    const seg = el('button', {
      type: 'button',
      class: 'seg',
      style: `width:${b.share}%;background:${d.color};color:${d.texto}`,
      title: `${d.label} · ${fmtKg2(b.kg)} · ${pct(b.share)}`,
      'aria-label': `${d.label}, ${fmtKg2(b.kg)}, ${num2(b.share)} por ciento`,
      text: b.share >= 12 ? `${fmtKg2(b.kg)} · ${pct(b.share)}` : '',
    });
    seg.addEventListener('click', () => {
      estado.banda = estado.banda === b.clave ? null : b.clave;
      reload();
    });
    return seg;
  }));

  const leyenda = el('div', { class: 'ctrm-seg-legend' }, [
    ...bandas.map((b) => el('span', {}, [
      el('i', { style: `background:${(BANDAS[b.clave] || BANDAS.bajo).color}` }),
      (BANDAS[b.clave] || BANDAS.bajo).label,
    ])),
    c.kg_sin_puntaje > 0
      ? el('span', { class: 'text-ink-300', text: `sin catar: ${fmtKg2(c.kg_sin_puntaje)}, fuera del cálculo` })
      : null,
  ].filter(Boolean));

  const catadoTotal = total + (c.kg_sin_puntaje || 0);
  const resumen = el('div', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-[10px] mt-[14px] pt-3 border-t border-ink-50' }, [
    dato('Catado', fmtKg2(total)),
    dato('Del total', catadoTotal > 0 ? `${NUM2.format((total / catadoTotal) * 100)}%` : '—'),
    dato('Castigo humedad', num2(c.humedad?.castigo ?? 0),
      (c.humedad?.castigo ?? 0) > 0 ? 'text-warn' : 'text-ok'),
    dato('Café húmedo', (c.humedad?.kg_humedo ?? 0) > 0 ? fmtKg2(c.humedad.kg_humedo) : 'ninguno'),
  ]);

  return [
    el('div', { class: 'flex justify-between items-baseline mt-[22px] mb-[9px]' }, [
      el('p', { class: 'eyebrow', text: `Calidad ${r.quarter ? `Q${r.quarter}` : r.year} · en kilos` }),
      total > 0
        ? el('span', { class: 'ctrm-pill muted', text: 'clic en un bloque filtra la tabla' })
        : null,
    ].filter(Boolean)),
    el('div', { class: 'ctrm-card ctrm-card-pad' },
      total > 0
        ? [barra, leyenda, resumen]
        : [el('p', { class: 'text-[12px] text-ink-500',
            text: 'Ningún bache de este periodo tiene puntaje de Forest todavía.' })]),
  ];
}

function dato(titulo, valor, tono) {
  return el('div', {}, [
    el('p', { class: 'eyebrow', text: titulo }),
    el('p', { class: `mono text-[15px] mt-[3px] ${tono || 'text-navy'}`, text: valor }),
  ]);
}

// ── El detalle ────────────────────────────────────────────────
function seccionDetalle(r, estado, reload) {
  // El endpoint ya ordena, pero la tabla no depende de eso: una
  // tabla que cambia de orden entre filtros es una tabla en la que
  // no se puede seguir una fila con el dedo.
  const todos = [...(r.baches || [])].sort((a, b) =>
    String(a.bache_code).localeCompare(String(b.bache_code), 'es', { numeric: true }));
  const filas = estado.banda
    ? todos.filter((b) => (estado.banda === 'sin' ? b.banda === null : b.banda === estado.banda))
    : todos;

  const opciones = [
    { v: null, t: 'Todos' }, { v: 'n3', t: '≥ 88' }, { v: 'n2', t: '87+' },
    { v: 'n1', t: '86+' }, { v: 'bajo', t: 'bajo 86' }, { v: 'sin', t: 'sin catar' },
  ];
  const chips = el('div', { class: 'flex gap-1 flex-wrap' }, opciones.map((o) => {
    const on = o.v === estado.banda;
    const b = el('button', { type: 'button', class: `ctrm-chip${on ? ' is-on' : ''}`,
      text: o.t, 'aria-pressed': on ? 'true' : 'false' });
    b.addEventListener('click', () => { estado.banda = on ? null : o.v; reload(); });
    return b;
  }));

  const head = ['Bache', 'Proceso', 'Entra', 'Seco', 'Despacho',
                'kg eq.', 'kg seco', 'Días', 'Puntaje', 'Hum.', 'Nivel'];
  const numCols = new Set([5, 6, 7, 8, 9]);

  // responsive-stack: once columnas no caben en un telefono; en
  // angosto cada fila se vuelve una tarjeta con sus etiquetas.
  const tabla = el('table', { class: 'responsive-stack w-full border-collapse text-[11.5px]' }, [
    el('thead', {}, [el('tr', {}, head.map((h, i) => el('th', {
      class: `eyebrow text-left px-2 py-[7px] border-b border-sand whitespace-nowrap${numCols.has(i) ? ' text-right' : ''}`,
      text: h,
    })))]),
    el('tbody', {}, filas.length === 0
      ? [el('tr', {}, [el('td', { colspan: String(head.length),
          class: 'px-2 py-4 text-center text-ink-500 text-[12px]',
          text: 'Ningún bache con ese filtro.' })])]
      : filas.map((b) => etiquetarFila(el('tr', { class: 'hover:bg-[#fcfcfa]' }, [
          td(b.bache_code, 'mono text-[10.5px] text-navy font-medium'),
          td(b.process_type || '—'),
          td(b.start_date ? fmtDate(b.start_date) : '—'),
          td(b.ready_date ? fmtDate(b.ready_date) : '—'),
          td(b.shipped_date ? fmtDate(b.shipped_date) : '—'),
          tdNum(b.kg_cereza_equivalente),
          tdNum(b.kg_dried_output),
          tdNum(b.dias, 0),
          tdNum(b.score),
          tdNum(b.final_humidity),
          el('td', { class: 'px-2 py-[7px] border-b border-ink-50' }, [pastillaBanda(b.banda)]),
        ]), head))),
    filas.length > 0 ? el('tfoot', {}, [el('tr', { class: 'bg-ink-50 font-semibold' }, [
      el('td', { colspan: '5', class: 'eyebrow px-2 py-[7px]',
        text: `Total ${filas.length} ${filas.length === 1 ? 'bache' : 'baches'}` }),
      tdNum(suma(filas, 'kg_cereza_equivalente')),
      tdNum(suma(filas, 'kg_dried_output')),
      tdNum(promedio(filas, 'dias'), 0),
      tdNum(promedio(filas, 'score')),
      tdNum(promedio(filas, 'final_humidity')),
      el('td', {}),
    ])]) : null,
  ].filter(Boolean));

  return [
    el('div', { class: 'flex justify-between items-baseline gap-3 flex-wrap mt-[22px] mb-[9px]' }, [
      el('div', {}, [
        el('p', { class: 'eyebrow', text: `Detalle · ${r.quarter ? `Q${r.quarter} ` : ''}${r.year}` }),
        el('p', { class: 'text-[11px] text-ink-500 mt-[2px]',
          text: `${filas.length} de ${todos.length} baches` }),
      ]),
      chips,
    ]),
    el('div', { class: 'ctrm-card overflow-x-auto' }, [tabla]),
  ];
}

function td(texto, clase) {
  return el('td', { class: `px-2 py-[7px] border-b border-ink-50 ${clase || ''}`, text: texto });
}
function tdNum(valor, dec = 2) {
  // Un null NO es cero: "sin catar" y "sacó cero" son cosas
  // distintas y llevan a decisiones distintas.
  const t = valor === null || valor === undefined
    ? '—'
    : new Intl.NumberFormat('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec })
        .format(Number(valor));
  return el('td', { class: 'px-2 py-[7px] border-b border-ink-50 text-right mono text-[10.5px] tabular-nums', text: t });
}
function pastillaBanda(clave) {
  if (!clave) return el('span', { class: 'ctrm-pill muted', text: 'sin catar' });
  const d = BANDAS[clave];
  const corto = { n3: 'N3', n2: 'N2', n1: 'N1', bajo: '—' }[clave];
  return el('span', { class: 'ctrm-pill', style: `background:${d.color};color:${d.texto}`, text: corto });
}
function suma(filas, campo) {
  const v = filas.map((f) => f[campo]).filter((x) => x !== null && x !== undefined);
  return v.length === 0 ? null : v.reduce((a, b) => a + Number(b), 0);
}
function promedio(filas, campo) {
  const v = filas.map((f) => f[campo]).filter((x) => x !== null && x !== undefined);
  return v.length === 0 ? null : v.reduce((a, b) => a + Number(b), 0) / v.length;
}
