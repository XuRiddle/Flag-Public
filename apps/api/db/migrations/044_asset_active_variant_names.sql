-- Archived specifications stay in history but do not reserve a live catalog name.
ALTER TABLE asset_variants DROP CONSTRAINT asset_variants_category_fit_label_key;
CREATE UNIQUE INDEX asset_variants_active_category_fit_label_key
  ON asset_variants(category_id, fit, label) WHERE is_active = TRUE;
