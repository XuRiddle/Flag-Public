<script setup lang="ts">
import { weekdayOptions } from '../training-planner';
const props = defineProps<{ modelValue: number[]; disabled?: boolean; label?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: number[]] }>();
function toggle(day: number) {
  if (props.disabled) return;
  emit('update:modelValue', props.modelValue.includes(day) ? props.modelValue.filter((item) => item !== day) : [...props.modelValue, day]);
}
</script>
<template>
  <div class="training-weekday-bar" role="group" :aria-label="label ?? '训练星期'">
    <label v-for="day in weekdayOptions" :key="day.value" :class="{ selected: modelValue.includes(day.value), disabled }">
      <input type="checkbox" :checked="modelValue.includes(day.value)" :disabled="disabled" @change="toggle(day.value)" />
      <span>{{ day.label }}</span>
    </label>
  </div>
</template>
<style scoped>
.training-weekday-bar { display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;overflow-x:auto;padding:3px 0 6px; }
label { position:relative;display:grid;place-items:center;min-height:var(--control-height);background:var(--paper);border:1px solid var(--line);border-radius:8px;color:var(--muted);cursor:pointer;font-size:14px;white-space:nowrap; }
label.selected { color:var(--navy-900);background:var(--navy-100);border-color:var(--navy-900);font-weight:700; }
label:has(input:focus-visible) { outline:2px solid var(--navy-900);outline-offset:-3px; }
label.disabled { cursor:default; }
input { position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:inherit; }
@media(max-width:680px) { .training-weekday-bar { gap:4px; } label { min-height:44px; font-size:13px; } }
</style>
