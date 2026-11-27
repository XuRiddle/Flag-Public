CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(120) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS semesters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(80) NOT NULL,
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  base_volunteer_hours NUMERIC(6,2) NOT NULL DEFAULT 20,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT semester_dates_valid CHECK (ends_on >= starts_on)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_semester ON semesters (is_active) WHERE is_active;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  display_name VARCHAR(80) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('member', 'leader', 'admin')),
  member_type VARCHAR(30) NOT NULL CHECK (member_type IN ('reserve_first', 'reserve_second', 'formal', 'retained', 'retired')),
  grade_label VARCHAR(30),
  org_unit VARCHAR(80),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS approval_relations (
  member_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  approver_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT approver_not_self CHECK (member_id <> approver_id)
);

CREATE TABLE IF NOT EXISTS policy_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(60) NOT NULL,
  name VARCHAR(120) NOT NULL,
  version VARCHAR(40) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE,
  rules JSONB NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (code, version)
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  approver_id UUID REFERENCES users(id),
  leave_type VARCHAR(20) NOT NULL CHECK (leave_type IN ('PUBLIC', 'PRIVATE', 'SICK', 'PERSONAL')),
  training_date DATE NOT NULL,
  training_period VARCHAR(20) NOT NULL CHECK (training_period IN ('WEEKDAY', 'WEEKEND')),
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  review_note TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, training_date)
);

CREATE TABLE IF NOT EXISTS score_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  source_type VARCHAR(30) NOT NULL,
  source_id UUID,
  event_type VARCHAR(50) NOT NULL,
  points NUMERIC(7,2) NOT NULL,
  description VARCHAR(240) NOT NULL,
  policy_version VARCHAR(40) NOT NULL,
  occurred_on DATE NOT NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS score_events_user_semester_idx ON score_events(user_id, semester_id);

CREATE TABLE IF NOT EXISTS asset_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(80) NOT NULL UNIQUE,
  tracking_mode VARCHAR(30) NOT NULL CHECK (tracking_mode IN ('SIZE_QUANTITY', 'INDIVIDUAL', 'CONSUMABLE')),
  requires_photo BOOLEAN NOT NULL DEFAULT FALSE,
  allow_partial_return BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS asset_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES asset_categories(id),
  label VARCHAR(80) NOT NULL,
  item_code VARCHAR(80),
  total_quantity INTEGER NOT NULL DEFAULT 0 CHECK (total_quantity >= 0),
  available_quantity INTEGER NOT NULL DEFAULT 0 CHECK (available_quantity >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category_id, label),
  CONSTRAINT available_not_over_total CHECK (available_quantity <= total_quantity)
);

CREATE TABLE IF NOT EXISTS asset_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  borrower_id UUID NOT NULL REFERENCES users(id),
  issued_by UUID NOT NULL REFERENCES users(id),
  borrowed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  due_at TIMESTAMPTZ,
  returned_at TIMESTAMPTZ,
  purpose VARCHAR(200) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'BORROWED' CHECK (status IN ('BORROWED', 'PARTIAL', 'RETURNED', 'OVERDUE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS asset_loan_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES asset_loans(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
  damage_note TEXT,
  UNIQUE (loan_id, variant_id),
  CONSTRAINT returned_not_over_borrowed CHECK (returned_quantity <= quantity)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES users(id),
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS leave_requests_user_idx ON leave_requests(user_id, training_date DESC);
CREATE INDEX IF NOT EXISTS leave_requests_approver_idx ON leave_requests(approver_id, status);
CREATE INDEX IF NOT EXISTS asset_loans_borrower_idx ON asset_loans(borrower_id, status);

