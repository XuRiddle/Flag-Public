CREATE TABLE IF NOT EXISTS semester_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  user_id UUID NOT NULL REFERENCES users(id),
  member_type VARCHAR(30) NOT NULL CHECK (member_type IN (
    'reserve_first', 'reserve_second', 'formal', 'retained', 'retired'
  )),
  grade_label VARCHAR(30),
  org_unit VARCHAR(80),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (semester_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS semesters_name_unique ON semesters(name);

CREATE INDEX IF NOT EXISTS semester_memberships_user_idx
  ON semester_memberships(user_id, semester_id);

INSERT INTO semester_memberships(
  semester_id, user_id, member_type, grade_label, org_unit, is_active
)
SELECT s.id, u.id, u.member_type, u.grade_label, u.org_unit, u.is_active
FROM semesters s
CROSS JOIN users u
WHERE s.is_active = TRUE
ON CONFLICT (semester_id, user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS asset_return_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES asset_loans(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  damage_note VARCHAR(500),
  returned_by UUID NOT NULL REFERENCES users(id),
  returned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS asset_return_events_loan_idx
  ON asset_return_events(loan_id, returned_at DESC);

-- 保留固定测试账号的快速登录体验；新建和导入的真实账号仍须首次修改密码。
UPDATE users
SET must_change_password = FALSE
WHERE username IN ('member001', 'reserve001', 'leader001', 'admin001')
  AND student_no = username;
