-- Keep referenced inventory, loan and audit history when an erroneous catalog entry is removed.
ALTER TABLE asset_categories
  ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE asset_variants
  ADD COLUMN suspended_by_category BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE asset_stock_movements
  DROP CONSTRAINT IF EXISTS asset_stock_movements_movement_type_check;

ALTER TABLE asset_stock_movements
  ADD CONSTRAINT asset_stock_movements_movement_type_check CHECK (movement_type IN (
    'INITIAL', 'LOAN', 'RETURN_AVAILABLE', 'RETURN_DAMAGED', 'RETURN_LOST',
    'RESTOCK', 'MAINTENANCE_OUT', 'MAINTENANCE_IN',
    'WRITE_OFF_AVAILABLE', 'WRITE_OFF_UNAVAILABLE', 'CONSUME',
    'OTHER_IN', 'OTHER_OUT'
  ));
