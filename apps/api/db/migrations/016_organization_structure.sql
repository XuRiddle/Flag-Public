-- 中队、正式役组别与兼任职务。
-- 所有归属调整均保留起止时间；旧 org_unit 文本继续保留供现有页面兼容使用。

ALTER TABLE semester_memberships
  ADD COLUMN duty_group VARCHAR(20);

ALTER TABLE semester_memberships
  ADD CONSTRAINT semester_memberships_duty_group_check
  CHECK (duty_group IS NULL OR duty_group IN ('TRAINING', 'LOGISTICS', 'PUBLICITY'));

UPDATE semester_memberships
SET duty_group = CASE
  WHEN org_unit = '训练组' THEN 'TRAINING'
  WHEN org_unit = '后勤组' THEN 'LOGISTICS'
  WHEN org_unit IN ('活动宣教组', '活动组', '宣教组') THEN 'PUBLICITY'
  ELSE NULL
END
WHERE duty_group IS NULL;

CREATE TABLE squadrons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(20) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL UNIQUE,
  entry_year INTEGER NOT NULL CHECK (entry_year BETWEEN 2000 AND 2100),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE squadron_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squadron_id UUID NOT NULL REFERENCES squadrons(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  assigned_by UUID REFERENCES users(id),
  ended_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT squadron_membership_dates_valid CHECK (ended_at IS NULL OR ended_at >= joined_at)
);

CREATE UNIQUE INDEX one_active_squadron_per_user
  ON squadron_memberships(user_id)
  WHERE ended_at IS NULL;

CREATE INDEX squadron_memberships_squadron_idx
  ON squadron_memberships(squadron_id, ended_at);

CREATE TABLE organization_positions (
  code VARCHAR(40) PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  description VARCHAR(300) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO organization_positions(code, name, description, sort_order) VALUES
  ('SABER_BEARER', '刀手', '正式役兼任职务；后续用于正式役请假审批和指挥刀使用资格', 10),
  ('LOGISTICS_LEAD', '后勤组组长', '后勤组正式役兼任职务；后续用于礼服出库等关键权限', 20),
  ('CAPTAIN', '大队长', '系统管理员级职务；负责中队建立和全队管理', 30),
  ('COACH', '教练员', '系统管理员级职务；负责中队建立和全队管理', 40)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  sort_order = EXCLUDED.sort_order;

CREATE TABLE member_position_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position_code VARCHAR(40) NOT NULL REFERENCES organization_positions(code),
  assigned_by UUID REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  ended_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT member_position_dates_valid CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE UNIQUE INDEX one_active_member_position
  ON member_position_assignments(semester_id, user_id, position_code)
  WHERE ended_at IS NULL;

CREATE INDEX member_position_assignments_user_idx
  ON member_position_assignments(user_id, semester_id, ended_at);

INSERT INTO capability_catalog(code, name, description) VALUES
  ('organization.structure.manage', '管理队伍架构', '允许调整队员的中队、正式役组别和兼任职务')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description;

INSERT INTO role_capabilities(role, capability_code)
VALUES ('admin', 'organization.structure.manage')
ON CONFLICT DO NOTHING;

