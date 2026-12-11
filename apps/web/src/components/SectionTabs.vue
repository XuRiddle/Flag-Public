<script setup lang="ts">
import type { Component } from 'vue';

defineProps<{
  label: string;
  pages: readonly { name: string; label: string; icon: Component }[];
  mobileColumns?: number;
}>();
</script>

<template>
  <nav class="section-tabs" :class="{ 'section-tabs-three-columns': mobileColumns === 3 }" :aria-label="label"
    :style="{ '--mobile-tab-columns': mobileColumns ?? 2 }">
    <RouterLink v-for="page in pages" :key="page.name" :to="{ name: page.name }">
      <component :is="page.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />
      {{ page.label }}
    </RouterLink>
  </nav>
</template>
