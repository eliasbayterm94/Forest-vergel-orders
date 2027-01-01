-- ============================================================
-- Forest Production Bridge — 0057_kpi_targets_and_quality
--
-- Los KPI de planta: metas por mes y puntaje de calidad por lote.
--
-- Mide, no paga. El calculo del bono en plata vive fuera de este
-- sistema a proposito.
--
-- Aditiva e idempotente.
-- ============================================================

-- ─── Metas por mes ───────────────────────────────────────────
-- El trimestre se arma sumando sus tres meses (produccion). La
-- rotacion NO se promedia entre meses: se mide sobre los lotes
-- cerrados en el trimestre, porque un mes con 3 lotes no puede
-- pesar igual que uno con 80.
CREATE TABLE IF NOT EXISTS monthly_kpi_targets (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year                    integer NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month                   integer NOT NULL CHECK (month BETWEEN 1 AND 12),

  -- Meta de produccion, en KG DE CEREZA EQUIVALENTE: lo que entra
  -- despulpado cuenta x2 y lo que entra seco x5. Sin eso, un bache
  -- que entra seco aportaria sus kg tal cual y uno en cereza cinco
  -- veces mas por el mismo cafe.
  kg_cherry_equivalent    numeric(14,2) CHECK (kg_cherry_equivalent IS NULL
                                                OR kg_cherry_equivalent >= 0),
  -- Meta de rotacion en dias: del dia que entra a planta al dia que
  -- se despacha.
  rotation_days           numeric(6,2)  CHECK (rotation_days IS NULL
                                                OR rotation_days > 0),

  notes                   text,
  created_by              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              text,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_kpi_targets_year_month
  ON monthly_kpi_targets (year, month);

COMMENT ON TABLE monthly_kpi_targets IS
  'Metas mensuales de planta. El trimestre suma sus tres meses para '
  'produccion; la rotacion se mide sobre los lotes del trimestre, no '
  'promediando meses.';
COMMENT ON COLUMN monthly_kpi_targets.kg_cherry_equivalent IS
  'Meta en kg de CEREZA EQUIVALENTE: despulpado x2, seco x5.';


-- ─── Puntaje de calidad ──────────────────────────────────────
-- Finca y Forest cargan cada uno el suyo. El que cuenta para el KPI
-- es el de Forest; el de finca se guarda igual porque la DIFERENCIA
-- entre los dos dice si los paneles estan calibrados, y eso hoy no
-- se puede ver.
CREATE TABLE IF NOT EXISTS lot_quality_scores (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  production_lot_id  uuid NOT NULL REFERENCES production_lots(id) ON DELETE CASCADE,
  -- NULL = el bache entero. Con valor = ese parcial, que puede catar
  -- distinto del resto del bache.
  lot_partial_id     uuid REFERENCES lot_partials(id) ON DELETE CASCADE,

  source             text NOT NULL CHECK (source IN ('finca', 'forest')),
  score              numeric(5,2) NOT NULL CHECK (score >= 0 AND score <= 100),
  cupped_on          date NOT NULL DEFAULT CURRENT_DATE,

  notes              text,
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Un puntaje por origen y por unidad catada. Dos indices porque en
-- Postgres NULL no es igual a NULL: sin el segundo, el mismo bache
-- podria recibir varios puntajes de Forest "del bache entero".
CREATE UNIQUE INDEX IF NOT EXISTS uq_lot_quality_scores_partial
  ON lot_quality_scores (production_lot_id, lot_partial_id, source)
  WHERE lot_partial_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_lot_quality_scores_whole
  ON lot_quality_scores (production_lot_id, source)
  WHERE lot_partial_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_lot_quality_scores_lot
  ON lot_quality_scores (production_lot_id);

COMMENT ON TABLE lot_quality_scores IS
  'Puntaje SCA por bache o parcial. Finca y Forest cargan cada uno el '
  'suyo; el de Forest es el que cuenta para el KPI.';
