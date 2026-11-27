ALTER TABLE semesters
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS review_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_started_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_by UUID REFERENCES users(id);

UPDATE semesters
SET status = CASE WHEN is_active THEN 'ACTIVE' ELSE 'DRAFT' END
WHERE status = 'DRAFT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'semester_status_valid'
  ) THEN
    ALTER TABLE semesters
      ADD CONSTRAINT semester_status_valid
      CHECK (status IN ('DRAFT', 'ACTIVE', 'REVIEW', 'CLOSED'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS semester_final_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id),
  username VARCHAR(50) NOT NULL,
  display_name VARCHAR(80) NOT NULL,
  student_no VARCHAR(40),
  role VARCHAR(20) NOT NULL,
  member_type VARCHAR(30) NOT NULL,
  grade_label VARCHAR(30),
  org_unit VARCHAR(80),
  phone VARCHAR(30),
  email VARCHAR(120),
  joined_on DATE,
  left_on DATE,
  is_active BOOLEAN NOT NULL,
  approver_name VARCHAR(80),
  base_score NUMERIC(7,2) NOT NULL,
  addition NUMERIC(7,2) NOT NULL,
  deduction NUMERIC(7,2) NOT NULL,
  final_score NUMERIC(7,2) NOT NULL,
  coefficient NUMERIC(5,2) NOT NULL,
  base_hours NUMERIC(6,2) NOT NULL,
  volunteer_hours NUMERIC(6,2) NOT NULL,
  policy_version VARCHAR(40) NOT NULL,
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (semester_id, user_id)
);

CREATE INDEX IF NOT EXISTS semester_final_results_semester_idx
  ON semester_final_results(semester_id, username);
