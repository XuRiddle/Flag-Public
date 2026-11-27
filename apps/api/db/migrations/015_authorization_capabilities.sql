-- 细粒度权限基础层。
-- 旧的 member / leader / admin 角色仍然保留，并通过 role_capabilities
-- 映射为等价能力，确保升级后现有账号与业务流程不发生变化。

CREATE TABLE capability_catalog (
  code VARCHAR(100) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(300) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE role_capabilities (
  role VARCHAR(20) NOT NULL CHECK (role IN ('member', 'leader', 'admin')),
  capability_code VARCHAR(100) NOT NULL REFERENCES capability_catalog(code) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role, capability_code)
);

CREATE TABLE user_capability_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capability_code VARCHAR(100) NOT NULL REFERENCES capability_catalog(code) ON DELETE CASCADE,
  effect VARCHAR(10) NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
  scope_type VARCHAR(20) NOT NULL DEFAULT 'GLOBAL'
    CHECK (scope_type IN ('GLOBAL', 'SEMESTER', 'SQUADRON', 'SQUAD')),
  scope_id UUID,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ,
  reason VARCHAR(300),
  granted_by UUID REFERENCES users(id),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT capability_scope_id_valid CHECK (
    (scope_type = 'GLOBAL' AND scope_id IS NULL)
    OR (scope_type <> 'GLOBAL' AND scope_id IS NOT NULL)
  ),
  CONSTRAINT capability_override_dates_valid CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX user_capability_overrides_lookup_idx
  ON user_capability_overrides(user_id, capability_code, scope_type, scope_id)
  WHERE revoked_at IS NULL;

INSERT INTO capability_catalog(code, name, description) VALUES
  ('auth.password.change', '修改本人密码', '允许账号修改本人的登录密码'),
  ('dashboard.read', '查看工作台', '允许查看个人工作台'),
  ('leave.submit', '提交请假', '允许提交本人的训练请假'),
  ('leave.read.own', '查看本人请假', '允许查看本人的请假记录'),
  ('leave.read.managed', '查看管理范围请假', '允许查看权限范围内队员的请假记录'),
  ('leave.review.assigned', '审批指定请假', '允许审批明确分配给本人的请假'),
  ('attendance.read.own', '查看本人考勤', '允许查看本人的训练考勤'),
  ('attendance.read.managed', '查看管理范围考勤', '允许查看权限范围内队员的考勤'),
  ('attendance.manage', '管理训练考勤', '允许创建训练并登记或更正考勤'),
  ('score.read.own', '查看本人计分', '允许查看本人的计分和预计志愿时长'),
  ('score.read.managed', '查看管理范围计分', '允许查看权限范围内队员的计分'),
  ('score.manage', '管理计分', '允许登记和撤销人工计分事项'),
  ('inventory.read', '查看仓库', '允许查看物资库存和公开待办'),
  ('asset.loan.submit', '申请借用物资', '允许提交本人物资借用申请'),
  ('asset.loan.read.own', '查看本人借用', '允许查看本人的物资申请和借还记录'),
  ('asset.loan.read.managed', '查看管理范围借用', '允许查看管理范围内的物资借还记录'),
  ('asset.loan.review.assigned', '审批指定借用', '允许审批明确分配给本人的借用申请'),
  ('asset.loan.dispatch.assigned', '登记指定出库', '允许将已分配的借用申请登记出库'),
  ('asset.loan.return.manage', '登记归还', '允许登记物资归还、损坏和遗失'),
  ('asset.catalog.manage', '维护物资目录', '允许新增或调整正式物资类别和规格'),
  ('asset.stock.manage', '维护物资库存', '允许登记入库和库存校准'),
  ('asset.note.manage', '管理物资待办', '允许创建并处理物资公开待办'),
  ('member.read.managed', '查看管理范围队员', '允许查看权限范围内的队员信息'),
  ('member.manage', '管理队员账号', '允许创建、导入、修改和停用队员账号'),
  ('approval.relation.manage', '维护审批关系', '允许维护旧版审批负责人关系'),
  ('report.export', '导出统计报表', '允许导出业务统计表格'),
  ('business.snapshot.export', '导出业务快照', '允许导出不含密码哈希的业务数据快照'),
  ('semester.read', '查看学期', '允许查看当前学期和本人相关的历史学期'),
  ('semester.manage', '管理学期', '允许创建、启用、结算和关闭学期'),
  ('audit.read', '查看操作日志', '允许查看系统操作审计日志'),
  ('organization.squadron.manage', '管理中队', '为后续中队管理预留的能力'),
  ('organization.squad.manage', '管理分队', '为后续分队管理预留的能力'),
  ('organization.squad.read.managed', '查看管理范围分队', '为后续分队数据看板预留的能力'),
  ('organization.squad.join', '申请或确认入队', '为后续双向入队流程预留的能力'),
  ('leave.review.squad', '审批分队请假', '为后续分队长审批预备役请假预留的能力'),
  ('leave.review.formal', '审批正式役请假', '为后续刀手审批正式役请假预留的能力'),
  ('asset.category.propose', '提交物资类别建议', '为正式役提交物资类别建议预留的能力'),
  ('asset.category.review', '审批物资类别建议', '为后勤组审批物资类别建议预留的能力'),
  ('asset.uniform.review', '审批礼服借用', '为后勤组审批礼服借用预留的能力'),
  ('asset.uniform.dispatch', '登记礼服出库', '为后勤组组长登记礼服出库预留的能力'),
  ('asset.non_uniform.issue', '直接出借非礼服物资', '为活动宣教组直接出借非礼服物资预留的能力'),
  ('asset.non_uniform.consume', '登记非礼服物资消耗', '为活动宣教组登记消耗预留的能力')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description;

-- 普通队员现有能力。
INSERT INTO role_capabilities(role, capability_code) VALUES
  ('member', 'auth.password.change'),
  ('member', 'dashboard.read'),
  ('member', 'leave.submit'),
  ('member', 'leave.read.own'),
  ('member', 'attendance.read.own'),
  ('member', 'score.read.own'),
  ('member', 'inventory.read'),
  ('member', 'asset.loan.submit'),
  ('member', 'asset.loan.read.own'),
  ('member', 'semester.read')
ON CONFLICT DO NOTHING;

-- 旧版审批负责人保留当前已有权限。后续再根据训练组、后勤组等组织职务拆分。
INSERT INTO role_capabilities(role, capability_code)
SELECT 'leader', capability_code FROM role_capabilities WHERE role = 'member'
ON CONFLICT DO NOTHING;

INSERT INTO role_capabilities(role, capability_code) VALUES
  ('leader', 'leave.read.managed'),
  ('leader', 'leave.review.assigned'),
  ('leader', 'attendance.read.managed'),
  ('leader', 'attendance.manage'),
  ('leader', 'score.read.managed'),
  ('leader', 'score.manage'),
  ('leader', 'asset.loan.read.managed'),
  ('leader', 'asset.loan.review.assigned'),
  ('leader', 'asset.loan.dispatch.assigned'),
  ('leader', 'asset.loan.return.manage'),
  ('leader', 'asset.note.manage'),
  ('leader', 'member.read.managed'),
  ('leader', 'report.export')
ON CONFLICT DO NOTHING;

-- 系统管理员拥有能力目录中的全部权限，包括后续阶段的预留能力。
INSERT INTO role_capabilities(role, capability_code)
SELECT 'admin', code FROM capability_catalog
ON CONFLICT DO NOTHING;

