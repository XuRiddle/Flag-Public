-- 职位化测试身份、旧审批负责人收口、物资待办历史和高职务本人出库能力。

-- “审批负责人”不再是可分配的权限类别。保留 leader 枚举仅用于读取旧快照，
-- 当前账号统一降为普通账号，再由当学期组别、分队和职务动态取得能力。
DELETE FROM role_capabilities WHERE role = 'leader';

UPDATE users
SET role = 'member', updated_at = NOW()
WHERE role = 'leader';

UPDATE semester_memberships
SET account_role = 'member', updated_at = NOW()
WHERE account_role = 'leader';

INSERT INTO capability_catalog(code, name, description) VALUES
  ('asset.uniform.self_dispatch', '本人礼服审批出库', '允许刀手、后勤组组长、大队长和教练员仅对本人的礼服申请审批并出库')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description;

INSERT INTO role_capabilities(role, capability_code)
VALUES ('admin', 'asset.uniform.self_dispatch')
ON CONFLICT DO NOTHING;

-- 处理后的备注继续作为历史显示；删除采用软删除，审计和原文仍可追溯。
ALTER TABLE asset_variant_notes
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'OPEN';

ALTER TABLE asset_variant_notes
  DROP CONSTRAINT IF EXISTS asset_variant_notes_status_check;

ALTER TABLE asset_variant_notes
  ADD CONSTRAINT asset_variant_notes_status_check
  CHECK (status IN ('OPEN', 'RESOLVED', 'DELETED'));

ALTER TABLE asset_variant_notes
  ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS asset_variant_notes_open_idx
  ON asset_variant_notes(variant_id, created_at DESC)
  WHERE status = 'OPEN';

-- 兼容已经投入使用的开发数据库：沿用原记录主键，只调整四个旧测试身份。
UPDATE users
SET username = 'captain001', display_name = '分队长001', role = 'member',
    member_type = 'formal', grade_label = '大二', org_unit = '训练组',
    student_no = 'captain001', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'member001'
  AND NOT EXISTS (SELECT 1 FROM users WHERE username = 'captain001');

UPDATE users
SET display_name = '分队长001', role = 'member', member_type = 'formal',
    org_unit = '训练组', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'captain001';

UPDATE users
SET display_name = '预备役队员001', role = 'member', member_type = 'reserve_first',
    org_unit = '预备役', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'reserve001';

UPDATE users
SET username = 'saber001', display_name = '刀手001', role = 'member',
    member_type = 'formal', grade_label = '大二', org_unit = '训练组',
    student_no = 'saber001', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'leader001'
  AND NOT EXISTS (SELECT 1 FROM users WHERE username = 'saber001');

UPDATE users
SET display_name = '刀手001', role = 'member', member_type = 'formal',
    org_unit = '训练组', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'saber001';

UPDATE users
SET username = 'command001', display_name = '主席团001', role = 'admin',
    member_type = 'retained', grade_label = '大三', org_unit = '主席团',
    student_no = 'command001', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'admin001'
  AND NOT EXISTS (SELECT 1 FROM users WHERE username = 'command001');

UPDATE users
SET display_name = '主席团001', role = 'admin', member_type = 'retained',
    org_unit = '主席团', is_active = TRUE, must_change_password = FALSE,
    updated_at = NOW()
WHERE username = 'command001';

-- 补齐后勤组和活动宣教组测试身份。密码摘要复制现有测试账号，仍使用 DemoOnly-1234。
WITH source_password AS (
  SELECT password_hash FROM users
  WHERE username IN ('command001', 'captain001', 'reserve001', 'saber001')
  ORDER BY CASE username WHEN 'command001' THEN 0 ELSE 1 END
  LIMIT 1
), test_accounts(username, display_name, org_unit) AS (
  VALUES
    ('logistics001', '后勤组队员001', '后勤组'),
    ('logisticslead001', '后勤组组长001', '后勤组'),
    ('publicity001', '活动宣教组队员001', '活动宣教组')
)
INSERT INTO users(
  username, password_hash, display_name, role, member_type, grade_label,
  org_unit, student_no, joined_on, is_active, must_change_password
)
SELECT account.username, source.password_hash, account.display_name, 'member',
       'formal', '大二', account.org_unit, account.username, '2025-09-01',
       TRUE, FALSE
FROM test_accounts account CROSS JOIN source_password source
ON CONFLICT (username) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  role = 'member', member_type = 'formal', grade_label = '大二',
  org_unit = EXCLUDED.org_unit, is_active = TRUE, must_change_password = FALSE,
  updated_at = NOW();

-- 当前学期组织档案与账号资料保持一致。
INSERT INTO semester_memberships(
  semester_id, user_id, member_type, grade_label, org_unit, is_active,
  duty_group, account_role
)
SELECT semester.id, account.id, account.member_type, account.grade_label,
       account.org_unit, TRUE,
       CASE account.org_unit
         WHEN '训练组' THEN 'TRAINING'
         WHEN '后勤组' THEN 'LOGISTICS'
         WHEN '活动宣教组' THEN 'PUBLICITY'
         ELSE NULL
       END,
       account.role
FROM semesters semester
JOIN users account ON account.username IN (
  'reserve001', 'captain001', 'saber001', 'logistics001',
  'logisticslead001', 'publicity001', 'command001'
)
WHERE semester.is_active = TRUE
ON CONFLICT (semester_id, user_id) DO UPDATE SET
  member_type = EXCLUDED.member_type,
  grade_label = EXCLUDED.grade_label,
  org_unit = EXCLUDED.org_unit,
  is_active = TRUE,
  duty_group = EXCLUDED.duty_group,
  account_role = EXCLUDED.account_role,
  updated_at = NOW();

-- 为职位化测试账号建立最小可用的中队和分队关系。
INSERT INTO squadrons(code, name, entry_year, status, created_by)
SELECT '26', '26中队', 2026, 'ACTIVE', command_user.id
FROM users command_user
WHERE command_user.username = 'command001'
ON CONFLICT (code) DO NOTHING;

INSERT INTO squadron_memberships(squadron_id, user_id, assigned_by)
SELECT squadron.id, reserve_user.id, command_user.id
FROM squadrons squadron
JOIN users reserve_user ON reserve_user.username = 'reserve001'
JOIN users command_user ON command_user.username = 'command001'
WHERE squadron.code = '26'
  AND NOT EXISTS (
    SELECT 1 FROM squadron_memberships active_membership
    WHERE active_membership.user_id = reserve_user.id
      AND active_membership.ended_at IS NULL
  );

INSERT INTO training_squads(semester_id, trainee_squadron_id, name, status, created_by)
SELECT semester.id, squadron.id, '26中队测试分队', 'ACTIVE', command_user.id
FROM semesters semester
JOIN squadrons squadron ON squadron.code = '26'
JOIN users command_user ON command_user.username = 'command001'
WHERE semester.is_active = TRUE
ON CONFLICT (semester_id, name) DO NOTHING;

INSERT INTO training_squad_captains(squad_id, user_id, assigned_by)
SELECT squad.id, captain.id, command_user.id
FROM training_squads squad
JOIN semesters semester ON semester.id = squad.semester_id AND semester.is_active = TRUE
JOIN users captain ON captain.username IN ('captain001', 'saber001')
JOIN users command_user ON command_user.username = 'command001'
WHERE squad.name = '26中队测试分队'
ON CONFLICT DO NOTHING;

INSERT INTO training_squad_memberships(semester_id, squad_id, user_id, source)
SELECT squad.semester_id, squad.id, reserve_user.id, 'ADMIN'
FROM training_squads squad
JOIN semesters semester ON semester.id = squad.semester_id AND semester.is_active = TRUE
JOIN users reserve_user ON reserve_user.username = 'reserve001'
WHERE squad.name = '26中队测试分队'
  AND NOT EXISTS (
    SELECT 1 FROM training_squad_memberships membership
    WHERE membership.semester_id = squad.semester_id
      AND membership.user_id = reserve_user.id
      AND membership.ended_at IS NULL
  );

INSERT INTO member_position_assignments(semester_id, user_id, position_code, assigned_by)
SELECT semester.id, account.id, position.position_code, command_user.id
FROM semesters semester
JOIN users command_user ON command_user.username = 'command001'
JOIN (
  VALUES
    ('saber001', 'SABER_BEARER'),
    ('logisticslead001', 'LOGISTICS_LEAD'),
    ('command001', 'CAPTAIN')
) AS position(username, position_code) ON TRUE
JOIN users account ON account.username = position.username
WHERE semester.is_active = TRUE
ON CONFLICT DO NOTHING;

-- 将仍待处理的旧测试流程转入现行组织路由，避免迁移后成为无人可处理记录。
UPDATE leave_requests request
SET routing_type = 'SQUAD_CAPTAINS',
    approver_id = (SELECT id FROM users WHERE username = 'captain001'),
    updated_at = NOW()
FROM users requester
WHERE request.user_id = requester.id
  AND request.status = 'PENDING'
  AND requester.member_type IN ('reserve_first', 'reserve_second')
  AND EXISTS (SELECT 1 FROM users WHERE username = 'captain001');

DELETE FROM leave_request_approvers assigned
USING leave_requests request, users requester
WHERE assigned.leave_request_id = request.id
  AND request.user_id = requester.id
  AND request.status = 'PENDING'
  AND requester.member_type IN ('reserve_first', 'reserve_second');

INSERT INTO leave_request_approvers(leave_request_id, approver_id, approver_type)
SELECT request.id, captain.user_id, 'SQUAD_CAPTAIN'
FROM leave_requests request
JOIN users requester ON requester.id = request.user_id
JOIN training_squad_memberships membership
  ON membership.user_id = requester.id
 AND membership.semester_id = request.semester_id
 AND membership.ended_at IS NULL
JOIN training_squad_captains captain
  ON captain.squad_id = membership.squad_id
 AND captain.ended_at IS NULL
WHERE request.status = 'PENDING'
  AND requester.member_type IN ('reserve_first', 'reserve_second')
ON CONFLICT (leave_request_id, approver_id) DO NOTHING;

UPDATE asset_loan_requests
SET routing_type = 'LOGISTICS_GROUP', updated_at = NOW()
WHERE status IN ('PENDING', 'APPROVED')
  AND routing_type = 'LEGACY_RELATION';

INSERT INTO asset_loan_request_approvers(request_id, approver_id)
SELECT request.id, membership.user_id
FROM asset_loan_requests request
JOIN semester_memberships membership
  ON membership.semester_id = request.semester_id
 AND membership.is_active = TRUE
 AND membership.member_type = 'formal'
 AND membership.duty_group = 'LOGISTICS'
WHERE request.status IN ('PENDING', 'APPROVED')
  AND membership.user_id <> request.requester_id
ON CONFLICT DO NOTHING;
