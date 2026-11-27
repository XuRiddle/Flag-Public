-- Keep historical category and variant IDs while adding structured clothing fits.
ALTER TABLE asset_categories
  ADD COLUMN fit_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN archived_at TIMESTAMPTZ;

ALTER TABLE asset_category_proposals
  ADD COLUMN fit_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN overview_group VARCHAR(80);

UPDATE asset_categories SET allow_partial_return = FALSE WHERE tracking_mode = 'CONSUMABLE';
UPDATE asset_category_proposals SET allow_partial_return = FALSE WHERE tracking_mode = 'CONSUMABLE';
ALTER TABLE asset_categories
  ADD CONSTRAINT asset_categories_consumable_return_check
  CHECK (tracking_mode <> 'CONSUMABLE' OR allow_partial_return = FALSE);
ALTER TABLE asset_category_proposals
  ADD CONSTRAINT asset_category_proposals_consumable_return_check
  CHECK (tracking_mode <> 'CONSUMABLE' OR allow_partial_return = FALSE);

ALTER TABLE asset_variants
  ADD COLUMN fit VARCHAR(20) NOT NULL DEFAULT 'UNSPECIFIED'
    CHECK (fit IN ('UNSPECIFIED', 'MEN', 'WOMEN', 'UNISEX'));

-- Legacy numbered rows retain their former quantity semantics. Newly created
-- serialized rows represent one physical unit and require a unique item code.
ALTER TABLE asset_variants ADD COLUMN serialized BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX asset_variants_serialized_code_key
  ON asset_variants(category_id, item_code) WHERE serialized = TRUE;

-- Existing sizes stay unclassified until a physical inventory confirms their fit.
UPDATE asset_categories SET fit_enabled = TRUE WHERE name = '礼服外套';
UPDATE asset_categories
SET overview_group = '礼服', overview_order = 20
WHERE name = '礼服帽子' AND overview_group IS NULL;

ALTER TABLE asset_variants DROP CONSTRAINT asset_variants_category_id_label_key;
ALTER TABLE asset_variants
  ADD CONSTRAINT asset_variants_category_fit_label_key UNIQUE (category_id, fit, label);

-- A deleted catalog entry remains immutable history; a new entry may reuse its name.
ALTER TABLE asset_categories DROP CONSTRAINT asset_categories_name_key;
CREATE UNIQUE INDEX asset_categories_active_name_key
  ON asset_categories(name) WHERE is_active = TRUE;
