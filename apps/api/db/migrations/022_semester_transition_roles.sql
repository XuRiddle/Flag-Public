-- 第10步：按学期保存账号级角色，支持先编排换届、启用新学期时再统一切换权限。
ALTER TABLE semester_memberships
  ADD COLUMN IF NOT EXISTS account_role VARCHAR(20);

UPDATE semester_memberships sm
SET account_role = u.role
FROM users u
WHERE u.id = sm.user_id AND sm.account_role IS NULL;

ALTER TABLE semester_memberships
  DROP CONSTRAINT IF EXISTS semester_memberships_account_role_check;

ALTER TABLE semester_memberships
  ADD CONSTRAINT semester_memberships_account_role_check
  CHECK (account_role IS NULL OR account_role IN ('member', 'leader', 'admin'));

CREATE INDEX IF NOT EXISTS semester_memberships_transition_idx
  ON semester_memberships(semester_id, is_active, member_type, account_role);
