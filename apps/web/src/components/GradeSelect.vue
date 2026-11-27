<script setup lang="ts">
import { gradeOptions } from '../member-profile';
const grade = defineModel<string>({ required: true });
const emit = defineEmits<{ change: [value: string] }>();
function changed(event:Event) {
  const value=(event.target as HTMLSelectElement).value;
  grade.value=value;
  emit('change',value);
}
</script>
<template>
  <select :value="grade" @change="changed">
    <option value="">请选择年级</option>
    <option v-if="grade && !gradeOptions.includes(grade)" :value="grade" disabled>{{ grade }}（原有内容）</option>
    <option v-for="value in gradeOptions" :key="value" :value="value">{{ value }}</option>
  </select>
</template>
