-- Legacy tasks keep their original audience and scoring. New tasks freeze a roster and rule.
ALTER TABLE training_sessions
  ADD COLUMN task_size VARCHAR(20) CHECK (task_size IN ('LARGE', 'SMALL')),
  ADD COLUMN task_rule_snapshot JSONB,
  ADD COLUMN task_notes VARCHAR(1000) NOT NULL DEFAULT '',
  ADD CONSTRAINT training_sessions_task_scope CHECK (
    (task_size IS NULL AND task_rule_snapshot IS NULL)
    OR (session_type = 'TASK' AND training_period = 'TASK' AND task_size IS NOT NULL
      AND target_squadron_id IS NULL AND target_group_id IS NULL AND scheduled_at IS NOT NULL
      AND task_rule_snapshot IS NOT NULL AND jsonb_typeof(task_rule_snapshot) = 'object')
  );

-- Only a normal attendance record can carry an award; exceptions remain nonpositive.
ALTER TABLE attendance_records DROP CONSTRAINT attendance_records_score_points_check;
ALTER TABLE attendance_records ADD CONSTRAINT attendance_records_score_points_check
  CHECK (score_points <= 0 OR status = 'PRESENT');
