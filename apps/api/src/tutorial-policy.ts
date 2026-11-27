import type { AuthUser } from './types';
import type { CapabilityCode } from './authorization';
import { isSystemDeveloper } from './system-access';

export const TUTORIAL_MODULES = [
  { code: 'BASICS', version: 1, title: '平台基础与消息', description: '认识工作台、消息待办和教程重播入口' },
  { code: 'SELF_SERVICE', version: 9, title: '队员日常自助', description: '维护身份与住宿、身体尺寸及服装资料，自行保存书院，在独立页面办理物资借用与归还' },
  { code: 'SQUAD_MEMBER', version: 2, title: '我的分队', description: '主动申请入队、查看直接配置后的归属和申请退队' },
  { code: 'SQUAD_CAPTAIN', version: 2, title: '分队成员配置', description: '直接配置分队成员、处理申请并查看队员状态；刀手和主席团可管理全队分队' },
  { code: 'LEAVE_APPROVAL', version: 1, title: '请假审批', description: '处理权限范围内的训练请假' },
  { code: 'TRAINING_MANAGEMENT', version: 8, title: '训练与计分管理', description: '独立发布训练与任务，查看考勤统计、管理备赛小组并核对封账' },
  { code: 'UNIFORM_REVIEW', version: 3, title: '借用申请审批', description: '在物资借用与物资归还分别办理审批' },
  { code: 'UNIFORM_DISPATCH', version: 3, title: '借用申请出库', description: '后勤组组长在物资借用核验资格并登记实际出库' },
  { code: 'INVENTORY_MANAGEMENT', version: 5, title: '仓库管理', description: '在物资汇总维护规则、置顶和库存，在物资归还办理入库与跟进' },
  { code: 'PUBLICITY_ASSETS', version: 2, title: '活动物资经办', description: '分别办理非礼服借出、消耗与归还' },
  { code: 'MEMBER_MANAGEMENT', version: 7, title: '账号与队员管理', description: 'Excel 自动匹配基础信息，在队员管理维护账号与当前职务，按范围导出 Excel' },
  { code: 'ORGANIZATION_MANAGEMENT', version: 3, title: '队伍架构与中队管理', description: '纵览全队看板，在独立页面维护中队、队员职务和分队' },
  { code: 'REPORT_EXPORT', version: 1, title: '统计与导出', description: '按学期导出业务统计工作簿' },
  { code: 'SEMESTER_MANAGEMENT', version: 2, title: '学期与换届', description: '配置大小任务分值并办理学期结算、封账和换届' },
  { code: 'AUDIT_REVIEW', version: 2, title: '开发者工具与操作日志', description: '使用开发者中心并查询关键操作记录' },
] as const;

export type TutorialModuleCode = (typeof TUTORIAL_MODULES)[number]['code'];

const hasAny = (user: AuthUser, capabilities: CapabilityCode[]) =>
  user.role === 'admin' || capabilities.some((capability) => user.capabilities.includes(capability));

export function eligibleTutorialModules(user: AuthUser) {
  if (user.role === 'observer') return TUTORIAL_MODULES.filter((module) => module.code === 'BASICS');
  const eligible = new Set<TutorialModuleCode>(['BASICS']);
  if (hasAny(user, ['leave.submit', 'asset.loan.submit', 'score.read.own'])) eligible.add('SELF_SERVICE');
  if (
    (user.memberType === 'reserve_first' || user.memberType === 'reserve_second')
    && user.capabilities.includes('organization.squad.join')
  ) eligible.add('SQUAD_MEMBER');
  if (hasAny(user, ['organization.squad.manage', 'organization.squad.read.managed'])) eligible.add('SQUAD_CAPTAIN');
  if (hasAny(user, ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal'])) eligible.add('LEAVE_APPROVAL');
  if (hasAny(user, ['attendance.manage', 'score.manage'])) eligible.add('TRAINING_MANAGEMENT');
  if (hasAny(user, ['asset.uniform.review'])) eligible.add('UNIFORM_REVIEW');
  if (hasAny(user, ['asset.uniform.dispatch'])) eligible.add('UNIFORM_DISPATCH');
  if (hasAny(user, ['asset.catalog.manage', 'asset.stock.manage', 'asset.note.manage', 'asset.loan.return.manage'])) eligible.add('INVENTORY_MANAGEMENT');
  if (hasAny(user, ['asset.non_uniform.issue', 'asset.non_uniform.consume'])) eligible.add('PUBLICITY_ASSETS');
  if (hasAny(user, ['member.manage'])) eligible.add('MEMBER_MANAGEMENT');
  if (hasAny(user, ['organization.structure.manage', 'organization.squadron.manage'])) eligible.add('ORGANIZATION_MANAGEMENT');
  if (hasAny(user, ['report.export'])) eligible.add('REPORT_EXPORT');
  if (hasAny(user, ['semester.manage'])) eligible.add('SEMESTER_MANAGEMENT');
  if (isSystemDeveloper(user)) eligible.add('AUDIT_REVIEW');
  return TUTORIAL_MODULES.filter((module) => eligible.has(module.code));
}

export function pendingTutorialModules(
  eligible: readonly { code: string; version: number }[],
  finished: readonly { moduleCode: string; moduleVersion: number }[],
) {
  const completedKeys = new Set(finished.map((item) => `${item.moduleCode}@${item.moduleVersion}`));
  return eligible.filter((module) => !completedKeys.has(`${module.code}@${module.version}`));
}
