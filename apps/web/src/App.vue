<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import SiteFooter from './components/SiteFooter.vue';
import SeasonalEffectsOverlay from './components/SeasonalEffectsOverlay.vue';
import ChristmasTrim from './components/ChristmasTrim.vue';
import ChristmasDecorOverlay from './components/ChristmasDecorOverlay.vue';
import { christmasDecor, monitorChristmasDecor } from './christmas-decor';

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
  <SeasonalEffectsOverlay />
  <ChristmasDecorOverlay v-if="christmasDecor.overlayEnabled" :density="christmasDecor.density" :speed="christmasDecor.speed" :lights="christmasDecor.lightsEnabled" />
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
</style>

