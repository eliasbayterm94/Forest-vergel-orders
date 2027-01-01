-- ============================================================
-- Forest Production Bridge — 0059_quality_import_staging
--
-- Tabla de paso para cargar el historico de calidad de la hoja
-- SEGUIMIENTO VERGEL: 1.934 lotes con puntaje SCA, humedad de
-- laboratorio y factor de rendimiento, de 2025 y 2026.
--
-- Va a una tabla de PASO, no directo a lot_quality_scores, porque
-- los codigos de bache no casan uno a uno: 989 son limpios
-- (26-246), pero 378 traen sufijo (25-058FA), 161 una letra, 118 un
-- texto (26-048 PATIO) y 217 no tienen forma de bache. Hay que ver
-- cuantos casan ANTES de escribir nada en la tabla real.
--
-- Todo llega como TEXTO: un CSV con errores de formula y celdas en
-- blanco no entra en columnas tipadas, y fallar a mitad de carga
-- deja la mitad de los datos adentro.
--
-- Aditiva e idempotente. Se puede borrar cuando la carga termine.
-- ============================================================

CREATE TABLE IF NOT EXISTS quality_import_staging (
  fila_origen                 text,
  fecha_ingreso_beneficio     text,
  fecha_ingreso_punto_final   text,
  kg_ingreso_punto_final      text,
  sacos                       text,
  variedad                    text,
  proceso                     text,
  bache                       text,
  sp                          text,
  referencia                  text,
  color                       text,
  olor                        text,
  humedad_finca_pct           text,
  gr_muestra                  text,
  muestra_origen              text,
  gr_almendra_trillada        text,
  gr_almendra_sana            text,
  merma_pct                   text,
  factor_rendimiento          text,
  sca_finca                   text,
  defecto_finca               text,
  intensidad_infusion         text,
  catador_finca               text,
  destino                     text,
  lote_destino                text,
  codigo_pp                   text,
  fecha_despacho              text,
  fecha_analisis_laboratorio  text,
  humedad_laboratorio_pct     text,
  estado                      text,
  puntaje_sca                 text,
  defecto                     text,
  catador                     text,
  inv_muestra_laboratorio     text,
  observaciones               text,
  muestra_enviada             text,
  fecha_envio_muestra         text,
  status                      text,
  rotacion_dias               text,
  kg_cereza_equivalente       text,
  revisar                     text
);

COMMENT ON TABLE quality_import_staging IS
  'Tabla de paso para el historico de calidad. Todo texto a proposito: '
  'el CSV trae celdas vacias y errores de formula. Se borra cuando la '
  'carga termine.';

CREATE INDEX IF NOT EXISTS idx_quality_staging_bache
  ON quality_import_staging (bache);
