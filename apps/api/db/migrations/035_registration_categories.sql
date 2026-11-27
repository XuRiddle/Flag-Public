-- Preserve the existing registration switch and allow all categories on upgrade.
ALTER TABLE registration_settings
  ADD COLUMN allowed_categories TEXT[] NOT NULL DEFAULT ARRAY['PRESIDIUM', 'FORMAL', 'RESERVE']::TEXT[],
  ADD CONSTRAINT registration_settings_categories_check CHECK (
    allowed_categories <@ ARRAY['PRESIDIUM', 'FORMAL', 'RESERVE']::TEXT[]
    AND array_position(allowed_categories, NULL) IS NULL
    AND cardinality(allowed_categories) <= 3
  );
