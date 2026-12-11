<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { DEFAULT_SEASONAL_EFFECTS, parseSeasonalEffects, subscribeSeasonalEffects, type SeasonalEffectSettings } from '../seasonal-effects';
import type { createSeasonalEffectsPlayer } from '../animations/seasonal-effects/player';

const canvas = ref<HTMLCanvasElement | null>(null);
const settings = shallowRef<SeasonalEffectSettings>({ ...DEFAULT_SEASONAL_EFFECTS });
const reducedMotion = ref(false);
const printing = ref(false);
const active = computed(() => settings.value.enabled && !reducedMotion.value && !printing.value);
let player: ReturnType<typeof createSeasonalEffectsPlayer> | undefined;
let factory: typeof createSeasonalEffectsPlayer | undefined;
let request: AbortController | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
let unsubscribe: (() => void) | undefined;
let media: MediaQueryList | undefined;
let disposed = false;
let generation = 0;
const apiBase = import.meta.env.VITE_API_BASE_URL || '/api';

function accept(next: SeasonalEffectSettings) {
  // A slow public read must not undo a newer save broadcast from this tab.
  if (next.revision > settings.value.revision) settings.value = next;
}
async function refresh() {
  if (disposed || document.hidden || request) return;
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${apiBase}/public/seasonal-effects`, { signal: controller.signal, cache: 'no-store', credentials: 'omit' });
    if (!response.ok) return;
    const result = parseSeasonalEffects(await response.json());
    if (!disposed && !controller.signal.aborted && result) accept(result);
  } catch {
    // A decorative setting cannot block the login form or any business page.
  } finally {
    clearTimeout(timeout);
    if (request === controller) request = undefined;
  }
}
async function syncPlayer() {
  const run = ++generation;
  if (disposed || !canvas.value || !active.value) {
    player?.destroy(); player = undefined;
    return;
  }
  try {
    factory ??= (await import('../animations/seasonal-effects/player')).createSeasonalEffectsPlayer;
    if (disposed || run !== generation || !active.value || !canvas.value) return;
    if (player) player.update(settings.value);
    else player = factory(canvas.value, settings.value);
    if (document.hidden) player.pause();
    else player.resume();
  } catch (reason) {
    player?.destroy(); player = undefined;
    console.warn('季节特效暂时无法绘制。', reason);
  }
}
function visibility() {
  if (document.hidden) { request?.abort(); player?.pause(); }
  else { void refresh(); void syncPlayer(); }
}
function motionPreference() { reducedMotion.value = media?.matches ?? false; }
function beforePrint() { printing.value = true; }
function afterPrint() { printing.value = false; }
function pageHide() { request?.abort(); player?.pause(); }
function pageShow() { void refresh(); void syncPlayer(); }

watch([settings, active], () => { void syncPlayer(); }, { flush: 'post' });
onMounted(() => {
  media = window.matchMedia('(prefers-reduced-motion: reduce)');
  motionPreference();
  media.addEventListener('change', motionPreference);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);
  window.addEventListener('pagehide', pageHide);
  window.addEventListener('pageshow', pageShow);
  unsubscribe = subscribeSeasonalEffects(accept);
  poll = setInterval(() => { void refresh(); }, 30_000);
  void refresh();
});
onBeforeUnmount(() => {
  disposed = true; generation++;
  request?.abort();
  clearInterval(poll);
  unsubscribe?.();
  media?.removeEventListener('change', motionPreference);
  document.removeEventListener('visibilitychange', visibility);
  window.removeEventListener('beforeprint', beforePrint);
  window.removeEventListener('afterprint', afterPrint);
  window.removeEventListener('pagehide', pageHide);
  window.removeEventListener('pageshow', pageShow);
  player?.destroy(); player = undefined;
});
</script>

<template>
  <canvas ref="canvas" class="seasonal-effects-overlay" :hidden="!active" aria-hidden="true" :data-effect="settings.effect" :data-revision="settings.revision" />
</template>

<style scoped>
.seasonal-effects-overlay { position: fixed; inset: 0; width: 100%; height: 100%; z-index: 60; pointer-events: none; user-select: none; contain: strict; }
.seasonal-effects-overlay[hidden] { display: none; }
@media print { .seasonal-effects-overlay { display: none !important; } }
</style>
