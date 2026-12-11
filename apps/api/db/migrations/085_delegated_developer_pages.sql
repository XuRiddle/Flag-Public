INSERT INTO capability_catalog(code, name, description) VALUES
  ('developer.settings.manage', '管理开发者设置', '查看服务概览，编辑全站登录页外观、季节浮屏与节日装饰'),
  ('audit.logs.read', '查看操作日志', '查询操作日志，查看操作详情和审计记录')
ON CONFLICT (code) DO NOTHING;

UPDATE organization_schema_state SET revision=revision+1, updated_at=NOW(), updated_by=NULL WHERE id;
