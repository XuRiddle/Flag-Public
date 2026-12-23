<script setup lang="ts" generic="T extends number | null">
import { computed, ref, watch } from 'vue';
import { IconMinus, IconPlus } from '@tabler/icons-vue';

const props = withDefaults(defineProps<{
  modelValue: T; label: string; min?: number; max?: number; disabled?: boolean; optional?: boolean; unsigned?: boolean;
}>(), { min: -1000, max: 1000 });
const emit = defineEmits<{ 'update:modelValue': [value: T] }>();
const input = ref<HTMLInputElement>();
const editing = ref(false);
const raw = ref('');
const display = (n: number | null) => n == null || !Number.isFinite(n) ? ''
  : n > 0 && !props.unsigned ? '+' + n : String(n);
const warning = computed(() => {
  if (!raw.value && props.optional) return '';
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(raw.value)) return '请输入数字，最多两位小数';
  if (+raw.value < props.min || +raw.value > props.max) return `范围 ${props.min} 至 ${props.max}`;
  return '';
});
watch(() => props.modelValue, value => {
  if (!editing.value || (Number.isFinite(value) && Number(raw.value) !== value)) raw.value = display(value);
}, { immediate: true });
watch([warning, input], () => input.value?.setCustomValidity(warning.value), { immediate: true });
function change(value: string) {
  raw.value = value;
  emit('update:modelValue', (warning.value ? NaN : value === '' ? null : Number(value)) as T);
}
function commit() {
  editing.value = false;
  if (!warning.value && raw.value) raw.value = display(Number(raw.value));
}
function increment(delta: number) {
  if (props.disabled) return;
  const base = Number.isFinite(props.modelValue) ? Number(props.modelValue) : 0;
  const next = Math.round((base + delta) * 100) / 100;
  if (next >= props.min && next <= props.max) change(display(next));
}
</script>

<template>
  <div class="score-control">
    <div class="score-stepper" :class="{ invalid: warning && (editing || raw || Number.isNaN(modelValue)) }">
      <button type="button" :aria-label="label + '减 1 分'" :disabled="disabled || (modelValue != null && modelValue - 1 < min)" @click="increment(-1)">
        <IconMinus :size="16" aria-hidden="true" />
      </button>
      <input ref="input" :value="raw" type="text" inputmode="decimal" :aria-label="label"
        :class="{ plus: !unsigned && Number(raw) > 0, minus: Number(raw) < 0 }"
        :aria-invalid="!!warning" :required="!optional" :disabled="disabled" :placeholder="optional ? '待设置' : '分值'"
        @focus="editing = true" @blur="commit" @input="change(($event.target as HTMLInputElement).value)"
        @keydown.up.prevent="increment(1)" @keydown.down.prevent="increment(-1)" />
      <button type="button" :aria-label="label + '加 1 分'" :disabled="disabled || (modelValue != null && modelValue + 1 > max)" @click="increment(1)">
        <IconPlus :size="16" aria-hidden="true" />
      </button>
    </div>
    <small v-if="warning && (raw || Number.isNaN(modelValue))" class="score-error" role="alert">{{ warning }}</small>
  </div>
</template>

<style scoped>
.score-control { min-width: 0; }
.score-stepper {
  display: grid; grid-template-columns: 32px minmax(0, 1fr) 32px; align-items: stretch;
  max-width: 196px; min-width: 108px; min-height: var(--control-height);
  border: 1px solid var(--control-border); border-radius: var(--control-radius);
  background: var(--surface); color: var(--ink);
}
.score-stepper:focus-within { border-color: var(--accent-text); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-text) 12%, transparent); }
.score-stepper.invalid { border-color: var(--red-700); }
.score-control .score-stepper button {
  display: grid; place-items: center; min-width: 0; padding: 0;
  background: transparent; color: var(--navy-900); border: 0; border-radius: var(--control-radius);
}
.score-control button:disabled { opacity: .38; cursor: default; }
.score-control .score-stepper button:hover:not(:disabled) { background: var(--action-tint); }
.score-control .score-stepper input[type='text'][aria-label] {
  width: 100%; min-width: 0; min-height: 0; margin: 0; padding: 4px 0; border: 0;
  border-radius: 0; color: var(--ink); background: transparent; text-align: center;
  font-size: var(--control-font-size); font-weight: 650; font-variant-numeric: tabular-nums;
  outline: none; box-shadow: none;
}
.score-control .score-stepper input[type='text'][aria-label].minus, .score-control .score-error { color: var(--red-700); }
.score-control .score-stepper input[type='text'][aria-label].plus { color: var(--success, var(--navy-900)); }
.score-error { display: block; font-size: var(--text-caption); margin-top: 4px; }
@media (max-width: 680px) {
  .score-stepper { grid-template-columns: 28px minmax(0,1fr) 28px; min-width: 96px; min-height: 42px; }
}
</style>
