-- Existing sessions keep their unknown end time; do not invent historical durations.
ALTER TABLE training_sessions ADD COLUMN ends_at TIMESTAMPTZ;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_time_range_check
  CHECK (ends_at IS NULL OR (scheduled_at IS NOT NULL AND ends_at > scheduled_at
    AND (scheduled_at AT TIME ZONE 'Asia/Shanghai')::date = session_date
    AND (ends_at AT TIME ZONE 'Asia/Shanghai')::date = session_date));
