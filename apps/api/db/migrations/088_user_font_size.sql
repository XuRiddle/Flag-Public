ALTER TABLE users
  ADD COLUMN ui_font_size VARCHAR(10) NOT NULL DEFAULT 'default'
  CONSTRAINT users_ui_font_size_check
  CHECK (ui_font_size IN ('small', 'smaller', 'default', 'larger', 'large'));
