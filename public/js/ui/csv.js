// Descargar una tabla como CSV.
//
// Vive aparte porque lo usan los reportes y el inventario valorizado.
// El escape importa: un nombre de variedad con coma, o una nota con
// salto de línea, parten la fila y corren todas las columnas de ahí en
// adelante sin que nada falle.

import { toast } from './toast.js';

/** Escapa un valor para CSV. Comillas, comas, saltos y punto y coma. */
export function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[",\n;]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** Arma el texto CSV, sin descargarlo. Separado para poder probarlo. */
export function csvText(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) lines.push(r.map(csvEscape).join(','));
  return lines.join('\n');
}

/** Arma el CSV y dispara la descarga. */
export function downloadCsv(headers, rows, basename) {
  try {
    // El BOM hace que Excel abra los acentos bien; sin él, "Café" sale
    // como "CafÃ©" y el archivo se ve roto aunque esté correcto.
    const blob = new Blob(['\ufeff' + csvText(headers, rows)],
      { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `${basename}-${ts}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  } catch (e) {
    toast('No se pudo exportar el CSV: ' + e.message, 'error');
    return false;
  }
}
