ALTER TABLE asset_variants
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE asset_return_events
  ADD COLUMN IF NOT EXISTS disposition VARCHAR(30) NOT NULL DEFAULT 'AVAILABLE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'asset_return_disposition_valid'
  ) THEN
    ALTER TABLE asset_return_events
      ADD CONSTRAINT asset_return_disposition_valid
      CHECK (disposition IN ('AVAILABLE', 'DAMAGED', 'LOST'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS asset_stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  movement_type VARCHAR(40) NOT NULL CHECK (movement_type IN (
    'INITIAL', 'LOAN', 'RETURN_AVAILABLE', 'RETURN_DAMAGED', 'RETURN_LOST',
    'RESTOCK', 'MAINTENANCE_OUT', 'MAINTENANCE_IN',
    'WRITE_OFF_AVAILABLE', 'WRITE_OFF_UNAVAILABLE'
  )),
  total_delta INTEGER NOT NULL DEFAULT 0,
  available_delta INTEGER NOT NULL DEFAULT 0,
  reason VARCHAR(500) NOT NULL,
  source_type VARCHAR(40),
  source_id UUID,
  operator_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS asset_stock_movements_variant_idx
  ON asset_stock_movements(variant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS asset_stock_movements_created_idx
  ON asset_stock_movements(created_at DESC);

-- 以升级时的账面库存建立流水起点，不反推旧版本中的历史借还。
INSERT INTO asset_stock_movements(
  variant_id, movement_type, total_delta, available_delta, reason, source_type
)
SELECT v.id, 'INITIAL', v.total_quantity, v.available_quantity,
       '系统升级时的库存基线', 'migration'
FROM asset_variants v
WHERE NOT EXISTS (
  SELECT 1 FROM asset_stock_movements m WHERE m.variant_id = v.id
);
