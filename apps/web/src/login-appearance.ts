export type CrimsonLoginStyle = 'trio-reveal' | 'ribbon-orbit';
export type DawnLoginStyle = 'group-static';

export interface LoginAppearanceSettings {
  revision: number;
  crimsonStyle: CrimsonLoginStyle;
  dawnStyle: DawnLoginStyle;
  miniPosterMotionEnabled?: boolean;
}

// Revision 0 is a local read fallback, never a revision that can be saved.
export const DEFAULT_LOGIN_APPEARANCE: Readonly<LoginAppearanceSettings> = Object.freeze({
  revision: 0,
  crimsonStyle: 'ribbon-orbit',
  dawnStyle: 'group-static',
  miniPosterMotionEnabled: true,
});

export function parseLoginAppearance(value: unknown): LoginAppearanceSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  if (!['revision', 'crimsonStyle', 'dawnStyle'].every(key => Object.hasOwn(fields, key))) return undefined;
  const { revision, crimsonStyle, dawnStyle } = fields;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return undefined;
  if (crimsonStyle !== 'trio-reveal' && crimsonStyle !== 'ribbon-orbit') return undefined;
  if (dawnStyle !== 'group-static') return undefined;
  if (Object.hasOwn(fields, 'miniPosterMotionEnabled')) {
    const { miniPosterMotionEnabled } = fields;
    if (typeof miniPosterMotionEnabled !== 'boolean') return undefined;
    return { revision, crimsonStyle, dawnStyle, miniPosterMotionEnabled };
  }
  return { revision, crimsonStyle, dawnStyle };
}
