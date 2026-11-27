ALTER TABLE users
  ADD COLUMN IF NOT EXISTS ui_theme VARCHAR(40) NOT NULL DEFAULT 'crimson-documentary';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'users_ui_theme_check'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_ui_theme_check
      CHECK (ui_theme IN ('crimson-documentary', 'dawn-formation'));
  END IF;
END
$$;
