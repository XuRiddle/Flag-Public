-- Split physically verified available stock without changing existing loan IDs.
CREATE TABLE asset_variant_reclassifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_variant_id UUID NOT NULL REFERENCES asset_variants(id),
  target_variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reason VARCHAR(300) NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asset_variant_reclassification_distinct_check CHECK (source_variant_id <> target_variant_id)
);

ALTER TABLE asset_stock_movements
  DROP CONSTRAINT asset_stock_movements_movement_type_check;
ALTER TABLE asset_stock_movements
  ADD CONSTRAINT asset_stock_movements_movement_type_check CHECK (movement_type IN (
    'INITIAL', 'LOAN', 'RETURN_AVAILABLE', 'RETURN_DAMAGED', 'RETURN_LOST',
    'RESTOCK', 'MAINTENANCE_OUT', 'MAINTENANCE_IN',
    'WRITE_OFF_AVAILABLE', 'WRITE_OFF_UNAVAILABLE', 'CONSUME',
    'OTHER_IN', 'OTHER_OUT', 'RECLASSIFY_OUT', 'RECLASSIFY_IN'
  ));
