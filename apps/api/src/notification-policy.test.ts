import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMailError, maskEmail, notificationMailConfig, usableEmail } from './notification-policy';

test('邮件地址过滤与脱敏不接受换行、无效地址或超长地址', () => {
  assert.equal(usableEmail(' member@example.com '), 'member@example.com');
  assert.equal(maskEmail('member@example.com'), 'me***@example.com');
  for (const email of ['invalid', 'member@example.com\r\nBcc:x@example.com', `${'x'.repeat(121)}@example.com`]) assert.equal(usableEmail(email), null);
});
test('只有明确拒绝和明确连接前错误可以重试，CONN 标签本身不能证明尚未发送 DATA', () => {
  assert.deepEqual(classifyMailError({ responseCode: 451, command: 'DATA' }), { status: 'FAILED', reason: 'SMTP_TEMPORARY', retry: true });
  assert.equal(classifyMailError({ responseCode: 550, command: 'RCPT TO' }).retry, false);
  assert.equal(classifyMailError({ code: 'EAUTH' }).reason, 'SMTP_AUTH');
  assert.equal(classifyMailError({ code: 'EDNS' }).retry, true);
  assert.deepEqual(classifyMailError({ code: 'ECONNECTION', command: 'CONN' }), { status: 'UNKNOWN', reason: 'SMTP_UNCERTAIN', retry: false });
  assert.equal(classifyMailError({ code: 'ETIMEDOUT', command: 'CONN' }).status, 'UNKNOWN');
});
test('邮件默认关闭，真实 SMTP 强制 TLS，测试明文传输只能用于本机回环', () => {
  assert.equal(notificationMailConfig({}).enabled, false);
  assert.throws(() => notificationMailConfig({ MAIL_ENABLED: 'true' }), /MAIL_AUTH_CODE/);
  const base = { MAIL_ENABLED: 'true', MAIL_USER: 'sender@example.com', MAIL_AUTH_CODE: 'unit-test-secret' };
  assert.throws(() => notificationMailConfig({ ...base, MAIL_USER: undefined }), /MAIL_USER/);
  assert.equal(notificationMailConfig(base).port, 465);
  assert.equal(notificationMailConfig({ ...base, MAIL_PORT: '587' }).port, 587);
  assert.throws(() => notificationMailConfig({ ...base, MAIL_PORT: '25' }), /TLS port/);
  assert.throws(() => notificationMailConfig({ ...base, NODE_ENV: 'production', MAIL_TEST_INSECURE: 'true', MAIL_HOST: '127.0.0.1' }), /loopback/);
  assert.throws(() => notificationMailConfig({ ...base, MAIL_PUBLIC_URL: 'https://user:secret@example.com' }), /HTTP/);
  assert.throws(() => notificationMailConfig({ ...base, MAIL_INTERVAL_MS: '0' }), /MAIL_INTERVAL_MS/);
  assert.equal(notificationMailConfig({ ...base, NODE_ENV: 'test', MAIL_TEST_INSECURE: 'true', MAIL_HOST: '127.0.0.1', MAIL_PORT: '45678', MAIL_INTERVAL_MS: '50' }).test, true);
});
