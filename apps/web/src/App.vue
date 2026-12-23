<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import SiteFooter from './components/SiteFooter.vue';
import SeasonalEffectsOverlay from './components/SeasonalEffectsOverlay.vue';
import ChristmasTrim from './components/ChristmasTrim.vue';
import ChristmasDecorOverlay from './components/ChristmasDecorOverlay.vue';
import { christmasDecor, monitorChristmasDecor, springOverlayActive } from './christmas-decor';

let stopChristmasDecor: (() => void) | undefined;
onMounted(() => { stopChristmasDecor = monitorChristmasDecor(); });
onUnmounted(() => stopChristmasDecor?.());
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <div v-if="route.meta.public" class="public-layout">
      <ChristmasTrim v-if="route.name !== 'login' && christmasDecor.headerEnabled" class="public-christmas-header" edge="header" :scale="christmasDecor.trimScale" :lights="christmasDecor.lightsEnabled" />
      <component :is="Component" />
      <SiteFooter />
    </div>
    <component :is="Component" v-else />
  </RouterView>
  <SeasonalEffectsOverlay v-if="!springOverlayActive" />
  <ChristmasDecorOverlay v-if="christmasDecor.overlayEnabled" :festival="christmasDecor.festival"
    :density="christmasDecor.density" :speed="christmasDecor.speed" :lights="christmasDecor.lightsEnabled" />
</template>

<style scoped>
.public-layout {
  position: relative;
  display: grid;
  grid-template-rows: 1fr auto;
  min-height: 100svh;
}
.public-layout > :deep(main) { min-height: 0; }
.public-christmas-header {
  position: absolute;
  z-index: 2;
  inset-block-start: clamp(6px, 1vw, 16px);
  inset-inline-start: 50%;
  width: min(44%, 540px);
  transform: translateX(-50%);
}
.public-christmas-header.spring-trim {
  inset-block-start: 18px;
  width: min(380px, calc(100% - 412px));
}
@media (max-width: 680px) {
  .public-christmas-header.spring-trim {
    inset-block-start: 83px;
    width: min(68%, 250px);
  }
  .public-layout:has(> .spring-trim) :deep(.registration-top) { margin-bottom: 66px; }
}
</style>

