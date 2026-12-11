ALTER TABLE users DROP CONSTRAINT IF EXISTS users_ui_color_mode_check;
ALTER TABLE users ADD CONSTRAINT users_ui_color_mode_check
  CHECK (ui_color_mode IN ('light', 'dark', 'auto', 'system'));
