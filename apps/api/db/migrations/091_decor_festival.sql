ALTER TABLE christmas_decor_settings
  ADD COLUMN festival TEXT NOT NULL DEFAULT 'christmas'
  CHECK (festival IN ('christmas', 'spring-festival'));
