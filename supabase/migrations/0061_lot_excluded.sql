-- ============================================================
-- Forest Production Bridge · 0061
-- Sacar de los cálculos un bache que no es operación real
--
-- Hay registros de prueba en la base (26-9999 y compañía) que
-- ensucian el balance de masas, el costeo y los KPI. No se pueden
-- borrar —tienen referencias— y tampoco se pueden "cancelar": el
-- CHECK de status solo admite InFermentation, Drying, Resting,
-- Ready y Delivered.
--
-- De hecho SEIS consultas filtraban por status <> 'Cancelled', un
-- estado que ningún bache puede tener. Parecía un guardia y no
-- hacía nada.
--
-- Esto agrega la forma de excluirlo de verdad, sin borrar: el
-- registro sigue ahí, con su motivo y su fecha, y deja de sumar.
--
-- Aditiva e idempotente.
-- ============================================================

ALTER TABLE production_lots
  ADD COLUMN IF NOT EXISTS excluded_at     timestamptz,
  ADD COLUMN IF NOT EXISTS excluded_reason text,
  ADD COLUMN IF NOT EXISTS excluded_by     text;

-- Excluir sin decir por qué deja a quien lo lea después sin forma de
-- saber si fue una prueba, un error o algo que se debería revisar.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'production_lots'::regclass
      AND conname = 'chk_lot_excluded_reason'
  ) THEN
    ALTER TABLE production_lots
      ADD CONSTRAINT chk_lot_excluded_reason
      CHECK (excluded_at IS NULL OR char_length(coalesce(excluded_reason, '')) >= 10);
  END IF;
END $$;

-- Los cálculos preguntan por excluded_at IS NULL, que es casi todo:
-- el índice parcial los deja baratos.
CREATE INDEX IF NOT EXISTS idx_production_lots_excluded
  ON production_lots(excluded_at) WHERE excluded_at IS NOT NULL;

COMMENT ON COLUMN production_lots.excluded_at IS
  'No es operación real (registro de prueba, duplicado, error de carga). '
  'Sale de balance, costeo, inventario y KPI. No se borra: queda con su motivo.';
