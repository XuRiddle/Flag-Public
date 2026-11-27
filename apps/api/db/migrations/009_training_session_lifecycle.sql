ALTER TABLE training_sessions
  DROP CONSTRAINT IF EXISTS training_sessions_status_check;

ALTER TABLE training_sessions
  ADD CONSTRAINT training_sessions_status_check
  CHECK (status IN ('PLANNED', 'OPEN', 'CLOSED', 'CANCELLED'));

ALTER TABLE training_sessions
  ADD COLUMN IF NOT EXISTS cancellation_reason VARCHAR(300),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id);

-- 取消记录继续保留，但允许在同一天重新建立更正后的同名场次。
ALTER TABLE training_sessions
  DROP CONSTRAINT IF EXISTS training_sessions_semester_id_name_session_date_key;

CREATE UNIQUE INDEX IF NOT EXISTS training_sessions_active_identity_unique
  ON training_sessions(semester_id, name, session_date)
  WHERE status <> 'CANCELLED';
