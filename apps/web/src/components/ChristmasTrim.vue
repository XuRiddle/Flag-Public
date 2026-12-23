<script setup lang="ts">
import { computed } from 'vue';
import { christmasDecor } from '../christmas-decor';
import { festivalArt } from '../festival-art';

const props = defineProps<{ edge: 'header' | 'footer'; scale: number; lights: boolean }>();
const spring = computed(() => christmasDecor.value.festival === 'spring-festival');
const art = computed(() => festivalArt[christmasDecor.value.festival ?? 'christmas'][props.edge]);
const size = computed(() => Math.min(130, Math.max(70, Number.isFinite(props.scale) ? props.scale : 100)) / 100);
const bulbs = ['#ffd493', '#ef6d64', '#96d0b1', '#ffdf96', '#ffd493', '#96d0b1', '#f18169'];
// Percentage coordinates of the five lanterns and the gold details in the lion scene.
const highlights = {
  header: [[17.9, 56], [31.3, 59], [50.1, 66], [68.7, 59], [82, 56]],
  footer: [[6.7, 76], [29.7, 92], [44.5, 91], [68.4, 92], [88.7, 62]],
};
</script>

<template>
  <div class="christmas-trim" :class="[`christmas-trim--${edge}`, { 'christmas-trim--lit': lights, 'spring-trim': spring }]"
    :style="{ '--trim-scale': size }" aria-hidden="true">
    <div class="christmas-trim__scene" :style="edge === 'footer' && !spring ? { '--footer-art': `url(${art})` } : undefined">
      <img class="christmas-trim__art" :src="art" alt="" decoding="async" :loading="edge === 'footer' ? 'lazy' : 'eager'" />
      <template v-if="lights && spring">
        <i v-for="([x, y], index) in highlights[edge]" :key="index" class="spring-glow"
          :style="{ left: x + '%', top: y + '%', animationDelay: -index * 1.17 + 's' }" />
      </template>
      <div v-if="lights && !spring" class="christmas-trim__strand christmas-trim__strand--start">
        <i v-for="(color, index) in bulbs" :key="index" :style="{ '--bulb-color': color, '--bulb-delay': `${-index * 0.53}s` }" />
      </div>
      <div v-if="lights && !spring" class="christmas-trim__strand christmas-trim__strand--end">
        <i v-for="(color, index) in bulbs" :key="index" :style="{ '--bulb-color': color, '--bulb-delay': `${-(index + 2) * 0.53}s` }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.christmas-trim {
  --trim-scale: 1;
  display: grid;
  place-items: center;
  width: 100%;
  pointer-events: none;
  user-select: none;
}
.christmas-trim--footer {
  max-inline-size: calc(850px * var(--trim-scale));
  aspect-ratio: 1600 / 329;
}
.christmas-trim__scene {
  position: relative;
  inline-size: 100%;
}
.christmas-trim--header .christmas-trim__scene {
  inline-size: min(100%, calc(440px * var(--trim-scale)), 504px);
  aspect-ratio: 1600 / 197;
}
.christmas-trim--footer .christmas-trim__scene {
  aspect-ratio: 1600 / 329;
}
.spring-trim.christmas-trim--header .christmas-trim__scene {
  inline-size: min(100%, calc(342px * var(--trim-scale)), 408px);
  aspect-ratio: 1600 / 278;
}
.spring-trim.christmas-trim--footer,
.spring-trim.christmas-trim--footer .christmas-trim__scene { aspect-ratio: 1600 / 363; }
.spring-glow {
  position: absolute;
  width: 12%;
  aspect-ratio: 1;
  transform: translate(-50%, -50%);
  background: radial-gradient(circle, #fffbd3 0%, #ffcf57ad 24%, #ff9a292b 52%, transparent 70%);
  opacity: .5;
}
.christmas-trim--footer .spring-glow { width: 4%; }
@media (prefers-reduced-motion: no-preference) {
  .spring-glow { animation: lantern-light 3.4s ease-in-out infinite alternate; }
}
@keyframes lantern-light { from { opacity: .14; } to { opacity: .78; } }
.christmas-trim img.christmas-trim__art {
  display: block;
  height: 100%;
  width: 100%;
  object-fit: contain;
  object-position: center;
}
.christmas-trim__strand {
  position: absolute;
  top: 53%;
  display: flex;
  justify-content: space-between;
  width: 35%;
}
.christmas-trim__strand--start { left: 6%; }
.christmas-trim__strand--end { right: 6%; }
.christmas-trim--footer .christmas-trim__strand { top: 82%; width: 20%; }
.christmas-trim__strand i {
  display: block;
  flex: 0 0 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--bulb-color);
  opacity: .65;
  box-shadow: 0 0 6px 1px var(--bulb-color);
  animation: christmas-bulb-warmth 6s var(--bulb-delay) ease-in-out infinite alternate;
}
.christmas-trim__strand i:nth-child(3n + 1) { transform: translateY(-3px); }
.christmas-trim__strand i:nth-child(3n + 2) { transform: translateY(2px); }
@keyframes christmas-bulb-warmth { from { opacity: .58; } to { opacity: 1; } }
@media (max-width: 620px) {
  .christmas-trim__strand i:nth-child(2n) { display: none; }
}
@media screen and (max-width: 620px) {
  .christmas-trim--footer:not(.spring-trim) {
    align-self: stretch;
    min-block-size: 104px;
    aspect-ratio: auto;
  }
  .christmas-trim--footer:not(.spring-trim) .christmas-trim__scene { block-size: 100%; aspect-ratio: auto; }
  .christmas-trim--footer:not(.spring-trim) .christmas-trim__art {
    position: absolute;
    inset-block-end: 0;
    height: auto;
    clip-path: inset(70% 0 0);
    mask-image: linear-gradient(to right, transparent 20%, #000 26%, #000 74%, transparent 80%);
  }
  .christmas-trim--footer:not(.spring-trim) .christmas-trim__scene::before,
  .christmas-trim--footer:not(.spring-trim) .christmas-trim__scene::after {
    content: '';
    position: absolute;
    inset-block-end: 0;
    inline-size: 25%;
    block-size: min(100%, clamp(70px, calc(22vw * var(--trim-scale)), 130px));
    background: var(--footer-art) no-repeat left bottom / auto 100%;
    mask-image: linear-gradient(to right, #000 86%, transparent);
  }
  .christmas-trim--footer .christmas-trim__scene::before { inset-inline-start: 0; }
  .christmas-trim--footer .christmas-trim__scene::after {
    inset-inline-end: 0;
    background-position: right bottom;
    mask-image: linear-gradient(to left, #000 86%, transparent);
  }
  .christmas-trim--footer .christmas-trim__strand { z-index: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .christmas-trim__strand i { animation: none; }
}
@media print { .christmas-trim { display: none; } }
</style>
