import type { User } from './types';

export interface WorkbenchContext {
  dutyGroup: string | null;
  positionCodes: string[];
}

export type WorkbenchKind = 'command' | 'training' | 'squad' | 'logistics' | 'publicity' | 'member' | 'observer';
export type WorkbenchIcon = 'inbox' | 'calendar' | 'attendance' | 'leave' | 'squad' | 'stock' | 'return' | 'uniform' | 'score' | 'members' | 'report' | 'book';
export interface WorkbenchAction {
  id: string;
  label: string;
  description: string;
  to: string;
  icon: WorkbenchIcon;
  tutorial?: string;
}

export interface WorkbenchProfile {
  kind: WorkbenchKind;
  title: string;
  description: string;
  duties: string[];
  dailyActions: WorkbenchAction[];
  actions: WorkbenchAction[];
  personalActions: WorkbenchAction[];
}

export interface WorkbenchInboxItem {
  key: string;
  type: string;
  priority: 'URGENT' | 'ACTION' | 'INFO';
  title: string;
  description: string;
  status: string;
  actionLabel: string;
  link: string;
  createdAt: string;
  isCompleted: boolean;
}

const action = (id: string, label: string, description: string, to: string, icon: WorkbenchIcon, tutorial?: string): WorkbenchAction =>
  ({ id, label, description, to, icon, tutorial });

// 岗位用于组织入口，是否展示操作始终取决于当前有效权限。
export function buildWorkbench(user: User | null, context?: WorkbenchContext): WorkbenchProfile {
  const capabilities = new Set(user?.capabilities ?? []);
  const admin = user?.role === 'admin';
  const observer = user?.role === 'observer';
  const has = (code: string) => !observer && capabilities.has(code);
  const positions = context?.positionCodes ?? [];
  const actions: WorkbenchAction[] = [];
  const duties: string[] = [];
  const scorePath = admin ? '/scoring' : '/scoring?tab=attendance';
  const inbox = action('inbox', observer ? '消息与记录' : '消息待办', '查看申请进度、处理结果和提醒', '/inbox', 'inbox');
  const score = action('score', admin ? '志愿计分' : '我的考勤', admin ? '查看本学期分数、时长与计分明细' : '查看本人出勤、请假次数与记录', scorePath, 'score');
  const handbook = action('manual', '用户手册', '查询职责范围和各项操作流程', '/manual', 'book');

  if (observer) {
    return {
      kind: 'observer', title: '参观工作台', duties: ['参观者'],
      description: '了解队伍近况、基本成员名录和训练安排。',
      actions: [
        action('attendance-read', '训练安排', '查看本学期训练与任务安排', '/attendance', 'attendance'),
        action('members-read', '队员名录', '查看姓名、在队身份、组别和职务', '/members', 'members'),
        action('organization-read', '架构设置', '查看组别和中队概况', '/organization', 'squad'),
        action('squads-read', '分队概况', '查看分队设置与人数', '/squads', 'squad'),
      ], dailyActions: [], personalActions: [handbook],
    };
  }

  const training = has('attendance.manage') && has('attendance.read.managed');
  const squadAttendance = has('attendance.records.manage.squad');
  const leaveReview = ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal', 'leave.review.unassigned_reserve', 'leave.review.competition'].some(has);
  const squad = has('organization.squad.manage') && has('organization.squad.read.managed');
  const logistics = has('asset.uniform.review') || has('asset.uniform.dispatch') || has('asset.stock.manage');
  const publicity = has('asset.non_uniform.issue') || has('asset.non_uniform.consume');
  const saber = has('leave.review.formal') || positions.includes('SABER_BEARER');
  let kind: WorkbenchKind = admin ? 'command' : training || saber ? 'training' : squad ? 'squad' : logistics ? 'logistics' : publicity ? 'publicity' : 'member';

  if (admin) {
    duties.push('主席团');
    actions.push(
      action('all-todos', '集中处理待办', '请假、注册与物资审批', '/inbox?filter=action', 'inbox'),
      action('registrations', '注册审核', '逐人核验新队员资料与申报职务', '/registrations', 'members'),
      action('organization', '队员管理', '维护队员资料、账号和当前学期职务', '/members', 'members'),
      action('organization-overview', '架构设置', '纵览主席团、职能组和中队分队组成', '/organization', 'squad'),
      action('squadrons', '中队管理', '查看中队概况，维护档案和成员归属', '/squadrons', 'squad'),
    );
  } else {
    if (saber) duties.push('刀手');
    else if (training) duties.push('训练管理');
    if (squad) duties.push('分队长');
    if (logistics) duties.push(has('asset.uniform.dispatch') ? '后勤组组长' : '后勤组组员');
    if (publicity && !logistics) duties.push(positions.includes('PUBLICITY_LEAD') ? '活动宣教组组长' : '活动宣教组组员');
  }

  if (training) actions.push(
    action('schedule', '新建训练', '安排单日或批量训练，先预览参训名单', '/calendar?action=schedule', 'calendar'),
    action('schedule-task', '新建任务', '选择任务类型和出任务人员，先预览安排', '/calendar?action=schedule-task', 'calendar'),
  );
  if (training || squadAttendance) actions.push(
    action('attendance', '训练考勤', training ? '按训练场次核对出勤、请假和异常' : '登记本分队队员的训练考勤', '/training-attendance', 'attendance'),
    action('task-attendance', '任务考勤', training ? '按任务场次核对出任务人员与考勤' : '登记本分队队员的任务考勤', '/task-attendance', 'attendance'),
  );
  if (leaveReview) actions.push(action('leave-review', '请假与销假审批', '处理当前分配给你的请假和销假申请', '/inbox?filter=action&type=LEAVE', 'leave'));
  if (squad) actions.push(action('squads', admin ? '分队管理' : '我的分队管理', '处理入退队申请，维护负责的分队', '/squads', 'squad'));
  if (has('asset.uniform.review')) actions.push(action('uniform-review', '礼服借用审批', '核对用途与申请，办理借用审批', '/inbox?filter=action&type=UNIFORM_REQUEST', 'uniform'));
  if (has('asset.uniform.dispatch')) actions.push(action('uniform-dispatch', '礼服出库', '核对尺码库存，为已批准申请出库', '/asset-borrow', 'stock'));
  if (has('asset.stock.manage') || has('asset.catalog.manage')) actions.push(action('stock', '库存台账维护', '采购入库、维修、报废与规格维护', '/assets?action=stock', 'stock'));
  if (has('asset.non_uniform.issue') && !logistics && !admin) actions.push(action('issue', '活动物资借出', '登记非礼服物资的借用人和归还期限', '/asset-borrow?action=issue', 'stock'));
  if (has('asset.non_uniform.consume') && !logistics && !admin) actions.push(action('consume', '活动物资消耗', '登记活动使用的消耗品及用途', '/assets?action=consume', 'stock'));
  if (has('asset.loan.return.manage') || has('asset.non_uniform.return_issued')) actions.push(action('returns', '归还跟进', publicity && !logistics && !admin ? '跟进本人经办的非礼服借用与归还' : '跟进未归还物资，登记归还与异常', '/asset-return', 'return'));
  if (logistics) actions.push(action('overdue', '逾期借用', '核对超期借用，联系借用人跟进归还', '/asset-return?loanStatus=OVERDUE', 'return'));
  if (saber || squad || has('asset.uniform.dispatch') || admin) actions.push(action('team-score', admin ? '职责范围内计分' : '考勤与纪律登记', admin ? '查看队员计分，按实际权限登记扣分' : '查看本人考勤，办理职责范围内登记', scorePath, 'score'));
  if (admin) actions.push(action('reports', '学期统计导出', '核对学期数据和志愿时长', '/reports', 'report'));

  if (!admin) {
    if (has('member.read.managed') || has('member.manage')) actions.push(action('organization','队员管理','查看或维护职责范围内的队员','/members','members'));
    if (has('member.manage')) actions.push(action('registrations','注册审核','核验职责范围内的注册申请','/registrations','members'));
    if (has('organization.structure.read') || has('organization.structure.manage')) actions.push(action('organization-overview','架构设置','查看部门与职务','/organization','squad'));
    if (has('organization.squadron.manage')) actions.push(action('squadrons','中队管理','维护中队与成员归属','/squadrons','squad'));
    if (has('report.export') || has('business.snapshot.export')) actions.push(action('reports','统计导出','查看可导出的业务数据','/reports','report'));
  }
  const actualDuties = user?.organizationPositions && [...new Set(user.organizationPositions.map(position => position.name))];
  if (actualDuties) duties.splice(0, duties.length, ...actualDuties);

  const personalActions = [
    ...(has('leave.submit') ? [action('leave', '请假与销假', '提交训练请假，跟进审批或办理销假', '/leaves', 'leave', 'dashboard-leave')] : []),
    ...(has('asset.loan.submit') ? [action('uniform-apply', '申请借用礼服', '选择礼服尺码并提交借用申请', '/asset-borrow?apply=uniform', 'uniform', 'dashboard-asset-request')] : []),
    action('loans', actions.some((item) => item.id === 'returns') ? '物资归还记录' : '我的待归还物资', '查看未归还物资，提交归还申请并查询归还历史', '/asset-return', 'return'),
    ...(has('organization.squad.join') ? [action('my-squad', '我的分队', '查看所属分队，办理入队或退队申请', '/squads', 'squad')] : []),
    score, inbox, handbook,
  ];
  const dailyActions = admin ? [] : personalActions.filter((item) => ['leave', 'uniform-apply'].includes(item.id));
  if (!actions.length) {
    kind = 'member';
    actions.push(...personalActions.filter((item) => !['inbox', 'manual'].includes(item.id)
      && !dailyActions.some((entry) => entry.id === item.id)));
  }
  if (!duties.length) duties.push(user?.memberType.startsWith('reserve') ? '预备役队员' : user?.memberType === 'retained' ? '留队队员' : user?.memberType === 'retired' ? '退役队员' : '普通队员');
  const titles: Record<WorkbenchKind, string> = { command: '主席团工作台', training: '训练工作台', squad: '分队工作台', logistics: '后勤工作台', publicity: '活动宣教工作台', member: '我的工作台', observer: '参观工作台' };
  const descriptions: Record<WorkbenchKind, string> = {
    command: '集中处理队务审批，统筹训练、组织与物资。',
    training: training ? '安排训练、核对考勤，及时处理职责范围内的请假。' : '及时处理职责范围内的请假，办理岗位事务。',
    squad: '处理分队审批与人员事务，跟进本人训练事项。',
    logistics: '从借用审批到出入库、归还，按当前分工处理物资。',
    publicity: '办理活动物资借出与消耗，跟进经办物资归还。',
    member: '常用的请假、礼服借用和个人考勤已整理在这里。',
    observer: '查看全队运行情况。',
  };
  return { kind, title: actualDuties?.length && !admin ? '我的工作台' : titles[kind], description: descriptions[kind], duties, dailyActions, actions, personalActions };
}

export function pendingWorkbenchItems(items: WorkbenchInboxItem[]) {
  return items.filter((item) => !item.isCompleted && item.priority !== 'INFO')
    .sort((a, b) => Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT')
      || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
