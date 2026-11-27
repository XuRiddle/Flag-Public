import { isEmail } from 'class-validator';

export const REMINDER_SOURCES = ['LEAVE', 'UNIFORM_REQUEST', 'RETURN_REQUEST', 'LOAN', 'SESSION'] as const;
export type ReminderSource = typeof REMINDER_SOURCES[number];
export const REMINDER_COOLDOWN_HOURS = 24;
export const sourceLabels: Record<ReminderSource, string> = {
  LEAVE: '请假审批', UNIFORM_REQUEST: '物资借用审批与出库', RETURN_REQUEST: '归还审批与入库', LOAN: '物资归还', SESSION: '训练与任务提醒',
};
export const sourceLinks: Record<ReminderSource, string> = {
  LEAVE: '/leaves', UNIFORM_REQUEST: '/asset-borrow', RETURN_REQUEST: '/asset-return', LOAN: '/asset-return', SESSION: '/attendance',
};
export function usableEmail(value: string | null | undefined): string | null {
  const email = value?.trim();
  return email && email.length <= 120 && !/[\r\n]/.test(email) && isEmail(email) ? email : null;
}
export function maskEmail(value: string | null | undefined): string | null {
  const email = usableEmail(value);
  if (!email) return null;
  const [local, domain] = email.split('@');
  return `${local.slice(0, 2)}***@${domain}`;
}

// Only an explicit SMTP rejection proves that DATA was not accepted. Network
// loss after DATA can mean delivery happened, so it must not trigger blind retries.
export function classifyMailError(error: unknown): { status: 'FAILED' | 'UNKNOWN'; reason: string; retry: boolean } {
  const value = error as { code?: string; responseCode?: number; command?: string };
  if (value.code === 'EAUTH' || value.responseCode === 535) return { status: 'FAILED', reason: 'SMTP_AUTH', retry: false };
  if (value.responseCode && value.responseCode >= 400) return {
    status: 'FAILED', reason: value.responseCode < 500 ? 'SMTP_TEMPORARY' : 'SMTP_REJECTED', retry: value.responseCode < 500,
  };
  // Nodemailer also labels a socket closing AFTER DATA as command=CONN.
  // The command label alone therefore cannot establish a safe retry point.
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EDNS'].includes(value.code ?? '')) {
    return { status: 'FAILED', reason: 'SMTP_CONNECTION', retry: true };
  }
  return { status: 'UNKNOWN', reason: 'SMTP_UNCERTAIN', retry: false };
}

export function notificationMailConfig(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.MAIL_ENABLED === 'true';
  if (env.MAIL_ENABLED && !['true', 'false'].includes(env.MAIL_ENABLED)) throw new Error('MAIL_ENABLED must be true or false');
  const test = env.NODE_ENV === 'test' && env.MAIL_TEST_INSECURE === 'true' && env.MAIL_HOST === '127.0.0.1';
  if (env.MAIL_TEST_INSECURE === 'true' && !test) throw new Error('Insecure SMTP is restricted to loopback integration tests');
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
    return value;
  };
  const port = integer('MAIL_PORT', 465, 1, 65535);
  const from = usableEmail(env.MAIL_USER);
  const publicUrl = env.MAIL_PUBLIC_URL ?? env.WEB_ORIGIN?.split(',')[0] ?? 'http://localhost:5173';
  let url: URL;
  try { url = new URL(publicUrl); } catch { throw new Error('Invalid MAIL_PUBLIC_URL'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.origin !== publicUrl) {
    throw new Error('MAIL_PUBLIC_URL must be an HTTP(S) origin without a trailing slash');
  }
  if (enabled && (!from || !env.MAIL_AUTH_CODE || (!test && ![465, 587].includes(port)))) {
    throw new Error('Enabled mail requires MAIL_USER, MAIL_AUTH_CODE and TLS port 465 or 587');
  }
  return {
    enabled, test, host: env.MAIL_HOST ?? 'smtp.qq.com', port, from: from ?? '',
    password: env.MAIL_AUTH_CODE ?? '', publicUrl,
    dailyLimit: integer('MAIL_DAILY_LIMIT', 100, 1, 5000),
    intervalMs: integer('MAIL_INTERVAL_MS', 6000, test ? 50 : 1000, 3600000),
  };
}
