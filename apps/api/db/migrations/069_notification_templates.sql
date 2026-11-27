ALTER TABLE team_notifications
  ADD COLUMN session_reminder_key VARCHAR(64)
  CHECK (session_reminder_key IS NULL OR (source_type IS NOT DISTINCT FROM 'SESSION' AND session_reminder_key ~ '^[a-f0-9]{64}$'));

CREATE TABLE notification_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL CHECK (length(btrim(name)) > 0),
  title VARCHAR(120) NOT NULL DEFAULT '',
  body VARCHAR(4000) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name),
  CHECK (length(btrim(title)) > 0 OR length(btrim(body)) > 0)
);
