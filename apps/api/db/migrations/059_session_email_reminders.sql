-- Extend the existing outbox source types without changing stored notifications.
ALTER TABLE team_notifications DROP CONSTRAINT team_notifications_source_type_check;
ALTER TABLE team_notifications ADD CONSTRAINT team_notifications_source_type_check
  CHECK (source_type IN ('LEAVE','UNIFORM_REQUEST','RETURN_REQUEST','LOAN','SESSION'));
