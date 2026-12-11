import { readonly, shallowRef } from 'vue';

export interface ChristmasDecorSettings {
  revision: number;
  headerEnabled: boolean;
  footerEnabled: boolean;
  overlayEnabled: boolean;
  snowmenEnabled?: boolean;
  trimScale: number;
  density: number;
  speed: number;
  lightsEnabled: boolean;
}

export const CHRISTMAS_DECOR_RANGES = { trimScale: [70, 130], density: [10, 100], speed: [20, 200] } as const;
const switches = ['headerEnabled', 'footerEnabled', 'overlayEnabled', 'lightsEnabled'] as const;

export const DEFAULT_CHRISTMAS_DECOR: Readonly<ChristmasDecorSettings> = Object.freeze({
  revision: 0, headerEnabled: false, footerEnabled: false, overlayEnabled: false, snowmenEnabled: false,
  trimScale: 100, density: 45, speed: 70, lightsEnabled: true,
});

export function parseChristmasDecor(value: unknown): ChristmasDecorSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (!['revision', ...switches, ...Object.keys(CHRISTMAS_DECOR_RANGES)].every(key => Object.hasOwn(input, key))) return;
  if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 2147483647) return;
  if (switches.some(key => typeof input[key] !== 'boolean')) return;
  if (Object.hasOwn(input, 'snowmenEnabled') && typeof input.snowmenEnabled !== 'boolean') return;
  for (const [key, [min, max]] of Object.entries(CHRISTMAS_DECOR_RANGES)) {
    const next = input[key];
    if (typeof next !== 'number' || !Number.isInteger(next) || next < min || next > max) return;
  }
  return {
    revision: input.revision,
    headerEnabled: input.headerEnabled as boolean,
    footerEnabled: input.footerEnabled as boolean,
    overlayEnabled: input.overlayEnabled as boolean,
    ...(typeof input.snowmenEnabled === 'boolean' ? { snowmenEnabled: input.snowmenEnabled } : {}),
    lightsEnabled: input.lightsEnabled as boolean,
    trimScale: input.trimScale as number,
    density: input.density as number,
    speed: input.speed as number,
  };
}

const state = shallowRef<ChristmasDecorSettings>({ ...DEFAULT_CHRISTMAS_DECOR });
export const christmasDecor = readonly(state);
const signalKey = 'flag-christmas-decor-refresh';
let publication = 0;

/** A confirmed developer save appears immediately in this tab. Other tabs re-read the public setting. */
export function publishChristmasDecor(value: unknown): void {
  const next = parseChristmasDecor(value);
  if (!next) return;
  publication++;
  state.value = next;
  try { window.localStorage.setItem(signalKey, String(next.revision)); } catch { /* Polling still works. */ }
}

/** Started once at the application root, shared by public and authenticated pages. */
export function monitorChristmasDecor(): () => void {
  let request: AbortController | undefined;
  let disposed = false;
  let refreshAgain = false;
  const api = import.meta.env.VITE_API_BASE_URL || '/api';

  async function refresh() {
    if (disposed || document.hidden) return;
    if (request) { refreshAgain = true; return; }
    refreshAgain = false;
    const controller = new AbortController();
    const observedPublication = publication;
    request = controller;
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${api}/public/christmas-decor`, {
        cache: 'no-store', credentials: 'omit', signal: controller.signal,
      });
      if (!response.ok) return;
      const next = parseChristmasDecor(await response.json());
      // An earlier response cannot undo a save that finished while it was in flight.
      if (next && !disposed && !controller.signal.aborted && publication === observedPublication) state.value = next;
    } catch {
      // An unavailable decoration endpoint must never interrupt normal app use.
    } finally {
      window.clearTimeout(timer);
      request = undefined;
      if (refreshAgain && !disposed) void refresh();
    }
  }

  function visibility() {
    if (document.hidden) request?.abort();
    else void refresh();
  }
  function storage(event: StorageEvent) {
    if (event.key === signalKey) void refresh();
  }

  const poll = window.setInterval(refresh, 30_000);
  window.addEventListener('storage', storage);
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', visibility);
  void refresh();
  return () => {
    disposed = true;
    request?.abort();
    window.clearInterval(poll);
    window.removeEventListener('storage', storage);
    window.removeEventListener('pageshow', refresh);
    document.removeEventListener('visibilitychange', visibility);
  };
}
