-- 申请与正式账号分离：只有审核通过的申请才会写入 users。
CREATE TABLE registration_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO registration_settings(id) VALUES (TRUE);

CREATE TABLE registration_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_no VARCHAR(30) NOT NULL UNIQUE CHECK (student_no ~ '^[0-9]{6,30}$'),
  password_hash VARCHAR(100),
  display_name VARCHAR(80) NOT NULL,
  semester_id UUID NOT NULL REFERENCES semesters(id),
  member_type VARCHAR(30) NOT NULL CHECK (member_type IN ('reserve_first', 'reserve_second', 'formal', 'retained')),
  duty_group VARCHAR(20) CHECK (duty_group IN ('TRAINING', 'LOGISTICS', 'PUBLICITY')),
  grade_label VARCHAR(30),
  position_codes VARCHAR(40)[] NOT NULL DEFAULT '{}',
  organization_note VARCHAR(200),
  notes VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  review_note VARCHAR(500),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  approved_user_id UUID UNIQUE REFERENCES users(id),
  approved_profile JSONB,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  last_failed_login_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (position_codes <@ ARRAY['SABER_BEARER', 'LOGISTICS_LEAD', 'CAPTAIN', 'COACH', 'SQUAD_CAPTAIN']::VARCHAR[]),
  CHECK ((status = 'APPROVED' AND approved_user_id IS NOT NULL AND password_hash IS NULL)
    OR (status <> 'APPROVED' AND approved_user_id IS NULL AND password_hash IS NOT NULL))
);
CREATE INDEX registration_applications_status_idx ON registration_applications(status, updated_at DESC);

-- 数据库中的限流计数在进程重启和多进程之间保持一致；不存原始 IP。
CREATE TABLE registration_rate_limits (
  key_hash VARCHAR(64) PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX registration_rate_limits_window_idx ON registration_rate_limits(window_started_at);
