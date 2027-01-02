-- ============================================================
-- Forest Production Bridge · 0060
-- Conteo físico de bodega
--
-- Un conteo es un DOCUMENTO con estados, no una columna de ajuste.
-- Quien cuenta no decide: finca captura, admin revisa diferencia por
-- diferencia y aprueba el global.
--
-- Aprobar NO borra la diferencia. El ajuste corrige el dato de hoy;
-- el conteo guarda para siempre qué decía el sistema, qué se contó y
-- quién aprobó. Si el ajuste hiciera desaparecer el faltante, el
-- control no serviría para nada — y ese control es justamente el
-- motivo de esta tabla.
--
-- Idempotente y aditiva.
-- ============================================================

CREATE TABLE IF NOT EXISTS inventory_counts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Por ahora solo bodega (pergamino seco, por bache). El patio se
  -- cuenta por pool y en cereza: otra unidad, otro conteo.
  scope         text NOT NULL DEFAULT 'warehouse'
                CHECK (scope IN ('warehouse')),
  count_date    date NOT NULL,
  status        text NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'closed', 'approved')),

  opened_by     text,
  opened_at     timestamptz NOT NULL DEFAULT now(),
  closed_by     text,
  closed_at     timestamptz,
  approved_by   text,
  approved_at   timestamptz,
  notes         text,

  CONSTRAINT chk_count_closed_shape
    CHECK (status = 'open' OR closed_at IS NOT NULL),
  CONSTRAINT chk_count_approved_shape
    CHECK (status <> 'approved' OR approved_at IS NOT NULL)
);

-- Dos conteos abiertos sobre la misma bodega son dos verdades: quien
-- pesa no sabría en cuál escribir, y las diferencias saldrían mal en
-- los dos.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_counts_one_open
  ON inventory_counts(scope) WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_inventory_counts_date
  ON inventory_counts(count_date DESC);


CREATE TABLE IF NOT EXISTS inventory_count_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id           uuid NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  production_lot_id  uuid NOT NULL REFERENCES production_lots(id),

  -- Lo pesado. NULL = todavía no se contó, que NO es cero: un bache
  -- sin pesar no es un bache vacío.
  kg_counted         numeric(14,2) CHECK (kg_counted IS NULL OR kg_counted >= 0),
  counted_by         text,
  counted_at         timestamptz,

  -- Lo que el sistema decía, CONGELADO AL CERRAR y no al contar: si
  -- alguien pesa el lunes y el conteo cierra el miércoles, y el
  -- martes salió un despacho, comparar contra la cifra de hoy
  -- inventa un faltante que no existe.
  kg_system          numeric(14,2),
  -- El bache se movió mientras el conteo estaba abierto. Esa
  -- diferencia tiene explicación y no es pérdida.
  moved_during_count boolean NOT NULL DEFAULT false,

  -- La decisión es de admin, y solo sobre un conteo cerrado.
  decision           text CHECK (decision IN ('adjust', 'keep', 'recount')),
  decision_reason    text,
  decided_by         text,
  decided_at         timestamptz,
  adjusted_at        timestamptz,

  -- Ajustar el inventario sin decir por qué deja a quien lo lea
  -- después sin forma de entenderlo.
  CONSTRAINT chk_count_line_adjust_reason
    CHECK (decision <> 'adjust' OR char_length(coalesce(decision_reason, '')) >= 10),

  CONSTRAINT uq_count_line_lot UNIQUE (count_id, production_lot_id)
);

CREATE INDEX IF NOT EXISTS idx_count_lines_count
  ON inventory_count_lines(count_id);
CREATE INDEX IF NOT EXISTS idx_count_lines_lot
  ON inventory_count_lines(production_lot_id);

COMMENT ON TABLE inventory_counts IS
  'Conteo físico de bodega. Finca captura, admin revisa y aprueba. '
  'Aprobar aplica solo los ajustes marcados; la diferencia queda registrada.';
COMMENT ON COLUMN inventory_count_lines.kg_system IS
  'Congelado al CERRAR el conteo, no al contar: lo que se movió '
  'durante el conteo no es un faltante.';
COMMENT ON COLUMN inventory_count_lines.kg_counted IS
  'NULL = sin contar, que no es cero.';
