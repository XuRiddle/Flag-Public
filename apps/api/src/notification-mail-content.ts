import { createHash } from 'node:crypto';
import type { NotificationImage } from './notification-images';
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

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function notificationMailContent(input: {
  title: string; body: string; dueAt: string | null; senderName: string; publicUrl: string; recipientPath: string;
}, related?: { notificationId: string; images: NotificationImage[] }) {
  const deadline = input.dueAt ? `\n截止时间：${new Date(input.dueAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）\n` : '';
  const link = `${input.publicUrl}${input.recipientPath}`;
  const subject = `【国旗队·队务通知】${input.title}`;
  const beforeLink = `${input.body}\n${deadline}\n发布人：${input.senderName}\n相关工作可登录队务平台办理：`;
  const afterLink = '\n\n本邮件由国旗护卫队队务平台发送。';
  const text = `${beforeLink}${link}${afterLink}`;
  if (!related?.images.length) return { subject, text };

  const attachments = related.images.map(({ position, filename, contentType, content }) => ({
    cid: `notification-image-${position}.${related.notificationId}@flag`,
    filename, contentType, content, contentDisposition: 'inline',
  }));
  const htmlText = `${escapeHtml(beforeLink)}<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>${escapeHtml(afterLink)}`
    .replace(/\r\n?|\n/g, '<br>');
  const htmlImages = attachments.map(({ cid, filename }) =>
    `<div style="margin:16px 0"><img src="cid:${cid}" alt="${escapeHtml(filename)}" style="display:block;max-width:100%;height:auto"></div>`,
  ).join('');
  return {
    subject,
    text: `${text}\n\n图片：${attachments.map(({ filename }) => filename).join('、')}`,
    html: `<div>${htmlText}${htmlImages}</div>`,
    attachments,
  };
}
