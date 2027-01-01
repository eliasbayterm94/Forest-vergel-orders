// El tablero de KPI de planta, por trimestre.
//
// Mide, no paga: el bono en plata se calcula fuera de este sistema.
//
// Tres indicadores con reglas distintas, y la pantalla tiene que
// dejar clara cuál es cuál:
//   · Producción 60 % — se gana desde el 90 %, que es un UMBRAL.
//     89 % no paga el 89 %: no paga nada.
//   · Rotación   40 % — acá MENOS es mejor. Llegar a 30 días con
//     meta 35 es cumplir, no sobre-cumplir.
//   · Calidad         — % del VOLUMEN sobre cada umbral de puntaje.

import { el, clear } from '../ui/el.js';
import { api } from '../api.js';
import { chrome, pageTitle } from './_chrome.js';
import { fmtKg2 } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { withBusy } from '../ui/busy.js';

const TRIMESTRES = [
  { q: 1, label: 'Q1 · ene-mar' }, { q: 2, label: 'Q2 · abr-jun' },
  { q: 3, label: 'Q3 · jul-sep' }, { q: 4, label: 'Q4 · oct-dic' },
];

export async function kpiPlantaView({ session }) {
  const now = new Date();
  const yearInput = el('input', {
    type: 'number', min: '2020', max: '2100',
    value: String(now.getUTCFullYear()), class: 'ctrm-input mono w-24',
  });
  const qSelect = el('select', { class: 'ctrm-input w-40' },
    TRIMESTRES.map((t) => el('option', { value: String(t.q) }, [t.label])));
  qSelect.value = String(Math.floor(now.getUTCMonth() / 3) + 1);

  const panel = el('div', { class: 'space-y-3' });
  const verBtn = el('button', { class: 'ctrm-btn ctrm-btn-primary', type: 'button' }, ['Ver']);

  async function load() {
    await withBusy(verBtn, 'Cargando…', async () => {
      try {
        const r = await api.plantKpiReport({
          year: yearInput.value, quarter: qSelect.value,
        });
        clear(panel);
        panel.append(...render(r));
      } catch (e) {
        clear(panel);
        panel.append(el('p', { class: 'text-[12px] text-crit', text: e.message }));
      }
    });
  }
  verBtn.addEventListener('click', load);
  await load();

  return chrome(el('div', {}, [
    pageTitle('KPI de planta', 'Producción, rotación y calidad del trimestre'),
    el('section', { class: 'ctrm-card ctrm-card-pad space-y-2' }, [
      el('div', { class: 'flex flex-wrap items-end gap-2' }, [
        el('div', {}, [el('label', { class: 'ctrm-label', text: 'Año' }), yearInput]),
        el('div', {}, [el('label', { class: 'ctrm-label', text: 'Trimestre' }), qSelect]),
        verBtn,
      ]),
      el('p', { class: 'text-[11px] text-ink-500',
        text: 'Mide el cumplimiento, no calcula el bono en plata.' }),
    ]),
    panel,
  ]), { session, active: '/kpi-planta' });
}

function render(r) {
  const out = [];
  const meta = r.meta || {};
  const p = r.produccion || {};
  const rot = r.rotacion || {};
  const cal = r.calidad || {};

  // ── Producción ──────────────────────────────────────────────
  const manuales = p.meses_cargados_a_mano || [];
  out.push(card('Producción', '60 % del bono', [
    big(p.kg_cereza_equivalente, 'de cereza equivalente',
        meta.kg_cherry_equivalent ? `meta ${fmtKg2(meta.kg_cherry_equivalent)}` : 'sin meta'),
    verdict(p.pct, p.cumple, p.razon),
    p.kg_calculado_de_baches != null && manuales.length > 0
      ? el('p', { class: 'text-[11px] text-warn' }, [
          el('strong', { text: '⚠ ' }),
          `${manuales.length} mes(es) con cifra cargada a mano. `
          + `Los baches del trimestre suman ${fmtKg2(p.kg_calculado_de_baches)}.`,
        ])
      : null,
    ...manuales.map((m) => el('p', { class: 'text-[11px] text-ink-500',
      text: `  mes ${m.mes}: ${fmtKg2(m.kg)} — ${m.motivo || 'sin motivo'}` })),
    el('p', { class: 'text-[11px] text-ink-500',
      text: `${p.baches || 0} bache(s) entraron a planta en el trimestre. `
          + 'Despulpado cuenta ×2 y seco ×5.' }),
  ]));

  // ── Rotación ────────────────────────────────────────────────
  out.push(card('Rotación', '40 % del bono', [
    big(rot.dias_promedio, 'días promedio',
        meta.rotation_days ? `meta ≤ ${meta.rotation_days} días` : 'sin meta', false),
    verdict(rot.pct, rot.cumple, rot.razon),
    el('p', { class: 'text-[11px] text-ink-500',
      text: `${rot.baches || 0} bache(s) despachados. Del día que entra a planta `
          + 'al primer despacho. Las mezclas no cuentan: heredan la fecha de sus componentes.' }),
    (rot.sin_fecha || 0) > 0
      ? el('p', { class: 'text-[11px] text-warn',
          text: `${rot.sin_fecha} sin fecha de entrada, quedan fuera del promedio.` })
      : null,
  ]));

  // ── Calidad ─────────────────────────────────────────────────
  const hum = cal.humedad || {};
  out.push(card('Calidad', 'bono aparte', [
    el('div', { class: 'grid grid-cols-[1fr_6rem_6rem_5rem] gap-2 text-[10px] uppercase tracking-eyebrow text-ink-500' },
      [el('span', { text: 'Nivel' }), el('span', { class: 'text-right', text: 'Volumen' }),
       el('span', { class: 'text-right', text: 'Pide' }), el('span', { text: '' })]),
    ...(cal.niveles || []).map((n) => el('div',
      { class: 'grid grid-cols-[1fr_6rem_6rem_5rem] gap-2 items-center py-1 border-t border-sand text-[12px]' }, [
        el('span', { text: `${n.etiqueta} · ≥ ${n.minScore} pts` }),
        el('span', { class: 'text-right font-mono',
          text: n.share == null ? '—' : `${n.share}%` }),
        el('span', { class: 'text-right font-mono text-ink-500', text: `${n.minShare}%` }),
        el('span', { class: n.cumple ? 'text-ok font-semibold' : 'text-ink-300',
          text: n.cumple ? '✓' : '—' }),
      ])),
    el('p', { class: 'text-[11px] text-ink-500 pt-1',
      text: `${fmtKg2(cal.kg_con_puntaje || 0)} con puntaje de Forest.` }),
    (cal.kg_sin_puntaje || 0) > 0
      ? el('p', { class: 'text-[11px] text-warn',
          text: `${fmtKg2(cal.kg_sin_puntaje)} SIN catar. No cuentan como reprobados, `
              + 'pero tampoco suman: hay que catarlos.' })
      : null,
    hum.castigo > 0
      ? el('p', { class: 'text-[11px] text-crit',
          text: `Humedad: ${hum.pct_fuera}% del volumen fuera de 10-12% `
              + `→ −${hum.castigo} puntos al cierre del trimestre.` })
      : el('p', { class: 'text-[11px] text-ink-500',
          text: hum.kg_medidos ? 'Humedad: todo dentro de 10-12%.' : 'Humedad: sin datos.' }),
  ]));

  return out;
}

function card(titulo, peso, children) {
  return el('section', { class: 'ctrm-card ctrm-card-pad mt-3 space-y-2' }, [
    el('div', { class: 'flex items-baseline justify-between' }, [
      el('p', { class: 'eyebrow text-[10px]', text: titulo }),
      el('span', { class: 'text-[10px] text-ink-500', text: peso }),
    ]),
    ...children.filter(Boolean),
  ]);
}

/**
 * La cifra grande.
 *
 * `esKg` importa: fmtKg2 ya trae la unidad pegada, asi que usarlo
 * para DIAS imprimia "29,50 kg" y para kg imprimia "kg kg". Los dos
 * se leen mal y el primero ademas miente.
 */
function big(valor, unidad, meta, esKg = true) {
  const txt = valor == null ? '—'
    : (esKg ? fmtKg2(valor) : NUM2.format(Number(valor)));
  return el('div', { class: 'flex items-baseline gap-2 flex-wrap' }, [
    el('span', { class: 'text-2xl font-semibold text-navy mono', text: txt }),
    el('span', { class: 'text-[12px] text-ink-500', text: unidad }),
    el('span', { class: 'text-[11px] text-ink-300', text: `· ${meta}` }),
  ]);
}

const NUM2 = new Intl.NumberFormat('es-CO',
  { minimumFractionDigits: 1, maximumFractionDigits: 2 });

/** El veredicto, con el color que corresponde. */
function verdict(pct, cumple, razon) {
  if (cumple == null) {
    return el('p', { class: 'text-[12px] text-ink-300', text: razon || 'sin datos' });
  }
  const ok = cumple > 0;
  return el('p', { class: `text-[13px] ${ok ? 'text-ok' : 'text-crit'} font-semibold` }, [
    `${pct == null ? '—' : pct}% `,
    el('span', { class: 'font-normal text-ink-500',
      text: ok ? `→ cumple ${cumple}% · ${razon}` : `→ no cumple · ${razon}` }),
  ]);
}
