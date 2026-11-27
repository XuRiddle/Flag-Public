import { computed, reactive } from 'vue';
import { formatChineseDatesInMessage } from './date-display';
import type { UiColorMode, UiTheme, User } from './types';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';
const tokenKey = 'flag-guard-token';
const userKey = 'flag-guard-user';
const themeKey = 'flag-guard-ui-theme';
const colorModeKey = 'flag-guard-ui-color-mode';

export const DEFAULT_UI_THEME: UiTheme = 'crimson-documentary';

export function isUiTheme(value: unknown): value is UiTheme {
  return value === 'crimson-documentary' || value === 'dawn-formation' || value === 'minimal';
}

export function isUiColorMode(value: unknown): value is UiColorMode { return value === 'light' || value === 'dark'; }

function storedUser(): User | null {
  try {
    const value = localStorage.getItem(userKey);
    return value ? (JSON.parse(value) as User) : null;
  } catch {
    return null;
  }
}

function storedTheme(): UiTheme {
  const value = localStorage.getItem(themeKey);
  return isUiTheme(value) ? value : DEFAULT_UI_THEME;
}

const initialUser = storedUser();
export const session = reactive<{ user: User | null }>({ user: initialUser });
const storedMode = localStorage.getItem(colorModeKey);
export const appearance = reactive({
  theme: isUiTheme(initialUser?.uiTheme) ? initialUser.uiTheme : storedTheme(),
  colorMode: isUiColorMode(initialUser?.uiColorMode) ? initialUser.uiColorMode : isUiColorMode(storedMode) ? storedMode : 'light' as UiColorMode,
  saving: false,
});
export const isObserver = computed(() => session.user?.role === 'observer');
export const appState = reactive<{ currentSemesterName: string }>({ currentSemesterName: '' });
let appearanceRevision = 0;

export function currentUiTheme(): UiTheme {
  return appearance.theme;
}

export function applyUiTheme(theme: UiTheme = currentUiTheme()) {
  localStorage.setItem(themeKey, theme);
  appearance.theme = theme;
  document.documentElement.dataset.theme = theme;
}

export function currentUiColorMode(): UiColorMode { return appearance.colorMode; }
export function applyUiColorMode(mode: UiColorMode) {
  appearance.colorMode = mode;
  localStorage.setItem(colorModeKey, mode);
  document.documentElement.dataset.colorMode = mode;
  document.documentElement.style.colorScheme = mode;
}
function applyUserAppearance(user: User) {
  applyUiTheme(isUiTheme(user.uiTheme) ? user.uiTheme : DEFAULT_UI_THEME);
  applyUiColorMode(isUiColorMode(user.uiColorMode) ? user.uiColorMode : 'light');
}
applyUiTheme();
applyUiColorMode(appearance.colorMode);

export function hasCapability(capability: string) {
  return session.user?.capabilities?.includes(capability) ?? false;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(tokenKey);
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (!response.ok) {
    let message = '请求失败，请稍后重试';
    try {
      const body = (await response.json()) as { message?: string | string[] };
      message = Array.isArray(body.message) ? body.message.join('；') : body.message || message;
    } catch {
      // Keep the fallback message when the server does not return JSON.
    }
    if (response.status === 401 && localStorage.getItem(tokenKey) === token) logout();
    throw new ApiError(formatChineseDatesInMessage(message), response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function login(username: string, password: string) {
  const result = await api<{ accessToken: string; user: User; mustChangePassword: boolean }>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
  );
  const user = { ...result.user, mustChangePassword: result.mustChangePassword };
  localStorage.setItem(tokenKey, result.accessToken);
  localStorage.setItem(userKey, JSON.stringify(user));
  session.user = user;
  applyUserAppearance(user);
  return { ...result, user };
}

export async function refreshSession() {
  const requestToken = localStorage.getItem(tokenKey);
  if (!requestToken) return null;
  const revision = appearanceRevision;
  const result = await api<{ user: User }>('/auth/me');
  if (localStorage.getItem(tokenKey) !== requestToken) return session.user;
  const keepAppearance = appearance.saving || revision !== appearanceRevision;
  session.user = keepAppearance && session.user?.id === result.user.id
    ? { ...result.user, uiTheme: session.user.uiTheme, uiColorMode: session.user.uiColorMode } : result.user;
  localStorage.setItem(userKey, JSON.stringify(session.user));
  if (!keepAppearance) applyUserAppearance(session.user);
  return session.user;
}

export async function updateUiThemePreference(uiTheme: UiTheme) {
  return updateAppearancePreference({ uiTheme });
}

export async function updateAppearancePreference(change: { uiTheme?: UiTheme; uiColorMode?: UiColorMode }) {
  if (appearance.saving) throw new Error('外观正在保存，请稍后再试');
  const previous = { theme: currentUiTheme(), colorMode: currentUiColorMode() };
  const userId = session.user?.id;
  appearanceRevision++;
  appearance.saving = true;
  try {
    applyUiTheme(change.uiTheme ?? previous.theme);
    applyUiColorMode(change.uiColorMode ?? previous.colorMode);
    // Before login, only remember this browser's appearance; the account wins after login.
    if (!userId) return { message: '本机外观已更新', uiTheme: currentUiTheme(), uiColorMode: currentUiColorMode() };
    const result = await api<{ message: string; uiTheme: UiTheme; uiColorMode: UiColorMode }>('/auth/preferences', {
      method: 'PATCH', body: JSON.stringify(change),
    });
    if (session.user?.id === userId) {
      session.user = { ...session.user, uiTheme: result.uiTheme, uiColorMode: result.uiColorMode };
      localStorage.setItem(userKey, JSON.stringify(session.user));
      applyUserAppearance(session.user);
    }
    return result;
  } catch (reason) {
    if (session.user?.id === userId || !session.user) {
      applyUiTheme(previous.theme); applyUiColorMode(previous.colorMode);
    }
    throw reason;
  } finally { appearance.saving = false; }
}

export function markPasswordChanged(accessToken?: string) {
  if (!session.user) return;
  if (accessToken) localStorage.setItem(tokenKey, accessToken);
  session.user = { ...session.user, mustChangePassword: false };
  localStorage.setItem(userKey, JSON.stringify(session.user));
}

export function logout() {
  localStorage.removeItem(tokenKey);
  localStorage.removeItem(userKey);
  session.user = null;
}

export function hasToken() {
  return Boolean(localStorage.getItem(tokenKey));
}

export function downloadUrl(path: string) {
  return `${API_BASE}${path}`;
}

export function authToken() {
  return localStorage.getItem(tokenKey);
}
