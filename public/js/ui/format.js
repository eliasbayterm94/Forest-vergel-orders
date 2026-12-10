// Locale-aware formatting (Spanish, Colombia).
// Operador prefiere ver kg como enteros (sin decimales). Redondeamos
// half-up antes de formatear para evitar artefactos como "12.999,999".
const NF_KG = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });

export const fmtKg     = (n) => `${NF_KG.format(Math.round(Number(n || 0)))} kg`;
export const fmtNumber = (n) => NF_KG.format(Math.round(Number(n || 0)));

// fmtKg redondea a kg enteros, que está bien para una lista pero NO
// para una cadena de pesos que tiene que cuadrar: 12.450 − 981 da
// 11.469, no 11.470. Donde el número se resta contra otro, se usa este.
// fmtKg se deja intacto a propósito: lo usa toda la app.
const NF_KG2 = new Intl.NumberFormat('es-CO', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
export const fmtKg2 = (n) => `${NF_KG2.format(Number(n || 0))} kg`;

export const INTENSITY_LABEL = {
  media:    'Media',
  alta:     'Alta',
  muy_alta: 'Muy alta',
};
export const fmtIntensity = (v) => (v ? (INTENSITY_LABEL[v] || v) : '');

export function fmtDate(yyyyMmDd) {
  if (!yyyyMmDd) return '—';
  const [y, m, d] = String(yyyyMmDd).split('T')[0].split('-').map(Number);
  if (!y || !m || !d) return yyyyMmDd;
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

const STATUS_LABEL = {
  Pending:           'Pendiente',
  Accepted:          'Aceptado',
  PartiallyAccepted: 'Aceptado parcial',
  Rejected:          'Rechazado',
  InProduction:      'En producción',
  Completed:         'Completado',
  Cancelled:         'Cancelado',
  // Lot statuses
  InFermentation: 'En fermentación',
  Drying:         'Secado',
  Resting:        'Reposo',
  Ready:          'Listo',
  Delivered:      'Entregado',
};
export const statusLabel = (s) => STATUS_LABEL[s] || s;

// Maps each status to a CTRM pill kind (ok | warn | crit | roll | muted)
const STATUS_PILL = {
  Pending:           'warn',
  Accepted:          'ok',
  PartiallyAccepted: 'warn',
  Rejected:          'crit',
  InProduction:      'roll',
  Completed:         'ok',
  Cancelled:         'muted',
  InFermentation:    'roll',
  Drying:            'roll',
  Resting:           'roll',
  Ready:             'ok',
  Delivered:         'muted',
};
export const statusPillKind = (s) => STATUS_PILL[s] || 'muted';

/**
 * Días contra una fecha límite, en texto corto y legible.
 *
 * El backend manda el número ya calculado (days_to_delivery /
 * days_to_drying_start en demand-orders-list): positivo = faltan,
 * 0 = es hoy, negativo = se pasó hace tantos días.
 *
 *   12  → 'faltan 12 d'
 *    1  → 'falta 1 d'
 *    0  → 'es hoy'
 *   -3  → 'vencido 3 d'
 */
export function fmtDaysLeft(days) {
  if (days == null || !Number.isFinite(Number(days))) return '—';
  const n = Math.trunc(Number(days));
  if (n === 0) return 'es hoy';
  if (n > 0) return `${n === 1 ? 'falta' : 'faltan'} ${n} d`;
  return `vencido ${Math.abs(n)} d`;
}

/** Clase de color para el texto de fmtDaysLeft. */
export function daysLeftClass(days) {
  if (days == null || !Number.isFinite(Number(days))) return 'text-ink-300';
  const n = Number(days);
  if (n < 0)  return 'text-crit font-semibold';
  if (n <= 7) return 'text-warn font-semibold';
  if (n <= 14) return 'text-warn';
  return 'text-ink-500';
}

/**
 * Ajuste de kg pendiente de que la finca lo resuelva. Devuelve null si
 * el pedido no tiene solicitud. Ver migración 0050.
 */
export function fmtPendingDelta(deltaKg) {
  if (deltaKg == null) return null;
  const n = Number(deltaKg);
  if (!Number.isFinite(n) || n === 0) return null;
  const sign = n > 0 ? '+' : '−';
  // fmtKg ya trae el sufijo " kg", así que acá formateamos el número solo.
  return `${sign}${NF_KG.format(Math.round(Math.abs(n)))} kg pendiente`;
}

export const URGENCY_LABEL = {
  past:   'Vencido',
  red:    'Crítico',
  yellow: 'Próximo',
  normal: 'OK',
};

/**
 * Tiempo relativo desde un timestamp ISO. "ahora" / "5m" / "2h" / "3d".
 * Para fechas viejas (>7d) cae a MM-DD.
 */
export function relTime(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '—';
  const diffSec = Math.floor((Date.now() - t) / 1000);
  if (diffSec < 0) return 'en breve';
  if (diffSec < 60) return 'ahora';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}d`;
  return new Date(iso).toISOString().slice(5, 10);
}

/**
 * Tiempo relativo a una fecha YYYY-MM-DD (futura o pasada). Devuelve
 * "hoy" / "en 3d" / "hace 5d" / "en 2 sem" / "hace 1 mes".
 */
export function relDate(yyyyMmDd) {
  if (!yyyyMmDd) return '—';
  const today = new Date();
  today.setUTCHours(12, 0, 0, 0);
  const target = new Date(yyyyMmDd + 'T12:00:00Z');
  if (Number.isNaN(target.getTime())) return '—';
  const days = Math.round((target - today) / 86400000);
  if (days === 0)  return 'hoy';
  if (days === 1)  return 'mañana';
  if (days === -1) return 'ayer';
  if (days > 1 && days <= 7)   return `en ${days}d`;
  if (days < -1 && days >= -7) return `hace ${-days}d`;
  if (days > 7 && days <= 60)  return `en ${Math.round(days / 7)} sem`;
  if (days < -7 && days >= -60) return `hace ${Math.round(-days / 7)} sem`;
  if (days > 60)   return `en ${Math.round(days / 30)} mes`;
  if (days < -60)  return `hace ${Math.round(-days / 30)} mes`;
  return '—';
}
