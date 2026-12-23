ALTER TABLE training_sessions ADD COLUMN target_member_category VARCHAR(12)
  CHECK (target_member_category IS NULL OR (session_type = 'TRAINING' AND target_member_category IN ('RESERVE', 'FORMAL')));

DROP INDEX training_sessions_active_identity_unique;
DROP INDEX training_sessions_target_identity_unique;

CREATE UNIQUE INDEX training_sessions_active_identity_unique
  ON training_sessions(semester_id, name, session_date, (COALESCE(target_member_category, '')))
  WHERE status <> 'CANCELLED' AND training_period <> 'SPECIAL' AND target_squadron_id IS NULL;
CREATE UNIQUE INDEX training_sessions_target_identity_unique
  ON training_sessions(semester_id, name, session_date, target_squadron_id, (COALESCE(target_member_category, '')))
  WHERE status <> 'CANCELLED' AND training_period <> 'SPECIAL' AND target_squadron_id IS NOT NULL;
