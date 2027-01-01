-- ============================================================
-- Forest Production Bridge — 0055_lot_warehouse_location
--
-- Donde esta FISICAMENTE un bache terminado.
--
-- Hasta hoy el sistema no lo guardaba: marcaba "Listo" y no sabia
-- si el cafe habia llegado a bodega. En el cierre de 2026 eso
-- produjo el 99% de la diferencia contra el conteo fisico — dos
-- baches de 4.647 kg que el sistema daba por entrados y que
-- todavia se estaban secando.
--
-- Al pasar a Listo el bache queda en 'Punto Final', que es lo
-- normal. Si esta en otra parte se corrige a mano.
--
-- Aditiva e idempotente.
-- ============================================================

ALTER TABLE production_lots
  ADD COLUMN IF NOT EXISTS warehouse_location text;

COMMENT ON COLUMN production_lots.warehouse_location IS
  'Donde esta fisicamente el bache terminado. Se pone en "Punto Final" '
  'al pasar a Listo y se corrige a mano si el cafe esta en otra parte. '
  'NULL = no se sabe (baches anteriores a esta migracion).';

-- Los que YA estan en bodega con saldo arrancan en Punto Final: es
-- donde de verdad estan, y dejarlos en NULL obligaria a ubicarlos
-- uno por uno para estrenar el dato.
UPDATE production_lots
SET warehouse_location = 'Punto Final'
WHERE warehouse_location IS NULL
  AND status = 'Ready'
  AND COALESCE(lot_kind, 'main') = 'main';

-- Para filtrar por ubicacion sin recorrer la tabla entera.
CREATE INDEX IF NOT EXISTS idx_production_lots_warehouse_location
  ON production_lots (warehouse_location)
  WHERE warehouse_location IS NOT NULL;
