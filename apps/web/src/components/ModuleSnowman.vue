<script setup lang="ts">
import { computed } from 'vue';
import { appearance } from '../api';
import { christmasDecor } from '../christmas-decor';
import { springMascots } from '../festival-art';
import { winterSnowmen, type SnowmanVariant } from '../winter-snowmen';

const props = defineProps<{ variant?: SnowmanVariant }>();
const src = computed(() => {
  const { theme } = appearance;
  if (theme === 'minimal' || props.variant === undefined) return;
  if (christmasDecor.value.festival === 'spring-festival') return springMascots[props.variant];
  return winterSnowmen[theme][props.variant];
});
</script>

<template>
  <img v-if="christmasDecor.snowmenEnabled && src" class="module-snowman" :src="src" :data-festival="christmasDecor.festival"
    alt="" aria-hidden="true" draggable="false" decoding="async" loading="lazy" />
</template>

<style>
.snowman-perch, .snowman-row {
  --snowman-height: clamp(42px, 5vw, 60px);
}
.snowman-perch:has(> .module-snowman) { position: relative; }
.module-snowman {
  position: absolute;
  z-index: 1;
  inset-inline-end: clamp(10px, 2vw, 28px);
  inset-block-end: 100%;
  width: calc(var(--snowman-height) * 1.35);
  height: var(--snowman-height);
  object-fit: contain;
  object-position: center bottom;
  pointer-events: none;
  user-select: none;
}
@media screen {
  .panel.snowman-perch:has(> .module-snowman) { margin-block-start: var(--snowman-extra-margin, 0px); }
  .snowman-row:has(> .snowman-perch > .module-snowman) { padding-block-start: var(--snowman-height); }
}
@media print { .module-snowman { display: none; } }
</style>
