-- Keep the actual close time separate from updated_at: attendance corrections after
-- closing must not move the seven-day sealing deadline.
ALTER TABLE training_sessions ADD COLUMN closed_at TIMESTAMPTZ;

-- Existing closed sessions have no reliable close timestamp. Give them a full
-- seven-day review window after rollout instead of sealing them immediately.
UPDATE training_sessions SET closed_at = NOW()
WHERE session_type = 'TRAINING' AND status = 'CLOSED' AND finalized_at IS NULL;

CREATE INDEX training_sessions_auto_close_due_idx ON training_sessions(session_date, id)
WHERE session_type = 'TRAINING' AND status IN ('PLANNED', 'OPEN') AND finalized_at IS NULL;

CREATE INDEX training_sessions_auto_seal_due_idx ON training_sessions(closed_at, id)
WHERE session_type = 'TRAINING' AND status = 'CLOSED' AND finalized_at IS NULL;
