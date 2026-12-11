import { BadRequestException } from '@nestjs/common';
import { CAPABILITY_CODES, SQUAD_ATTENDANCE_RECORDS, type CapabilityCode } from './authorization';

export const ORGANIZATION_SCOPE_TYPES = ['GLOBAL', 'DEPARTMENT', 'SUBTREE', 'SELF', 'ASSIGNED_SQUADS'] as const;
export type OrganizationGrantScope = typeof ORGANIZATION_SCOPE_TYPES[number];
export interface PositionCapabilityGrant { capabilityCode: CapabilityCode; scopeType: OrganizationGrantScope }

export const PROTECTED_ORGANIZATION_CAPABILITIES = ['audit.read', 'business.snapshot.export'] as const;
const protectedCodes = new Set<string>(PROTECTED_ORGANIZATION_CAPABILITIES);
const scopedCodes = new Set<CapabilityCode>([
  'leave.read.managed', 'leave.review.assigned', 'leave.review.squad', 'leave.review.formal',
  'leave.review.unassigned_reserve', 'leave.review.competition',
  'attendance.read.managed', 'attendance.manage', SQUAD_ATTENDANCE_RECORDS, 'score.read.managed', 'score.workspace.read',
  'score.workspace.read.squad', 'score.manage', 'score.deduct', 'asset.loan.read.managed',
  'asset.loan.review.assigned', 'asset.loan.dispatch.assigned', 'asset.loan.return.manage',
  'asset.uniform.review', 'asset.uniform.dispatch', 'member.read.managed', 'member.manage',
  'approval.relation.manage', 'organization.structure.read', 'organization.structure.manage', 'organization.squad.manage',
  'organization.squad.read.managed',
]);
const names: Partial<Record<CapabilityCode, string>> = {
  'auth.password.change': '修改本人密码', 'dashboard.read': '查看工作台',
  'leave.submit': '提交本人请假', 'leave.read.own': '查看本人请假', 'leave.read.managed': '查看管理范围请假',
  'leave.review.assigned': '审批指定请假', 'leave.review.squad': '审批预备役请假', 'leave.review.formal': '审批正式役请假',
  'leave.review.unassigned_reserve': '审批未入分队预备役请假', 'leave.review.competition': '审批比赛训练与任务请假',
  'attendance.read.own': '查看本人考勤', 'attendance.read.managed': '查看管理范围考勤', 'attendance.manage': '管理训练与考勤',
  [SQUAD_ATTENDANCE_RECORDS]: '登记所带分队考勤',
  'score.read.own': '查看本人计分', 'score.read.managed': '查看管理范围计分', 'score.workspace.read': '查看计分工作台',
  'score.workspace.read.squad': '查看分队计分工作台', 'score.manage': '管理计分事项', 'score.deduct': '登记管理范围扣分',
  'inventory.read': '查看库存', 'asset.loan.submit': '申请借用物资', 'asset.loan.read.own': '查看本人借还',
  'asset.loan.read.managed': '查看管理范围借还', 'asset.loan.review.assigned': '审批指定物资借用',
  'asset.loan.dispatch.assigned': '登记指定物资出库', 'asset.loan.return.manage': '登记物资归还',
  'asset.catalog.manage': '维护物资目录', 'asset.stock.manage': '维护物资库存', 'asset.note.manage': '管理物资待办',
  'asset.category.propose': '提交物资类别建议', 'asset.category.review': '审批物资类别建议',
  'asset.uniform.review': '审批礼服借用', 'asset.uniform.dispatch': '登记礼服出库',
  'asset.uniform.self_dispatch': '处理本人礼服申请', 'asset.non_uniform.issue': '直接出借非礼服物资',
  'asset.non_uniform.consume': '登记非礼服物资消耗', 'member.read.managed': '查看管理范围队员', 'member.manage': '管理队员账号',
  'asset.non_uniform.return_issued': '归还本人经办非礼服物资',
  'approval.relation.manage': '维护指定审批关系', 'report.export': '导出全队业务报表', 'semester.read': '查看学期',
  'semester.manage': '管理学期', 'organization.squadron.manage': '管理中队', 'organization.structure.manage': '维护成员部门与任职',
  'organization.structure.read': '查看队伍架构', 'organization.squad.manage': '管理分队',
  'organization.squad.configure.all': '配置全队分队', 'organization.squad.read.managed': '查看管理范围分队',
  'organization.squad.join': '申请或确认入队',
};
const noSelfScope = new Set<CapabilityCode>([
  'leave.review.assigned', 'leave.review.squad', 'leave.review.formal', 'leave.review.unassigned_reserve', 'leave.review.competition',
  'asset.loan.review.assigned', 'asset.uniform.review', 'score.deduct',
]);

export function organizationCapabilityOptions() {
  return CAPABILITY_CODES.filter(code => !protectedCodes.has(code)).map(code => ({
    code, name: names[code] ?? code,
    description: scopedCodes.has(code) ? '只对所选范围内的人员或业务记录生效。' : '此功能采用全队或本人固定范围，不支持按部门拆分。',
    allowedScopes: code === SQUAD_ATTENDANCE_RECORDS ? ['ASSIGNED_SQUADS' as const]
      : scopedCodes.has(code) ? ORGANIZATION_SCOPE_TYPES.filter(scope => scope !== 'SELF' || !noSelfScope.has(code)) : ['GLOBAL' as const],
  }));
}

export function validatePositionGrants(value: unknown): PositionCapabilityGrant[] {
  if (!Array.isArray(value) || value.length > CAPABILITY_CODES.length) throw new BadRequestException('职务权限列表无效。');
  const options = new Map(organizationCapabilityOptions().map(item => [item.code, item.allowedScopes as readonly string[]]));
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2
      || !Object.hasOwn(item, 'capabilityCode') || !Object.hasOwn(item, 'scopeType')
      || typeof item.capabilityCode !== 'string' || typeof item.scopeType !== 'string'
      || !options.get(item.capabilityCode as CapabilityCode)?.includes(item.scopeType) || seen.has(item.capabilityCode)) {
      throw new BadRequestException('存在重复、未开放的权限，或该功能不支持所选管理范围。');
    }
    seen.add(item.capabilityCode);
    return { capabilityCode: item.capabilityCode as CapabilityCode, scopeType: item.scopeType as OrganizationGrantScope };
  });
}
