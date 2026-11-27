<script setup lang="ts">
import { memberLabels, type TrainingAttendanceCategory } from '../member-profile';

defineProps<{ modelValue: TrainingAttendanceCategory; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [category: TrainingAttendanceCategory] }>();
const options = [
  { value: '', label: '全部队员' },
  { value: 'reserve', label: memberLabels.reserve_first },
  { value: 'formal', label: memberLabels.formal },
] as const;
</script>

<template>
  <div class="training-attendance-categories" role="group" aria-label="训练考勤队员类别">
    <button v-for="option in options" :key="option.value" class="secondary-button"
      type="button" :aria-pressed="modelValue === option.value" :disabled="disabled"
      @click="emit('update:modelValue', option.value)">{{ option.label }}</button>
  </div>
</template>

<style scoped>
.training-attendance-categories { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.training-attendance-categories > button { min-height: 36px; padding-inline: 12px; white-space: nowrap; }
.training-attendance-categories > button[aria-pressed="true"] {
  color: var(--ink);
  background: var(--action-tint);
  border-color: var(--navy-900);
}
</style>
