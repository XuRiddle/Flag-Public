CREATE TABLE IF NOT EXISTS asset_variant_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES asset_variants(id) ON DELETE CASCADE,
  content VARCHAR(500) NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asset_variant_note_not_blank CHECK (LENGTH(BTRIM(content)) >= 2)
);

CREATE INDEX IF NOT EXISTS asset_variant_notes_variant_idx
  ON asset_variant_notes(variant_id, created_at DESC);
