-- Additive notification/outbox tables; existing business records remain authoritative.
CREATE TABLE team_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  sender_id UUID NOT NULL REFERENCES users(id),
  request_id UUID NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  title VARCHAR(120) NOT NULL,
  body VARCHAR(4000) NOT NULL,
  urgent BOOLEAN NOT NULL DEFAULT FALSE,
  due_at TIMESTAMPTZ,
  source_type VARCHAR(30) CHECK (source_type IN ('LEAVE','UNIFORM_REQUEST','RETURN_REQUEST','LOAN')),
  source_id UUID,
  email_requested BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(sender_id, request_id),
  CHECK ((source_type IS NULL) = (source_id IS NULL))
);
CREATE INDEX team_notifications_source_idx ON team_notifications(source_type,source_id,created_at DESC);
CREATE INDEX team_notifications_sender_idx ON team_notifications(sender_id,created_at DESC);

CREATE TABLE team_notification_recipients (
  notification_id UUID NOT NULL REFERENCES team_notifications(id),
  user_id UUID NOT NULL REFERENCES users(id),
  acknowledged_at TIMESTAMPTZ,
  email_address VARCHAR(120),
  email_status VARCHAR(20) NOT NULL CHECK (email_status IN
    ('NOT_REQUESTED','QUEUED','SENDING','SUBMITTED','FAILED','UNKNOWN','SKIPPED')),
  email_reason VARCHAR(40),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  PRIMARY KEY(notification_id,user_id)
);
CREATE INDEX team_notification_recipients_user_idx ON team_notification_recipients(user_id,notification_id);
CREATE INDEX team_notification_queue_idx ON team_notification_recipients(next_attempt_at)
  WHERE email_status='QUEUED';

CREATE TABLE notification_email_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID NOT NULL,
  user_id UUID NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  outcome VARCHAR(20) NOT NULL DEFAULT 'SENDING'
    CHECK (outcome IN ('SENDING','SUBMITTED','FAILED','UNKNOWN')),
  reason VARCHAR(40),
  FOREIGN KEY(notification_id,user_id) REFERENCES team_notification_recipients(notification_id,user_id)
);
CREATE INDEX notification_email_attempts_started_idx ON notification_email_attempts(started_at DESC);
