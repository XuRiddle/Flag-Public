import crimsonTopHat from './assets/winter-snowmen/crimson-top-hat.webp';
import crimsonKnit from './assets/winter-snowmen/crimson-knit.webp';
import dawnBobble from './assets/winter-snowmen/dawn-bobble.webp';
import dawnEarflaps from './assets/winter-snowmen/dawn-earflaps.webp';

export const winterSnowmen = {
  'crimson-documentary': [crimsonTopHat, crimsonKnit],
  'dawn-formation': [dawnBobble, dawnEarflaps],
} as const;

export type SnowmanVariant = 0 | 1;

// Select once when the page is set up so an ordinary update never moves a snowman.
export function selectSnowmanSlots<Slot extends string>(slots: readonly Slot[], count: 1 | 2 = 1) {
  const available = [...slots];
  const variants: SnowmanVariant[] = Math.random() < 0.5 ? [0, 1] : [1, 0];
  const selection: Partial<Record<Slot, SnowmanVariant>> = {};
  for (const variant of variants.slice(0, Math.min(count, available.length))) {
    const [slot] = available.splice(Math.floor(Math.random() * available.length), 1);
    selection[slot] = variant;
  }
  return selection;
}
