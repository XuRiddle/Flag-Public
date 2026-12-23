-- A published attendance decision survives changes to the scoring policy.
-- Retain only the sick/other distinction needed for scoring after leave history cleanup.
CREATE TABLE attendance_leave_basis (
  attendance_id UUID PRIMARY KEY REFERENCES attendance_records(id) ON DELETE CASCADE,
  sick BOOLEAN NOT NULL
);

CREATE TABLE scoring_revaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  policy_version VARCHAR(40) NOT NULL UNIQUE REFERENCES semester_scoring_policies(version),
  actor_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  changes JSONB NOT NULL CHECK (jsonb_typeof(changes)='array')
);

-- The initial settlement remains in semester_final_results. Each subsequent
-- edition stores totals and adjustments against that original, never a delta chain.
CREATE TABLE semester_result_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  edition INTEGER NOT NULL CHECK (edition > 0),
  source_semester_id UUID NOT NULL REFERENCES semesters(id),
  policy_version VARCHAR(40) NOT NULL,
  policy_snapshot JSONB NOT NULL,
  results JSONB NOT NULL CHECK (jsonb_typeof(results)='object'),
  adjustments JSONB NOT NULL CHECK (jsonb_typeof(adjustments)='array'),
  changed_members INTEGER NOT NULL,
  changed_records INTEGER NOT NULL,
  skipped_records INTEGER NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (semester_id,edition)
);
