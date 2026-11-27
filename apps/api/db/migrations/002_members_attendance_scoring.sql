ALTER TABLE users ADD COLUMN IF NOT EXISTS student_no VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS joined_on DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS left_on DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_student_no_unique
  ON users(student_no) WHERE student_no IS NOT NULL;

UPDATE users SET student_no = username WHERE student_no IS NULL;
UPDATE users SET joined_on = '2025-09-01' WHERE joined_on IS NULL;

ALTER TABLE score_events ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE score_events ADD COLUMN IF NOT EXISTS reversed_event_id UUID REFERENCES score_events(id);

CREATE TABLE IF NOT EXISTS training_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  name VARCHAR(120) NOT NULL,
  session_type VARCHAR(20) NOT NULL CHECK (session_type IN ('TRAINING', 'TASK')),
  session_date DATE NOT NULL,
  training_period VARCHAR(20) NOT NULL CHECK (training_period IN ('WEEKDAY', 'WEEKEND', 'TASK')),
  scheduled_at TIMESTAMPTZ,
  location VARCHAR(120),
  status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('PLANNED', 'OPEN', 'CLOSED')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (semester_id, name, session_date)
);

CREATE TABLE IF NOT EXISTS attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id),
  status VARCHAR(40) NOT NULL CHECK (status IN (
    'PRESENT', 'LEAVE_APPROVED', 'EXPLAINED_LATE', 'UNEXCUSED_LATE',
    'ABSENT', 'EARLY_LEAVE', 'TASK_LATE', 'TASK_MISSED_DUE_TO_LATE'
  )),
  notes VARCHAR(300),
  score_event_id UUID REFERENCES score_events(id),
  recorded_by UUID NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, user_id)
);

CREATE INDEX IF NOT EXISTS training_sessions_date_idx ON training_sessions(session_date DESC);
CREATE INDEX IF NOT EXISTS attendance_records_user_idx ON attendance_records(user_id, session_id);

INSERT INTO training_sessions(
  semester_id, name, session_type, session_date, training_period,
  scheduled_at, location, status, created_by
)
SELECT s.id, '周三日常训练', 'TRAINING', '2026-08-05', 'WEEKDAY',
       '2026-08-05 18:30:00+08', '校内操场', 'OPEN', u.id
FROM semesters s
CROSS JOIN LATERAL (SELECT id FROM users WHERE username = 'leader001') u
WHERE s.is_active = TRUE
ON CONFLICT DO NOTHING;

INSERT INTO training_sessions(
  semester_id, name, session_type, session_date, training_period,
  scheduled_at, location, status, created_by
)
SELECT s.id, '周日综合训练', 'TRAINING', '2026-08-09', 'WEEKEND',
       '2026-08-09 08:00:00+08', '校内操场', 'PLANNED', u.id
FROM semesters s
CROSS JOIN LATERAL (SELECT id FROM users WHERE username = 'leader001') u
WHERE s.is_active = TRUE
ON CONFLICT DO NOTHING;

