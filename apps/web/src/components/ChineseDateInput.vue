<script setup lang="ts">
import { computed } from 'vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{
  modelValue?: string;
  value?: string;
  type?: 'date' | 'datetime-local';
}>(), { type: 'date' });
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const value = computed(() => props.modelValue ?? props.value ?? '');
const label = computed(() => props.type === 'datetime-local'
  ? formatChineseDateTime(value.value, { seconds: false, fallback: '请选择日期和时间' })
  : formatChineseDate(value.value, '请选择日期'));
</script>

<template>
  <span class="chinese-date-input">
    <input v-bind="$attrs" :type="type" :value="value" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)" />
    <span class="chinese-date-display" :class="{ placeholder: !value }" aria-hidden="true">{{ label }}</span>
  </span>
</template>

<style scoped>
.chinese-date-input { display: block; position: relative; min-width: 0; }
.chinese-date-input input { width: 100%; min-width: 0; }
/* Keep the native picker and validation. The Chinese label covers only the idle edit text. */
.chinese-date-input:not(:focus-within) input { -webkit-text-fill-color: transparent; }
.chinese-date-input:not(:focus-within) input::-webkit-datetime-edit { -webkit-text-fill-color: transparent; }
.chinese-date-display {
  position: absolute;
  top: 50%;
  inset-inline: var(--date-display-inset, 12px) 32px;
  transform: translateY(-50%);
  pointer-events: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink);
  font-size: var(--date-display-font-size, var(--control-font-size));
}
.chinese-date-display.placeholder, .chinese-date-input input:disabled + .chinese-date-display { color: var(--muted); }
.chinese-date-input:focus-within .chinese-date-display { visibility: hidden; }
@media (max-width: 680px) { .chinese-date-display { font-size: var(--date-display-font-size, calc(16px * var(--font-scale))); } }
</style>
