export type SeasonalEffect = 'snow' | 'ginkgo' | 'maple';

export interface SeasonalEffectSettings {
  revision: number;
  enabled: boolean;
  effect: SeasonalEffect;
  density: number;
  speed: number;
  size: number;
  opacity: number;
  wind: number;
}

// An unavailable public setting starts with no decoration; revision 0 is local only.
export const DEFAULT_SEASONAL_EFFECTS: Readonly<SeasonalEffectSettings> = Object.freeze({
  revision: 0, enabled: false, effect: 'snow', density: 45, speed: 70,
  size: 100, opacity: 65, wind: 10,
});

const ranges = { density: [10, 100], speed: [20, 200], size: [50, 180], opacity: [10, 100], wind: [-100, 100] } as const;
export function parseSeasonalEffects(value: unknown): SeasonalEffectSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (!['revision', 'enabled', 'effect', ...Object.keys(ranges)].every(key => Object.hasOwn(input, key))) return undefined;
  if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 2147483647) return undefined;
  if (typeof input.enabled !== 'boolean' || typeof input.effect !== 'string' || !['snow', 'ginkgo', 'maple'].includes(input.effect)) return undefined;
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const n = input[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return undefined;
  }
  return {
    revision: input.revision, enabled: input.enabled, effect: input.effect as SeasonalEffect,
    density: input.density as number, speed: input.speed as number, size: input.size as number,
    opacity: input.opacity as number, wind: input.wind as number,
  };
}

const changeEvent = 'flag:seasonal-effects-changed';
const signalKey = 'flag-seasonal-effects-signal';

/** Broadcast only confirmed server settings. This is visual data, never account data. */
export function publishSeasonalEffects(value: SeasonalEffectSettings): void {
  const settings = parseSeasonalEffects(value);
  if (!settings || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(changeEvent, { detail: settings }));
  try { window.localStorage.setItem(signalKey, JSON.stringify(settings)); } catch { /* Other browsers still refresh from the server. */ }
}

export function subscribeSeasonalEffects(listener: (settings: SeasonalEffectSettings) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const receive = (event: Event) => {
    const settings = parseSeasonalEffects((event as CustomEvent<unknown>).detail);
    if (settings) listener(settings);
  };
  const storage = (event: StorageEvent) => {
    if (event.key !== signalKey || !event.newValue) return;
    try {
      const settings = parseSeasonalEffects(JSON.parse(event.newValue));
      if (settings) listener(settings);
    } catch { /* Ignore malformed local signals; the public endpoint remains authoritative. */ }
  };
  window.addEventListener(changeEvent, receive);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(changeEvent, receive); window.removeEventListener('storage', storage); };
}
