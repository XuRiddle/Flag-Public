ALTER TABLE team_notifications
  ADD COLUMN scheduled_at TIMESTAMPTZ,
  ADD COLUMN cancelled_at TIMESTAMPTZ,
  ADD CONSTRAINT team_notifications_cancelled_schedule_only
    CHECK (cancelled_at IS NULL OR scheduled_at IS NOT NULL);
