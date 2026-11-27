import { newPasswordPolicyError } from './auth-security';

type Environment = NodeJS.ProcessEnv;

export const DEMO_USERNAMES = [
  'member001', 'leader001', 'admin001', 'reserve001', 'captain001', 'saber001',
  'logistics001', 'logisticslead001', 'publicity001', 'command001', 'visitor001', 'developer001',
];

export function databaseInitMode(env: Environment = process.env): 'demo' | 'production' {
  const mode = env.DATABASE_INIT_MODE ?? (env.NODE_ENV === 'production' ? 'production' : 'demo');
  if (mode !== 'demo' && mode !== 'production') {
    throw new Error('DATABASE_INIT_MODE must be demo or production');
  }
  return mode;
}

export function jwtSecret(env: Environment = process.env): string {
  const secret = env.JWT_SECRET ?? 'flag-guard-local-development-secret';
  if (databaseInitMode(env) === 'production' &&
      (secret.length < 48 || /replace|change.me|development/i.test(secret))) {
    throw new Error('Production JWT_SECRET must be a newly generated secret of at least 48 characters');
  }
  return secret;
}

export function trustedProxyHops(env: Environment = process.env): number {
  const value = env.TRUST_PROXY_HOPS ?? '0';
  if (value !== '0' && value !== '1') {
    throw new Error('TRUST_PROXY_HOPS must be 0 (direct) or 1 (one private reverse proxy)');
  }
  return Number(value);
}

export function validateDeploymentEnvironment(env: Environment = process.env) {
  jwtSecret(env);
  trustedProxyHops(env);
  if (databaseInitMode(env) !== 'production') return;
  let database: URL;
  try { database = new URL(env.DATABASE_URL ?? ''); } catch {
    throw new Error('Production DATABASE_URL is required');
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      decodeURIComponent(database.password).length < 24) {
    throw new Error('Production DATABASE_URL requires a new database password of at least 24 characters');
  }
  const origins = (env.WEB_ORIGIN ?? '').split(',');
  if (!origins.every((origin) => {
    try { const url = new URL(origin); return ['http:', 'https:'].includes(url.protocol) && url.origin === origin; }
    catch { return false; }
  })) throw new Error('Production WEB_ORIGIN must contain explicit HTTP(S) origins without a trailing slash');
}

export function bootstrapAdminConfig(env: Environment = process.env) {
  const username = env.BOOTSTRAP_ADMIN_USERNAME ?? '';
  const password = env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  const displayName = env.BOOTSTRAP_ADMIN_NAME?.trim() ?? '';
  if (!/^[A-Za-z0-9_.-]{6,50}$/.test(username) || DEMO_USERNAMES.includes(username.toLowerCase())) {
    throw new Error('BOOTSTRAP_ADMIN_USERNAME must be 6-50 account characters and cannot be a demo username');
  }
  if (password.length < 16 || newPasswordPolicyError(password, username)) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be a strong password of 16-72 bytes with letters and digits');
  }
  if (!displayName || displayName.length > 80) throw new Error('BOOTSTRAP_ADMIN_NAME is required (1-80 characters)');
  const semesterName = env.BOOTSTRAP_SEMESTER_NAME?.trim() ?? '';
  const startsOn = env.BOOTSTRAP_SEMESTER_START ?? '';
  const endsOn = env.BOOTSTRAP_SEMESTER_END ?? '';
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!semesterName || semesterName.length > 80 || !validDate(startsOn) || !validDate(endsOn) || endsOn < startsOn) {
    throw new Error('Set a valid BOOTSTRAP_SEMESTER_NAME, START and END before initializing an empty database');
  }
  return { username, password, displayName, semesterName, startsOn, endsOn };
}
