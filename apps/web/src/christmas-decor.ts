import { computed, readonly, shallowRef } from 'vue';

type Festival = 'christmas' | 'spring-festival';
interface DecorProfile {
  headerEnabled: boolean;
  footerEnabled: boolean;
  overlayEnabled: boolean;
  snowmenEnabled: boolean;
  trimScale: number;
  density: number;
  speed: number;
  lightsEnabled: boolean;
}

/** The public endpoint may still return the legacy flat configuration. */
export interface ChristmasDecorSettings extends Omit<DecorProfile, 'snowmenEnabled'> {
  revision: number;
  festival?: Festival;
  snowmenEnabled?: boolean;
}

export interface DecorProfiles {
  revision: number;
  festival: Festival;
  profiles: Record<Festival, DecorProfile>;
}

export const CHRISTMAS_DECOR_RANGES = { trimScale: [70, 130], density: [10, 100], speed: [20, 200] } as const;
const switches = ['headerEnabled', 'footerEnabled', 'overlayEnabled', 'lightsEnabled'] as const;

const defaultProfile: DecorProfile = {
  headerEnabled: false, footerEnabled: false, overlayEnabled: false, snowmenEnabled: false,
  trimScale: 100, density: 45, speed: 70, lightsEnabled: true,
};
export const DEFAULT_CHRISTMAS_DECOR: Readonly<ChristmasDecorSettings> = Object.freeze({
  revision: 0, festival: 'christmas', ...defaultProfile,
});
export const DEFAULT_DECOR_PROFILES: Readonly<DecorProfiles> = Object.freeze({
  revision: 0, festival: 'christmas',
  profiles: { christmas: { ...defaultProfile }, 'spring-festival': { ...defaultProfile } },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
}
function isFestival(value: unknown): value is Festival {
  return value === 'christmas' || value === 'spring-festival';
}

function parseControls(input: Record<string, unknown>) {
  if (![...switches, ...Object.keys(CHRISTMAS_DECOR_RANGES)].every(key => Object.hasOwn(input, key))) return;
  if (switches.some(key => typeof input[key] !== 'boolean')) return;
  for (const [key, [min, max]] of Object.entries(CHRISTMAS_DECOR_RANGES)) {
    const next = input[key];
    if (typeof next !== 'number' || !Number.isInteger(next) || next < min || next > max) return;
  }
  return {
    headerEnabled: input.headerEnabled as boolean,
    footerEnabled: input.footerEnabled as boolean,
    overlayEnabled: input.overlayEnabled as boolean,
    lightsEnabled: input.lightsEnabled as boolean,
    trimScale: input.trimScale as number,
    density: input.density as number,
    speed: input.speed as number,
  };
}

export function parseChristmasDecor(input: unknown): ChristmasDecorSettings | undefined {
  if (!isRecord(input) || !Object.hasOwn(input, 'revision') || !isRevision(input.revision)) return;
  if (Object.hasOwn(input, 'festival') && !isFestival(input.festival)) return;
  if (Object.hasOwn(input, 'snowmenEnabled') && typeof input.snowmenEnabled !== 'boolean') return;
  const controls = parseControls(input);
  if (!controls) return;
  return {
    revision: input.revision, ...controls,
    ...(isFestival(input.festival) ? { festival: input.festival } : {}),
    ...(typeof input.snowmenEnabled === 'boolean' ? { snowmenEnabled: input.snowmenEnabled } : {}),
  };
}

function parseProfile(value: unknown): DecorProfile | undefined {
  if (!isRecord(value) || typeof value.snowmenEnabled !== 'boolean') return;
  const controls = parseControls(value);
  if (controls) return { ...controls, snowmenEnabled: value.snowmenEnabled };
}

export function parseDecorProfiles(input: unknown): DecorProfiles | undefined {
  if (!isRecord(input) || !isRevision(input.revision) || !isFestival(input.festival) || !isRecord(input.profiles)) return;
  const christmas = parseProfile(input.profiles.christmas);
  const spring = parseProfile(input.profiles['spring-festival']);
  if (!christmas || !spring) return;
  return { revision: input.revision, festival: input.festival, profiles: { christmas, 'spring-festival': spring } };
}

export function publishDecorProfiles({ revision, festival, profiles }: DecorProfiles): void {
  publishChristmasDecor({ revision, festival, ...profiles[festival] });
}

const state = shallowRef<ChristmasDecorSettings>({ ...DEFAULT_CHRISTMAS_DECOR });
export const christmasDecor = readonly(state);
export const springOverlayActive = computed(() => state.value.festival === 'spring-festival' && state.value.overlayEnabled);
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
