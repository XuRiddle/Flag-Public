-- 新增只读账号及组内身份，保留已有账号、任命和业务历史。
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('member','leader','admin','observer'));
ALTER TABLE role_capabilities DROP CONSTRAINT role_capabilities_role_check;
ALTER TABLE role_capabilities ADD CONSTRAINT role_capabilities_role_check CHECK (role IN ('member','leader','admin','observer'));
ALTER TABLE semester_memberships DROP CONSTRAINT semester_memberships_account_role_check;
ALTER TABLE semester_memberships ADD CONSTRAINT semester_memberships_account_role_check
  CHECK (account_role IS NULL OR account_role IN ('member','leader','admin','observer'));

INSERT INTO capability_catalog(code,name,description) VALUES
  ('organization.structure.read','查看队伍架构','查看中队、组别和职务，不授予修改权限');
INSERT INTO role_capabilities(role,capability_code) VALUES ('admin','organization.structure.read');
INSERT INTO role_capabilities(role,capability_code)
SELECT 'observer',code FROM capability_catalog WHERE code IN (
  'auth.password.change','dashboard.read','leave.read.own','leave.read.managed',
  'attendance.read.own','attendance.read.managed','score.read.own','score.read.managed',
  'inventory.read','asset.loan.read.own','asset.loan.read.managed','member.read.managed',
  'semester.read','audit.read','organization.squad.read.managed','report.export','organization.structure.read'
);

INSERT INTO organization_positions(code,name,description,sort_order) VALUES
  ('LOGISTICS_MEMBER','后勤组组员','后勤组正式役身份；沿用后勤组权限，不能登记礼服出库',21),
  ('PUBLICITY_LEAD','活动宣教组组长','活动宣教组正式役组长身份；沿用活动宣教组业务权限',22),
  ('PUBLICITY_MEMBER','活动宣教组组员','活动宣教组正式役组员身份；沿用活动宣教组业务权限',23);
ALTER TABLE registration_applications DROP CONSTRAINT registration_applications_positions_check;
ALTER TABLE registration_applications ADD CONSTRAINT registration_applications_positions_check
  CHECK (position_codes <@ ARRAY['SQUAD_CAPTAIN','SABER_BEARER','LOGISTICS_LEAD','LOGISTICS_MEMBER',
    'PUBLICITY_LEAD','PUBLICITY_MEMBER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR']::varchar[]);
