-- Direct assignment preserves all old memberships and pending request history.
ALTER TABLE training_squad_memberships
  DROP CONSTRAINT training_squad_memberships_source_check;
ALTER TABLE training_squad_memberships
  ADD CONSTRAINT training_squad_memberships_source_check
  CHECK (source IN ('ADMIN', 'INVITATION', 'APPLICATION', 'DIRECT'));

INSERT INTO capability_catalog(code, name, description) VALUES
  ('organization.squad.configure.all', '配置全队分队', '配置所有分队资料、分队长与成员，不扩展其他组织管理权限')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_capabilities(role, capability_code) VALUES ('admin', 'organization.squad.configure.all')
ON CONFLICT DO NOTHING;
