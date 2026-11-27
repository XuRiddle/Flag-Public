ALTER TABLE approval_relations
  ADD COLUMN IF NOT EXISTS semester_id UUID REFERENCES semesters(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE approval_relations ar
SET semester_id = s.id
FROM semesters s
WHERE s.is_active = TRUE AND ar.semester_id IS NULL;

ALTER TABLE approval_relations DROP CONSTRAINT IF EXISTS approval_relations_pkey;

INSERT INTO approval_relations(semester_id, member_id, approver_id, created_at, updated_at)
SELECT s.id, ar.member_id, ar.approver_id, ar.created_at, ar.updated_at
FROM approval_relations ar
CROSS JOIN semesters s
WHERE ar.semester_id = (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1)
  AND s.id <> ar.semester_id
  AND EXISTS (
    SELECT 1 FROM semester_memberships sm
    WHERE sm.semester_id = s.id AND sm.user_id = ar.member_id
  )
ON CONFLICT DO NOTHING;

ALTER TABLE approval_relations ALTER COLUMN semester_id SET NOT NULL;
ALTER TABLE approval_relations
  ADD CONSTRAINT approval_relations_pkey PRIMARY KEY (semester_id, member_id);

CREATE INDEX IF NOT EXISTS approval_relations_approver_idx
  ON approval_relations(semester_id, approver_id);
