import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notificationMailContent, notificationRecipientPath } from './notification-mail-content';

const input = { title: '队务核对', body: '第一段正文。\n\n第二段正文。', dueAt: null,
  senderName: '发布人甲', publicUrl: 'https://flag.example.com', recipientPath: '/asset-borrow' };
test('预览和投递生成完整纯文本正文，保留段落与原有邮件主题、署名格式', () => {
  const content = notificationMailContent(input);
  assert.equal(content.subject, '【国旗队·队务通知】队务核对');
  assert.equal(content.text, '第一段正文。\n\n第二段正文。\n\n发布人：发布人甲\n相关工作可登录队务平台办理：https://flag.example.com/asset-borrow\n\n本邮件由国旗护卫队队务平台发送。');
  assert.doesNotMatch(content.text, /截止时间/);
});
test('截止时间跨日时按北京时间显示，用户正文保持为文本', () => {
  const content = notificationMailContent({ ...input, body: '<b>请核对</b>\n保留正文', dueAt: '2026-10-18T16:30:00Z' });
  assert.match(content.text, /^<b>请核对<\/b>\n保留正文\n\n截止时间：2026\/10\/19 00:30:00（北京时间）\n\n发布人/);
});
test('训练邮件的办理入口按收件人权限生成，普通催办沿用对应业务页', () => {
  assert.equal(notificationRecipientPath('SESSION', 'session-1', false), '/scoring');
  assert.equal(notificationRecipientPath('SESSION', 'session-1', false, '/my-attendance'), '/my-attendance');
  assert.equal(notificationRecipientPath('SESSION', 'session-1', true), '/attendance?sessionId=session-1');
  assert.equal(notificationRecipientPath('LEAVE', 'leave-1'), '/leaves');
  assert.equal(notificationRecipientPath('UNIFORM_REQUEST', 'borrow-1'), '/asset-borrow');
  assert.equal(notificationRecipientPath(null, null), '/');
});
