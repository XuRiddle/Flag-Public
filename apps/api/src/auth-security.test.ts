import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCOUNT_LOCK_MS,
  FAILED_LOGIN_WINDOW_MS,
  newPasswordPolicyError,
  nextFailedLoginState,
} from './auth-security';

test('新密码必须包含字母和数字，并拒绝常见密码及完整学号', () => {
  assert.match(newPasswordPolicyError('abcdefgh', '9900000001') ?? '', /字母和数字/);
  assert.match(newPasswordPolicyError('DemoOnly-1234', '9900000001') ?? '', /过于常见/);
  assert.match(newPasswordPolicyError('Ab9900000001', '9900000001') ?? '', /完整账号或学号/);
  assert.equal(newPasswordPolicyError('SafePass@000001', '9900000001'), null);
});

test('15 分钟内第 5 次登录失败会锁定账号 15 分钟', () => {
  const now = new Date('2026-08-05T12:00:00.000Z');
  const state = nextFailedLoginState(4, new Date(now.getTime() - 60_000), now);
  assert.equal(state.attempts, 5);
  assert.equal(state.lockedUntil?.getTime(), now.getTime() + ACCOUNT_LOCK_MS);
});

test('超过统计窗口后再次输错会重新从 1 次计算', () => {
  const now = new Date('2026-08-05T12:00:00.000Z');
  const state = nextFailedLoginState(
    4,
    new Date(now.getTime() - FAILED_LOGIN_WINDOW_MS - 1),
    now,
  );
  assert.equal(state.attempts, 1);
  assert.equal(state.lockedUntil, null);
});
