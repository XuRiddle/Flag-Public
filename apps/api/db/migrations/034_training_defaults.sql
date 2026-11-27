-- Preserve historical types and points; new sessions and leave requests can carry a frozen leave rule.
ALTER TABLE training_sessions DROP CONSTRAINT training_sessions_training_period_check;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_training_period_check
  CHECK (training_period IN ('WEEKDAY', 'WEEKEND', 'SPECIAL', 'TASK'));
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_training_period_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_training_period_check
  CHECK (training_period IN ('WEEKDAY', 'WEEKEND', 'SPECIAL'));
ALTER TABLE training_sessions ADD COLUMN leave_rule_snapshot JSONB;
ALTER TABLE leave_requests ADD COLUMN leave_rule_snapshot JSONB;
ALTER TABLE leave_requests ADD COLUMN training_session_id UUID REFERENCES training_sessions(id);
CREATE INDEX leave_requests_training_session_idx ON leave_requests(training_session_id);
