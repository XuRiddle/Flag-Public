-- 增量升级：原账号、密码、业务流水及已封账结果保持不变。
ALTER TABLE users ADD COLUMN college VARCHAR(20)
  CHECK (college IN ('第一书院','第二书院','第三书院','第四书院','第五书院','第六书院'));
ALTER TABLE users ADD COLUMN college_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE semester_memberships ADD COLUMN college VARCHAR(20);
ALTER TABLE registration_applications ADD COLUMN college VARCHAR(20)
  CHECK (college IN ('第一书院','第二书院','第三书院','第四书院','第五书院','第六书院'));
ALTER TABLE semester_final_results ADD COLUMN college VARCHAR(20);
ALTER TABLE semester_final_results ADD COLUMN policy_snapshot JSONB;
ALTER TABLE semester_final_results ALTER COLUMN coefficient TYPE NUMERIC(14,8);
ALTER TABLE semester_final_results ALTER COLUMN volunteer_hours TYPE NUMERIC(10,2);

CREATE FUNCTION sync_member_college() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'semester_memberships' THEN
    NEW.college := (SELECT college FROM users WHERE id = NEW.user_id);
    RETURN NEW;
  END IF;
  IF OLD.college IS DISTINCT FROM NEW.college THEN
    NEW.college_revision := OLD.college_revision + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_college_revision BEFORE UPDATE OF college ON users
  FOR EACH ROW EXECUTE FUNCTION sync_member_college();
CREATE TRIGGER membership_initial_college BEFORE INSERT ON semester_memberships
  FOR EACH ROW EXECUTE FUNCTION sync_member_college();
CREATE FUNCTION refresh_open_semester_college() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM semesters WHERE status <> 'CLOSED' ORDER BY id FOR SHARE;
  UPDATE semester_memberships sm SET college = NEW.college, updated_at = NOW()
    FROM semesters s WHERE sm.semester_id = s.id AND s.status <> 'CLOSED' AND sm.user_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER user_college_sync AFTER UPDATE OF college ON users
  FOR EACH ROW WHEN (OLD.college IS DISTINCT FROM NEW.college)
  EXECUTE FUNCTION refresh_open_semester_college();

CREATE TABLE college_change_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  previous_college VARCHAR(20),
  requested_college VARCHAR(20) NOT NULL
    CHECK (requested_college IN ('第一书院','第二书院','第三书院','第四书院','第五书院','第六书院')),
  expected_revision INTEGER NOT NULL,
  reason VARCHAR(300) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  reviewed_by UUID REFERENCES users(id),
  review_note VARCHAR(300),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX one_pending_college_change ON college_change_requests(user_id) WHERE status = 'PENDING';

CREATE TABLE semester_scoring_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  version VARCHAR(40) NOT NULL UNIQUE,
  config JSONB NOT NULL,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX semester_scoring_policies_latest ON semester_scoring_policies(semester_id, created_at DESC);
-- 同一提交只登记一次；重试返回原结果，不会重复扣分。
CREATE UNIQUE INDEX score_deduction_submission ON score_events(created_by, source_id)
  WHERE source_type = 'manual_deduction';

INSERT INTO capability_catalog(code,name,description) VALUES ('score.deduct','登记管理范围扣分','仅允许按实时职务级别及分队归属给下级扣分，禁止同级、上级和本人');
INSERT INTO role_capabilities(role,capability_code) VALUES ('admin','score.deduct');
