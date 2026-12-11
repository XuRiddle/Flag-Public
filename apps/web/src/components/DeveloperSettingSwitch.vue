<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ label: string; description: string; disabled?: boolean }>();
const enabled = defineModel<boolean | undefined>();
const descriptionId = useId();
</script>

<template>
  <label class="setting-toggle developer-switch">
    <span v-if="$slots.icon" class="developer-switch-icon" aria-hidden="true"><slot name="icon" /></span>
    <span class="setting-toggle-copy developer-switch-copy">
      <strong>{{ label }}</strong>
      <small :id="descriptionId">{{ description }}</small>
    </span>
    <input v-model="enabled" class="setting-toggle-input" role="switch" type="checkbox" :disabled="disabled"
      :aria-label="label" :aria-describedby="descriptionId" />
    <span class="setting-toggle-track" aria-hidden="true"></span>
  </label>
</template>

<style scoped>
.developer-switch {
  display: flex;
  position: relative;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 62px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: var(--ink);
  background: var(--surface);
  cursor: pointer;
}
.developer-switch:not(:has(input:disabled)):hover { border-color: var(--control-border); background: var(--surface-raised); }
.developer-switch-copy { flex: 1; }
.developer-switch-copy strong { display: block; font-size: 14px; line-height: 1.45; }
.developer-switch-copy small { margin-top: 3px; line-height: 1.55; }
.developer-switch-icon { display: grid; place-items: center; flex: 0 0 34px; height: 34px; border-radius: 8px; background: var(--action-tint); color: var(--ink); }
</style>
