import { trainingPeriodLabels } from './training-planner';
import { formatChineseDate, formatChineseDatesInMessage, formatChineseDateTime, formatShanghaiTime } from './date-display';

export interface NotificationImageLimits {
  maxImageMiB: number;
  maxTotalMiB: number;
}

export interface NotificationImageSettings extends NotificationImageLimits {
  maxConfigurableMiB: number;
  revision: number;
}

export const notificationSourceLabels: Record<string, string> = {
  LEAVE: '请假审批', UNIFORM_REQUEST: '物资借用', RETURN_REQUEST: '归还申请', LOAN: '物资催还', SESSION: '训练与任务提醒',
};
export const notificationSourceLinks: Record<string, string> = {
  LEAVE: '/leaves', UNIFORM_REQUEST: '/asset-borrow', RETURN_REQUEST: '/asset-return', LOAN: '/asset-return', SESSION: '/attendance',
};
export function notificationSourceLink(type: string, id?: string | null): string {
  return `${notificationSourceLinks[type] ?? '/'}${type === 'SESSION' && id ? `?sessionId=${encodeURIComponent(id)}` : ''}`;
}
export interface Reminder {
  id: string; sourceType: string; label: string;
  details?: {
    ownerName?: string | null; date?: string | null; name?: string | null; scheduledAt?: string | null;
    trainingPeriod?: string | null; leaveType?: string | null; status?: string | null; createdAt?: string | null;
    purpose?: string | null; items?: string | null;
  };
}
const reminderLeaveTypes: Record<string, string> = { PUBLIC: '公假', PRIVATE: '私假', SICK: '病假', PERSONAL: '事假' };
const compactText = (value?: string | null) => value?.replace(/\s+/g, ' ').trim() ?? '';
const shortText = (value: string, limit: number) => [...value].length > limit ? [...value].slice(0, limit).join('') + '…' : value;
function reminderDateTime(value?: string | null, seconds = true) {
  return formatChineseDateTime(value, { seconds, fallback: '' });
}
function reminderPeriod(reminder: Reminder) {
  const period = reminder.details?.trainingPeriod;
  return period ? trainingPeriodLabels[period as keyof typeof trainingPeriodLabels] ?? '' : '';
}
export function reminderStage(reminder: Reminder): string {
  const status = reminder.details?.status;
  if (reminder.sourceType === 'UNIFORM_REQUEST' && status === 'APPROVED') return '待出库';
  if (reminder.sourceType === 'RETURN_REQUEST' && status === 'APPROVED') return '待入库';
  return ({ PENDING: '待审批', APPROVED: '已批准', BORROWED: '待归还', PARTIAL: '部分归还', OVERDUE: '已逾期', PLANNED: '已发布', OPEN: '已开放' } as Record<string, string>)[status ?? ''] ?? '';
}
export function reminderOptionLabel(reminder: Reminder): string {
  const details = reminder.details;
  const fallback = formatChineseDatesInMessage(reminder.label);
  if (!details) return fallback;
  const date = [formatChineseDate(details.date, ''), formatShanghaiTime(details.scheduledAt)].filter(Boolean).join(' ');
  if (reminder.sourceType === 'LEAVE') return [date, reminderPeriod(reminder), compactText(details.name),
    reminderLeaveTypes[details.leaveType ?? ''], compactText(details.ownerName)].filter(Boolean).join(' · ') || fallback;
  if (reminder.sourceType === 'SESSION') return [date, reminderPeriod(reminder), compactText(details.name)].filter(Boolean).join(' · ') || fallback;
  return [reminderDateTime(details.createdAt, false), compactText(details.ownerName), reminderStage(reminder),
    shortText(compactText(details.purpose), 20), shortText(compactText(details.items), 36)].filter(Boolean).join(' · ') || fallback;
}
export function reminderOptionLabels(reminders: Reminder[]): Map<string, string> {
  const groups = new Map<string, Reminder[]>();
  for (const item of reminders) {
    const label = `${item.sourceType}:${reminderOptionLabel(item)}`;
    const group = groups.get(label) ?? []; group.push(item); groups.set(label, group);
  }
  const result = new Map<string, string>();
  for (const group of groups.values()) for (const item of group) {
    let label = reminderOptionLabel(item);
    if (group.length > 1) {
      const submitted = reminderDateTime(item.details?.createdAt);
      if (submitted) label += ` · 提交 ${submitted}`;
      const sameTime = group.filter((other) => reminderDateTime(other.details?.createdAt) === submitted);
      if (sameTime.length > 1) {
        let length = 8;
        while (length < item.id.length && sameTime.some((other) => other.id !== item.id && other.id.slice(-length) === item.id.slice(-length))) length += 4;
        label += ` · 申请号尾号 ${item.id.slice(-length)}`;
      }
    }
    result.set(`${item.sourceType}:${item.id}`, label);
  }
  return result;
}
export function reminderSummaryFields(reminder: Reminder): { label: string; value: string }[] {
  const d = reminder.details;
  if (!d) return [{ label: '事项', value: formatChineseDatesInMessage(reminder.label) }];
  const date = [formatChineseDate(d.date, ''), formatShanghaiTime(d.scheduledAt)].filter(Boolean).join(' ');
  const fields = [
    { label: reminder.sourceType === 'LEAVE' ? '申请队员' : '相关队员', value: compactText(d.ownerName) },
    { label: reminder.sourceType === 'LOAN' ? '借出日期' : '场次日期', value: date },
    { label: '场次', value: [reminderPeriod(reminder), compactText(d.name)].filter(Boolean).join(' · ') },
    { label: '请假类型', value: reminderLeaveTypes[d.leaveType ?? ''] ?? '' },
    { label: '借用用途', value: compactText(d.purpose) },
    { label: '物资摘要', value: compactText(d.items) },
    { label: reminder.sourceType === 'SESSION' ? '发布时间' : '提交时间', value: reminderDateTime(d.createdAt) },
  ].filter((field) => field.value);
  return fields.length ? fields : [{ label: '事项', value: formatChineseDatesInMessage(reminder.label) }];
}
export interface SessionReminderSummary {
  sessionId: string; name: string; sessionType: 'TRAINING' | 'TASK'; sessionDate: string;
  scheduledTime: string | null; location: string; totalParticipants: number;
  approvedLeaveCount: number; recordedLeaveCount: number; missingEmailCount: number; recipientCount: number;
}
export const emailStatusLabels: Record<string, string> = {
  NOT_REQUESTED: '历史记录：未申请邮件', QUEUED: '排队中', SENDING: '发送中', SUBMITTED: '已提交邮件服务器',
  FAILED: '发送失败', UNKNOWN: '发送结果不确定', SKIPPED: '已跳过',
};
export const emailReasonLabels: Record<string, string> = {
  SCHEDULE_CANCELLED: '定时发送已取消', REMINDER_COOLDOWN: '同一事项在最近 24 小时已有邮件投递',
  NO_EMAIL: '未填写有效邮箱', EMAIL_CHANGED: '邮箱已变更，请重新确认收件地址', ACKNOWLEDGED: '队员已知悉',
  SEMESTER_INACTIVE: '原学期已停用', SENDER_INACTIVE: '发送人已停用或离队', RECIPIENT_INACTIVE: '收件人已停用或离队',
  SOURCE_RESOLVED: '事项已处理或发送权限已变化', ROUTING_CHANGED: '当前负责人已变化', SCOPE_CHANGED: '管理范围已变化',
  PARTICIPATION_EXEMPT: '已请假或不再需要参加本场次', SESSION_CHANGED: '场次安排已变更，请重新预览并发送提醒',
  SMTP_AUTH: '发件邮箱认证失败，请联系管理员', SMTP_REJECTED: '邮件服务器拒绝接收',
  SMTP_TEMPORARY: '邮件服务器暂时拒绝，将按规则重试', SMTP_CONNECTION: '邮件服务连接失败',
  SMTP_UNCERTAIN: '发送过程被中断，可能已经发出；为避免重复，不自动重发',
};

export function shanghaiMailSchedule(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const instant = new Date(`${value}:00+08:00`);
  if (!Number.isFinite(instant.getTime()) || new Date(instant.getTime() + 8 * 3600000).toISOString().slice(0, 16) !== value) return null;
  return instant.toISOString();
}

export function notificationRequestId(): string {
  // getRandomValues also works on the current HTTP IP deployment.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
