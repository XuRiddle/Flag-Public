<script setup lang="ts">
import SiteFooter from './components/SiteFooter.vue';
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <div v-if="route.meta.public" class="public-layout">
      <component :is="Component" />
      <SiteFooter />
    </div>
    <component :is="Component" v-else />
  </RouterView>
</template>

<style scoped>
.public-layout {
  display: grid;
  grid-template-rows: 1fr auto;
  min-height: 100svh;
}
.public-layout > :deep(main) { min-height: 0; }
</style>

