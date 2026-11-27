export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const ACCOUNT_LOCK_MS = 15 * 60 * 1000;
export const DUMMY_PASSWORD_HASH = '$2b$12$pnDKtPa68K8fZOON/1xTzuZWKjj2LSTeuaD2KzE.Qfa33s3VOTY3G';

const commonPasswords = new Set([
  '12345678', '123456789', 'password', 'password1', 'qwerty123', 'admin123', 'demoonly-1234',
]);

export function newPasswordPolicyError(password: string, username: string) {
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return '新密码至少需要同时包含字母和数字';
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return '新密码过长，请控制在 72 个英文字符以内';
  }
  if (commonPasswords.has(password.toLowerCase())) {
    return '新密码过于常见，请更换更安全的密码';
  }
  if (username.length >= 6 && password.toLowerCase().includes(username.toLowerCase())) {
    return '新密码不能包含完整账号或学号';
  }
  return null;
}

export function nextFailedLoginState(
  previousAttempts: number,
  lastFailedAt: Date | null,
  now: Date,
) {
  const withinWindow = Boolean(
    lastFailedAt && now.getTime() - lastFailedAt.getTime() <= FAILED_LOGIN_WINDOW_MS,
  );
  const attempts = withinWindow ? previousAttempts + 1 : 1;
  return {
    attempts,
    lockedUntil: attempts >= MAX_FAILED_LOGIN_ATTEMPTS
      ? new Date(now.getTime() + ACCOUNT_LOCK_MS)
      : null,
  };
}
