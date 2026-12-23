import { computed, reactive } from 'vue';
import { formatChineseDatesInMessage } from './date-display';
import { createColorModeController, type ResolvedColorMode, type SolarAppearance } from './color-mode';
import type { UiColorMode, UiFontSize, UiTheme, User } from './types';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';
const tokenKey = 'flag-guard-token';
const userKey = 'flag-guard-user';
const themeKey = 'flag-guard-ui-theme';
const colorModeKey = 'flag-guard-ui-color-mode';
const resolvedColorModeKey = 'flag-guard-ui-color-mode-resolved';
const tabStorage = new Map<string, string | null>();

function readStoredValue(key: string) {
  const fallback = tabStorage.get(key);
  if (fallback !== undefined) return fallback;
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function writeStoredValue(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    tabStorage.delete(key);
  } catch {
    // Keep the latest value in this tab, including a failed removal on logout.
    tabStorage.set(key, value);
  }
}

export const DEFAULT_UI_THEME: UiTheme = 'crimson-documentary';

export function isUiTheme(value: unknown): value is UiTheme {
  return value === 'crimson-documentary' || value === 'dawn-formation' || value === 'minimal';
}

export function isUiColorMode(value: unknown): value is UiColorMode {
  return value === 'light' || value === 'dark' || value === 'auto' || value === 'system';
}

export const fontSizeOptions = [
  { value: 'small', label: '小' },
  { value: 'smaller', label: '较小' },
  { value: 'default', label: '默认' },
  { value: 'larger', label: '较大' },
  { value: 'large', label: '大' },
] as const;

function resolveFontSize(value: unknown): UiFontSize {
  return fontSizeOptions.find(option => option.value === value)?.value ?? 'default';
}

function storedUser(): User | null {
  try {
    const value = readStoredValue(userKey);
    return value ? (JSON.parse(value) as User) : null;
  } catch {
    return null;
  }
}

function storedTheme(): UiTheme {
  const value = readStoredValue(themeKey);
  return isUiTheme(value) ? value : DEFAULT_UI_THEME;
}

const initialUser = storedUser();
export const session = reactive<{ user: User | null }>({ user: initialUser });
const storedMode = readStoredValue(colorModeKey);
export const appearance = reactive({
  theme: isUiTheme(initialUser?.uiTheme) ? initialUser.uiTheme : storedTheme(),
  fontSize: resolveFontSize(initialUser?.uiFontSize),
  colorModePreference: isUiColorMode(initialUser?.uiColorMode) ? initialUser.uiColorMode : isUiColorMode(storedMode) ? storedMode : 'light' as UiColorMode,
  colorMode: 'light' as ResolvedColorMode,
  solarAppearance: null as SolarAppearance | null,
  saving: false,
});
export const isObserver = computed(() => session.user?.role === 'observer');
export const appState = reactive<{ currentSemesterName: string }>({ currentSemesterName: '' });
let appearanceRevision = 0;

export function currentUiTheme(): UiTheme {
  return appearance.theme;
}

export function applyUiTheme(theme: UiTheme = currentUiTheme()) {
  writeStoredValue(themeKey, theme);
  appearance.theme = theme;
  document.documentElement.dataset.theme = theme;
}

const colorModeController = createColorModeController((mode, solar) => {
  appearance.colorMode = mode;
  appearance.solarAppearance = solar;
  if (document.documentElement.dataset.colorMode !== mode) {
    document.documentElement.dataset.colorMode = mode;
    document.documentElement.style.colorScheme = mode;
  }
  if (readStoredValue(resolvedColorModeKey) !== mode) writeStoredValue(resolvedColorModeKey, mode);
});

export function currentUiColorMode(): UiColorMode { return appearance.colorModePreference; }
export function applyUiColorMode(mode: UiColorMode) {
  appearance.colorModePreference = mode;
  writeStoredValue(colorModeKey, mode);
  colorModeController.setMode(mode);
}
export const requestUiColorModeLocation = colorModeController.requestLocation;
function applyUiFontSize(size: UiFontSize) {
  appearance.fontSize = size;
  document.documentElement.dataset.fontSize = size;
}

function applyUserAppearance(user: User) {
  applyUiTheme(isUiTheme(user.uiTheme) ? user.uiTheme : DEFAULT_UI_THEME);
  applyUiColorMode(isUiColorMode(user.uiColorMode) ? user.uiColorMode : 'light');
  applyUiFontSize(resolveFontSize(user.uiFontSize));
}
applyUiTheme();
applyUiColorMode(appearance.colorModePreference);
applyUiFontSize(appearance.fontSize);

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

async function request(path: string, options: RequestInit): Promise<Response> {
  const token = authToken();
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
    if (response.status === 401 && authToken() === token) logout();
    throw new ApiError(formatChineseDatesInMessage(message), response.status);
  }
  return response;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await request(path, options);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function apiBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  return (await request(path, options)).blob();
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
  writeStoredValue(tokenKey, result.accessToken);
  writeStoredValue(userKey, JSON.stringify(user));
  session.user = user;
  applyUserAppearance(user);
  return { ...result, user };
}

export async function refreshSession() {
  const requestToken = authToken();
  if (!requestToken) return null;
  const revision = appearanceRevision;
  const result = await api<{ user: User }>('/auth/me');
  if (authToken() !== requestToken) return session.user;
  const keepAppearance = appearance.saving || revision !== appearanceRevision;
  session.user = keepAppearance && session.user?.id === result.user.id
    ? { ...result.user, uiTheme: session.user.uiTheme, uiColorMode: session.user.uiColorMode, uiFontSize: session.user.uiFontSize }
    : result.user;
  writeStoredValue(userKey, JSON.stringify(session.user));
  if (!keepAppearance) applyUserAppearance(session.user);
  return session.user;
}

export async function updateUiThemePreference(uiTheme: UiTheme) {
  return updateAppearancePreference({ uiTheme });
}

export async function updateAppearancePreference(change: Pick<User, 'uiTheme' | 'uiColorMode' | 'uiFontSize'>) {
  if (appearance.saving) throw new Error('外观正在保存，请稍后再试');
  const previous = { theme: currentUiTheme(), colorMode: currentUiColorMode(), fontSize: appearance.fontSize };
  const userId = session.user?.id;
  appearanceRevision++;
  appearance.saving = true;
  try {
    if (change.uiTheme) applyUiTheme(change.uiTheme);
    if (change.uiColorMode) applyUiColorMode(change.uiColorMode);
    if (change.uiFontSize) applyUiFontSize(change.uiFontSize);
    // Before login, only remember this browser's appearance; the account wins after login.
    if (!userId) return { message: '本机外观已更新', uiTheme: currentUiTheme(), uiColorMode: currentUiColorMode(), uiFontSize: appearance.fontSize };
    const result = await api<{ message: string; uiTheme: UiTheme; uiColorMode: UiColorMode; uiFontSize?: UiFontSize }>('/auth/preferences', {
      method: 'PATCH', body: JSON.stringify(change),
    });
    if (session.user?.id === userId) {
      session.user = {
        ...session.user, uiTheme: result.uiTheme, uiColorMode: result.uiColorMode,
        uiFontSize: resolveFontSize(result.uiFontSize ?? appearance.fontSize),
      };
      writeStoredValue(userKey, JSON.stringify(session.user));
      applyUserAppearance(session.user);
    }
    return result;
  } catch (reason) {
    if (session.user?.id === userId || !session.user) {
      applyUiTheme(previous.theme);
      applyUiColorMode(previous.colorMode);
      applyUiFontSize(previous.fontSize);
    }
    throw reason;
  } finally { appearance.saving = false; }
}

export function markPasswordChanged(accessToken?: string) {
  if (!session.user) return;
  if (accessToken) writeStoredValue(tokenKey, accessToken);
  session.user = { ...session.user, mustChangePassword: false };
  writeStoredValue(userKey, JSON.stringify(session.user));
}

export function logout() {
  writeStoredValue(tokenKey, null);
  writeStoredValue(userKey, null);
  session.user = null;
}

export function hasToken() {
  return Boolean(authToken());
}

export function downloadUrl(path: string) {
  return `${API_BASE}${path}`;
}

export function authToken() {
  return readStoredValue(tokenKey);
}
