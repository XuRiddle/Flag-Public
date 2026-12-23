-- One independently versioned schedule per session kind. New kinds require
-- explicit application support before training_sessions can use them.
ALTER TABLE attendance_automation_settings RENAME TO attendance_automation_rules;
ALTER TABLE attendance_automation_rules
  ADD COLUMN session_type VARCHAR(20) NOT NULL DEFAULT 'TRAINING'
    CHECK (session_type ~ '^[A-Z][A-Z0-9_]*$'),
  DROP COLUMN id;
ALTER TABLE attendance_automation_rules
  ALTER COLUMN session_type DROP DEFAULT,
  ADD PRIMARY KEY (session_type),
  ADD CHECK (close_after_hours::bigint + seal_after_hours <= 2147483647);

INSERT INTO attendance_automation_rules (session_type, close_after_hours, seal_after_hours, revision)
SELECT 'TASK', task_close_after_hours, task_seal_after_hours, task_revision
FROM attendance_automation_rules WHERE session_type = 'TRAINING';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM attendance_automation_rules t, attendance_automation_rules k
    WHERE t.session_type = 'TRAINING' AND k.session_type = 'TASK'
      AND (t.task_close_after_hours, t.task_seal_after_hours, t.task_revision)
        = (k.close_after_hours, k.seal_after_hours, k.revision)
  ) THEN
    RAISE EXCEPTION 'Incomplete attendance setting migration';
  END IF;
END $$;
ALTER TABLE attendance_automation_rules
  DROP COLUMN task_close_after_hours, DROP COLUMN task_seal_after_hours, DROP COLUMN task_revision;

-- Older deployments can still read and update the two original schedules.
-- Do not maintain a second copy of any of the values.
CREATE VIEW attendance_automation_settings AS
SELECT TRUE AS id, t.close_after_hours, t.seal_after_hours, t.revision,
       k.close_after_hours AS task_close_after_hours, k.seal_after_hours AS task_seal_after_hours,
       k.revision AS task_revision
FROM attendance_automation_rules t CROSS JOIN attendance_automation_rules k
WHERE t.session_type = 'TRAINING' AND k.session_type = 'TASK';

CREATE FUNCTION update_legacy_attendance_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Invalid settings key'; END IF;
  IF (OLD.close_after_hours,OLD.seal_after_hours,OLD.revision)
    IS DISTINCT FROM (NEW.close_after_hours,NEW.seal_after_hours,NEW.revision) THEN
    UPDATE attendance_automation_rules
      SET close_after_hours=NEW.close_after_hours, seal_after_hours=NEW.seal_after_hours, revision=NEW.revision
      WHERE session_type='TRAINING' AND revision=OLD.revision;
    IF NOT FOUND THEN RAISE serialization_failure; END IF;
  END IF;
  IF (OLD.task_close_after_hours,OLD.task_seal_after_hours,OLD.task_revision)
    IS DISTINCT FROM (NEW.task_close_after_hours,NEW.task_seal_after_hours,NEW.task_revision) THEN
    UPDATE attendance_automation_rules
      SET close_after_hours=NEW.task_close_after_hours, seal_after_hours=NEW.task_seal_after_hours, revision=NEW.task_revision
      WHERE session_type='TASK' AND revision=OLD.task_revision;
    IF NOT FOUND THEN RAISE serialization_failure; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_automation_settings_compat
  INSTEAD OF UPDATE ON attendance_automation_settings
  FOR EACH ROW EXECUTE FUNCTION update_legacy_attendance_settings();

-- Both kinds now run from the session date. Lifecycle processing pages by UUID.
CREATE INDEX training_sessions_automation_pending_idx ON training_sessions (id)
  WHERE finalized_at IS NULL AND status IN ('PLANNED', 'OPEN', 'CLOSED');
DROP INDEX training_sessions_auto_close_due_idx;
DROP INDEX training_sessions_auto_seal_due_idx;
CREATE INDEX training_sessions_semester_kind_idx ON training_sessions (semester_id, session_type, session_date, scheduled_at);
CREATE INDEX score_events_reversal_idx ON score_events (reversed_event_id) WHERE reversed_event_id IS NOT NULL;
CREATE INDEX score_events_semester_date_idx ON score_events (semester_id, occurred_on DESC, created_at DESC);
CREATE INDEX audit_logs_latest_idx ON audit_logs (created_at DESC, id DESC);
