<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { CrimsonLoginStyle } from '../login-appearance';

withDefaults(defineProps<{ pattern: CrimsonLoginStyle | 'dawn'; animate?: boolean }>(), { animate: true });
const frame = ref<HTMLElement | null>(null);
const visible = ref(false);
const pageActive = ref(true);
let observer: IntersectionObserver | undefined;

function updateVisibility() { pageActive.value = !document.hidden; }
onMounted(() => {
  updateVisibility();
  document.addEventListener('visibilitychange', updateVisibility);
  if (frame.value && typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(([entry]) => { visible.value = entry.isIntersecting; });
    observer.observe(frame.value);
  } else {
    visible.value = true;
  }
});
onBeforeUnmount(() => {
  observer?.disconnect();
  document.removeEventListener('visibilitychange', updateVisibility);
});
</script>

<template>
  <span ref="frame" class="theme-artwork" :class="['theme-artwork--' + pattern, { moving: animate && visible && pageActive }]" aria-hidden="true">
    <i></i><i></i><i></i>
  </span>
</template>

<style scoped>
.theme-artwork {
  display: block;
  isolation: isolate;
  overflow: hidden;
  pointer-events: none;
  --tone: #ab4954;
  --accent: #dfb476;
}
.theme-artwork i {
  position: absolute;
  width: 47%;
  height: 29%;
  left: 7%;
  top: 26%;
  background: linear-gradient(135deg, var(--accent), var(--tone) 72%);
  clip-path: polygon(0 0, 100% 22%, 77% 52%, 96% 83%, 0 60%);
  transform: rotate(-12deg);
}
.theme-artwork i:nth-child(2) { left: 29%; top: 35%; opacity: .76; }
.theme-artwork i:nth-child(3) { left: 52%; top: 44%; opacity: .54; }
.theme-artwork--ribbon-orbit i, .theme-artwork--dawn i {
  left: -15%; top: 42%; width: 140%; height: 42%;
  clip-path: none;
  border-radius: 50%;
  border-top: clamp(3px, 1vw, 13px) solid var(--accent);
  background: transparent;
  transform: rotate(-20deg);
}
.theme-artwork--ribbon-orbit i:nth-child(2), .theme-artwork--dawn i:nth-child(2) { top: 50%; border-color: var(--tone); }
.theme-artwork--ribbon-orbit i:nth-child(3), .theme-artwork--dawn i:nth-child(3) { top: 58%; }
.theme-artwork--dawn { --accent: #e1c894; --tone: #809eaf; }
.theme-artwork--dawn i { transform: rotate(8deg); }
@media (prefers-reduced-motion: no-preference) {
  .theme-artwork i { animation: flag-drift 7s ease-in-out infinite alternate paused; }
  .theme-artwork.moving i { animation-play-state: running; }
  .theme-artwork i:nth-child(2) { animation-delay: -2s; }
  .theme-artwork i:nth-child(3) { animation-delay: -4s; }
}
@keyframes flag-drift {
  from { translate: -2% 3%; }
  to { translate: 3% -4%; }
}
</style>
