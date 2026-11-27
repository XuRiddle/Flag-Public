import { createHash } from 'node:crypto';
import { sourceLinks, type ReminderSource } from './notification-policy';

export const notificationMailSenderName = '国旗护卫队';

export function sessionReminderKey(title: string, body: string) {
  return createHash('sha256').update(JSON.stringify({ title, body })).digest('hex');
}

export function notificationRecipientPath(
  sourceType: ReminderSource | null, sourceId: string | null, canReadAttendance = false, personalPath = '/scoring',
) {
  if (sourceType === 'SESSION') return canReadAttendance ? `/attendance?sessionId=${encodeURIComponent(sourceId!)}` : personalPath;
  return sourceType ? sourceLinks[sourceType] : '/';
}

// Both the preview and SMTP delivery use this plain-text mail format.
export function notificationMailContent(input: {
  title: string; body: string; dueAt: string | null; senderName: string; publicUrl: string; recipientPath: string;
}) {
  const deadline = input.dueAt ? `\n截止时间：${new Date(input.dueAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）\n` : '';
  const link = `${input.publicUrl}${input.recipientPath}`;
  return {
    subject: `【国旗队·队务通知】${input.title}`,
    text: `${input.body}\n${deadline}\n发布人：${input.senderName}\n相关工作可登录队务平台办理：${link}\n\n本邮件由国旗护卫队队务平台发送。`,
  };
}
