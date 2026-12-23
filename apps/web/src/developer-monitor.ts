export interface MonitorSettings {
  intervalSeconds: number;
  slowMs: number;
  timeoutMs: number;
  revision: number;
}

export interface ServiceOverview {
  service: string;
  status: string;
  serverTime: string;
  migrations: { count: number; latest: string };
  semester: { name: string; status: string } | null;
  upcomingSessions: number;
  capabilityCount: number;
  runtime: { mode: 'production' | 'demo'; node: string; uptimeSeconds: number; rss: number; heapUsed: number };
  database: { major: number; bytes: number; standby: boolean; queryMs: number; connections: number; idle: number; waiting: number };
  attendance: { open: number; closed: number; dueClose: number; dueSeal: number };
  mail: { enabled: boolean; scheduled: number; queued: number; sending: number; todayExceptions: number;
    todayAttempts: number; dailyLimit: number; intervalMs: number };
  monitor: MonitorSettings;
}

export const intervals = [0, 30, 60, 300, 900];
export const timeouts = [3000, 5000, 8000, 10000, 15000];
export const intervalLabel = (seconds: number) => seconds === 0 ? '仅手动' : seconds < 60 ? `每 ${seconds} 秒` : `每 ${seconds / 60} 分钟`;

export function validateMonitor(value: MonitorSettings) {
  if (!intervals.includes(value.intervalSeconds) || !timeouts.includes(value.timeoutMs)) return '请选择检查间隔和超时时间。';
  if (!Number.isInteger(value.slowMs) || value.slowMs < 100 || value.slowMs > 10000) return '慢响应阈值应为 100 到 10000 之间的整数毫秒。';
  if (value.slowMs >= value.timeoutMs) return '慢响应阈值应小于检查超时时间。';
  return '';
}

export function settingsChanges(old: MonitorSettings, next: MonitorSettings) {
  return [
    { label: '自动检查', before: intervalLabel(old.intervalSeconds), after: intervalLabel(next.intervalSeconds) },
    { label: '慢响应阈值', before: old.slowMs + ' ms', after: next.slowMs + ' ms' },
    { label: '检查超时', before: old.timeoutMs / 1000 + ' 秒', after: next.timeoutMs / 1000 + ' 秒' },
  ].filter(item => item.before !== item.after);
}

export function formatUptime(seconds: number) {
  const minutes = Math.floor(seconds / 60) % 60;
  const hours = Math.floor(seconds / 3600);
  if (hours >= 24) return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分钟`;
  return minutes ? `${minutes} 分钟` : '不足 1 分钟';
}

export function formatBytes(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

// Browser-only, fixed same-origin reads. Do not forward the session or follow redirects.
const probes = [
  { name: '服务健康', path: '/api/health', valid: (v: Record<string, unknown>) => v.status === 'ok' && v.service === 'flag-guard-api' },
  { name: '登录页配置', path: '/api/public/login-appearance', valid: (v: Record<string, unknown>) => Number.isInteger(v.revision) },
  { name: '组织目录', path: '/api/public/organization-catalog', valid: (v: Record<string, unknown>) => Array.isArray(v.positions) && Array.isArray(v.departments) },
];

export interface CheckResult {
  name: string;
  path: string;
  ms: number;
  status?: number;
  state: '正常' | '响应慢' | '请求失败' | '返回异常' | '超时' | '连接失败';
}

export async function checkPublicApis(settings: MonitorSettings, signal: AbortSignal): Promise<CheckResult[]> {
  return Promise.all(probes.map(async ({ name, path, valid }): Promise<CheckResult> => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, settings.timeoutMs);
    const start = performance.now();
    let status: number | undefined;
    let state: CheckResult['state'];
    try {
      if (signal.aborted) cancel();
      const response = await fetch(new URL(path, window.location.origin), {
        cache: 'no-store', credentials: 'omit', redirect: 'error', mode: 'same-origin', signal: controller.signal,
      });
      status = response.status;
      if (!response.ok) state = '请求失败';
      else {
        const value = await response.json();
        state = value && valid(value) ? (performance.now() - start >= settings.slowMs ? '响应慢' : '正常') : '返回异常';
      }
    } catch {
      state = controller.signal.aborted ? '超时' : status ? '返回异常' : '连接失败';
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
    return { name, path, ms: Math.round(performance.now() - start), status, state };
  }));
}
