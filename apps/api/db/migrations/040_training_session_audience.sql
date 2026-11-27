ALTER TABLE training_sessions
  ADD COLUMN target_squadron_id UUID REFERENCES squadrons(id);

ALTER TABLE training_sessions
  ADD CONSTRAINT training_sessions_target_training_only
  CHECK (target_squadron_id IS NULL OR session_type = 'TRAINING');

DROP INDEX training_sessions_active_identity_unique;
CREATE UNIQUE INDEX training_sessions_active_identity_unique
  ON training_sessions(semester_id, name, session_date)
  WHERE status <> 'CANCELLED' AND training_period <> 'SPECIAL' AND target_squadron_id IS NULL;
CREATE UNIQUE INDEX training_sessions_target_identity_unique
  ON training_sessions(semester_id, name, session_date, target_squadron_id)
  WHERE status <> 'CANCELLED' AND training_period <> 'SPECIAL' AND target_squadron_id IS NOT NULL;

CREATE INDEX training_sessions_target_squadron_idx
  ON training_sessions(target_squadron_id, session_date)
  WHERE target_squadron_id IS NOT NULL;
