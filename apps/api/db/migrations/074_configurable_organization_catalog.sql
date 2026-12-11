-- Additive organization catalog. Existing position codes and appointment keys stay stable.
CREATE TABLE organization_departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES organization_departments(id),
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description VARCHAR(500) NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
  legacy_duty_group VARCHAR(20) UNIQUE
    CHECK (legacy_duty_group IS NULL OR legacy_duty_group IN ('TRAINING','LOGISTICS','PUBLICITY','PRESIDIUM')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX organization_departments_sibling_name_idx
  ON organization_departments(COALESCE(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE is_active;
CREATE INDEX organization_departments_parent_idx ON organization_departments(parent_id);

INSERT INTO organization_departments(code,name,description,sort_order,is_builtin)
VALUES ('TEAM','国旗护卫队','队伍根部门',0,TRUE);
INSERT INTO organization_departments(parent_id,code,name,description,sort_order,is_builtin,legacy_duty_group)
SELECT root.id, item.code, item.name, '迁入现有组织组别', item.sort_order, TRUE, item.code
FROM organization_departments root
CROSS JOIN (VALUES
  ('PRESIDIUM','主席团',10), ('TRAINING','训练组',20),
  ('LOGISTICS','后勤组',30), ('PUBLICITY','活动宣教组',40)
) AS item(code,name,sort_order)
WHERE root.code='TEAM';

ALTER TABLE organization_positions
  ADD COLUMN department_id UUID REFERENCES organization_departments(id),
  ADD COLUMN is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN updated_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE organization_positions ALTER COLUMN description TYPE VARCHAR(500);
UPDATE organization_positions position SET department_id=department.id,
  is_builtin=position.code IN ('SQUAD_CAPTAIN','SABER_BEARER','LOGISTICS_LEAD','LOGISTICS_MEMBER',
    'PUBLICITY_LEAD','PUBLICITY_MEMBER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR')
FROM organization_departments department
WHERE department.code=CASE
  WHEN position.code IN ('SQUAD_CAPTAIN','SABER_BEARER') THEN 'TRAINING'
  WHEN position.code IN ('LOGISTICS_LEAD','LOGISTICS_MEMBER') THEN 'LOGISTICS'
  WHEN position.code IN ('PUBLICITY_LEAD','PUBLICITY_MEMBER') THEN 'PUBLICITY'
  WHEN position.code IN ('CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR') THEN 'PRESIDIUM'
  ELSE 'TEAM' END;
ALTER TABLE organization_positions ALTER COLUMN department_id SET NOT NULL;
ALTER TABLE organization_positions DROP CONSTRAINT IF EXISTS organization_positions_name_key;
CREATE UNIQUE INDEX organization_positions_department_name_idx
  ON organization_positions(department_id,lower(name)) WHERE is_active;

CREATE TABLE organization_position_grants (
  position_code VARCHAR(40) NOT NULL REFERENCES organization_positions(code),
  capability_code VARCHAR(100) NOT NULL REFERENCES capability_catalog(code),
  scope_type VARCHAR(24) NOT NULL
    CHECK (scope_type IN ('GLOBAL','DEPARTMENT','SUBTREE','SELF','ASSIGNED_SQUADS')),
  PRIMARY KEY(position_code,capability_code)
);

CREATE TABLE member_department_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES organization_departments(id),
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ended_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ended_at IS NULL OR ended_at>=started_at)
);
CREATE UNIQUE INDEX one_active_primary_department_per_semester
  ON member_department_memberships(semester_id,user_id) WHERE ended_at IS NULL AND is_primary;
CREATE UNIQUE INDEX one_active_member_department_per_semester
  ON member_department_memberships(semester_id,user_id,department_id) WHERE ended_at IS NULL;
CREATE INDEX member_department_memberships_lookup_idx
  ON member_department_memberships(semester_id,department_id,user_id) WHERE ended_at IS NULL;

-- Preserve historical semester membership rows; unclassified members remain at TEAM.
INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,started_at,ended_at)
SELECT membership.semester_id,membership.user_id,department.id,TRUE,membership.created_at,
  CASE WHEN membership.is_active THEN NULL ELSE GREATEST(membership.updated_at,membership.created_at) END
FROM semester_memberships membership
JOIN organization_departments department ON department.code=COALESCE(membership.duty_group,
  CASE membership.org_unit WHEN '训练组' THEN 'TRAINING' WHEN '后勤组' THEN 'LOGISTICS'
    WHEN '活动宣教组' THEN 'PUBLICITY' WHEN '活动组' THEN 'PUBLICITY' WHEN '宣教组' THEN 'PUBLICITY'
    WHEN '主席团' THEN 'PRESIDIUM' ELSE 'TEAM' END);

ALTER TABLE member_position_assignments
  ADD COLUMN department_id UUID REFERENCES organization_departments(id),
  ADD COLUMN position_name_snapshot VARCHAR(80);
UPDATE member_position_assignments assignment SET department_id=position.department_id,
  position_name_snapshot=position.name
FROM organization_positions position WHERE position.code=assignment.position_code;
ALTER TABLE member_position_assignments ALTER COLUMN semester_id DROP NOT NULL;
CREATE UNIQUE INDEX one_active_permanent_member_position
  ON member_position_assignments(user_id,position_code) WHERE semester_id IS NULL AND ended_at IS NULL;

-- Older registration/member helpers still insert just position_code. Supply an
-- immutable appointment snapshot without changing the historical update path.
CREATE FUNCTION organization_fill_appointment_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE position_department UUID; position_name VARCHAR(80);
BEGIN
  SELECT department_id,name INTO position_department,position_name
  FROM organization_positions WHERE code=NEW.position_code;
  IF NEW.department_id IS NULL THEN NEW.department_id:=position_department;
  ELSIF position_department IS NOT NULL AND NEW.department_id<>position_department THEN
    RAISE EXCEPTION '职务与任职部门不一致' USING ERRCODE='23514';
  END IF;
  IF NEW.position_name_snapshot IS NULL THEN NEW.position_name_snapshot:=position_name; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_appointment_snapshot_before_insert
  BEFORE INSERT ON member_position_assignments FOR EACH ROW
  EXECUTE FUNCTION organization_fill_appointment_snapshot();

CREATE TABLE organization_schema_state (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(id),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO organization_schema_state DEFAULT VALUES;
