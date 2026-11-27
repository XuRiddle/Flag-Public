-- Keep the two existing theme identifiers and give old accounts the same light appearance.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS ui_color_mode VARCHAR(10) NOT NULL DEFAULT 'light';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_ui_theme_check;
ALTER TABLE users ADD CONSTRAINT users_ui_theme_check
  CHECK (ui_theme IN ('crimson-documentary', 'dawn-formation', 'minimal'));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_ui_color_mode_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_ui_color_mode_check
      CHECK (ui_color_mode IN ('light', 'dark'));
  END IF;
END
$$;
