ALTER TABLE christmas_decor_settings
  ADD COLUMN snowmen_enabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE christmas_decor_settings
SET snowmen_enabled = TRUE, revision = revision + 1
WHERE header_enabled OR footer_enabled OR overlay_enabled;
