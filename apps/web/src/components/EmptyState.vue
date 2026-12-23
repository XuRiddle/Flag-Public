<script setup lang="ts">
import { IconFlag3 } from '@tabler/icons-vue';

defineProps<{ title: string; description?: string }>();
</script>

<template>
  <div class="empty-state">
    <span class="empty-symbol"><IconFlag3 :size="22" :stroke-width="1.7" aria-hidden="true" /></span>
    <strong>{{ title }}</strong>
    <p v-if="description">{{ description }}</p>
  </div>
</template>
