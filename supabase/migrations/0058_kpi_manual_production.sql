-- ============================================================
-- Forest Production Bridge — 0058_kpi_manual_production
--
-- La produccion real de un mes, cargada a mano.
--
-- Hace falta porque el sistema no tiene toda la historia: en 2026,
-- Q1 registra 52.335 kg contra 521.818 reales y Q2 le faltan
-- 146.260. Q3 y Q4 cuadran con menos del 1,5% de diferencia — la
-- operacion se empezo a registrar bien a mitad de ano.
--
-- Sin esto, un trimestre que SI cumplio la meta (Q1 hizo el 158%)
-- aparece reprobado por un dato que nunca se cargo.
--
-- Cuando hay cifra manual, MANDA sobre la calculada: es el total
-- del mes, no un complemento. El motivo es obligatorio y el tablero
-- avisa en pantalla cuando un trimestre se apoya en ella — un
-- numero que sustenta desempeno y no viene de los lotes tiene que
-- verse que no viene de los lotes.
--
-- Aditiva e idempotente.
-- ============================================================

ALTER TABLE monthly_kpi_targets
  ADD COLUMN IF NOT EXISTS kg_manual_override numeric(14,2)
    CHECK (kg_manual_override IS NULL OR kg_manual_override >= 0),
  ADD COLUMN IF NOT EXISTS manual_reason text;

COMMENT ON COLUMN monthly_kpi_targets.kg_manual_override IS
  'Produccion REAL del mes en kg de cereza equivalente, cargada a '
  'mano. Cuando existe, reemplaza a la calculada desde los baches: '
  'es el total del mes, no un complemento.';
COMMENT ON COLUMN monthly_kpi_targets.manual_reason IS
  'Por que se cargo a mano. Obligatorio cuando hay override: el '
  'tablero lo muestra para que se sepa de donde sale el numero.';

-- Una cifra manual sin motivo es un numero sin dueno.
ALTER TABLE monthly_kpi_targets
  DROP CONSTRAINT IF EXISTS chk_manual_needs_reason;
ALTER TABLE monthly_kpi_targets
  ADD CONSTRAINT chk_manual_needs_reason CHECK (
    kg_manual_override IS NULL
    OR (manual_reason IS NOT NULL AND length(btrim(manual_reason)) >= 10)
  );
