<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { computed, ref, useId } from 'vue';
import { IconChevronDown, IconFilter } from '@tabler/icons-vue';
import type { AttendanceSessionType } from '../attendance-navigation';
interface Filters { startDate: string; endDate: string; squadronId: string; groupId?: string; trainingPeriod: string; taskSize?: string }
const props = defineProps<{ filters: Filters; squadrons: Array<{ id: string; name: string }>; groups?: Array<{ id: string; name: string }>; sessionType?: AttendanceSessionType; disabled?: boolean }>();
const emit = defineEmits<{ change: [patch: Partial<Filters>]; clear: [] }>();
const expanded = ref(false);
const filterId = useId();
const taskAttendance = computed(() => props.sessionType === 'TASK');
const activeCount = computed(() => Object.values(props.filters).filter(Boolean).length);
function change(field: keyof Filters, event: Event) {
  emit('change', { [field]: (event.target as HTMLInputElement | HTMLSelectElement).value });
}
</script>

<template>
  <div class="attendance-filter-controls">
    <button class="secondary-button attendance-filter-toggle" type="button" :aria-expanded="expanded" :aria-controls="filterId" @click="expanded = !expanded">
      <IconFilter :size="17" aria-hidden="true" />
      筛选场次<span v-if="activeCount">（{{ activeCount }}）</span>
      <IconChevronDown :size="16" aria-hidden="true" />
    </button>
    <div :id="filterId" class="attendance-filters" :class="{ 'mobile-collapsed': !expanded, 'task-attendance-filters': taskAttendance }">
    <label class="field-label"><span>起始日期</span><ChineseDateInput type="date" :value="filters.startDate" :disabled="disabled" @change="change('startDate', $event)" /></label>
    <label class="field-label"><span>截止日期</span><ChineseDateInput type="date" :value="filters.endDate" :disabled="disabled" @change="change('endDate', $event)" /></label>
    <template v-if="!taskAttendance">
    <label class="field-label"><span>中队</span><select :value="filters.squadronId" :disabled="disabled" @change="change('squadronId', $event)">
      <option value="">全部中队</option><option value="__all_team__">全队</option>
      <option v-for="squadron in squadrons" :key="squadron.id" :value="squadron.id">{{ squadron.name }}</option>
    </select></label>
    <label class="field-label"><span>备赛小组</span><select :value="filters.groupId || ''" :disabled="disabled" @change="change('groupId', $event)"><option value="">全部小组</option><option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option></select></label>
    <label class="field-label"><span>训练类型</span><select :value="filters.trainingPeriod" :disabled="disabled" @change="change('trainingPeriod', $event)">
      <option value="">全部类型</option><option value="WEEKDAY">小训练</option><option value="WEEKEND">大训练</option><option value="SPECIAL">特殊训练</option>
    </select></label>
    </template>
    <label v-else class="field-label"><span>任务类型</span><select :value="filters.taskSize || ''" :disabled="disabled" @change="change('taskSize', $event)">
      <option value="">全部类型</option><option value="LARGE">大任务</option><option value="SMALL">小任务</option><option value="UNSIZED">未标注大小</option>
    </select></label>
    <button class="secondary-button clear-filters" type="button" :disabled="disabled || !activeCount" @click="emit('clear')">清除筛选</button>
    <p v-if="filters.startDate && filters.endDate && filters.startDate > filters.endDate" class="filter-error" role="alert">起始日期不能晚于截止日期。</p>
    </div>
  </div>
</template>

<style scoped>
.attendance-filter-controls { container-type: inline-size; }
.attendance-filter-controls .attendance-filter-toggle { display: none; }
.attendance-filters { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)) auto; align-items: end; gap: 16px; }
.task-attendance-filters { grid-template-columns: repeat(3, minmax(0, 1fr)) auto; }
.attendance-filters .field-label { min-width: 0; margin: 0; }
.attendance-filters input, .attendance-filters select { min-width: 0; }
.clear-filters { white-space: nowrap; }
.filter-error { grid-column: 1 / -1; margin: 0; color: var(--red-700); font-size: 12px; }
@container (max-width: 970px) {
  .attendance-filters:not(.task-attendance-filters) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container (max-width: 630px) {
  .attendance-filters, .attendance-filters:not(.task-attendance-filters) { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
}
@container (max-width: 365px) {
  .attendance-filters .field-label:nth-child(-n+2) { grid-column: 1 / -1; }
}
@media (max-width: 680px) {
  .attendance-filter-controls .attendance-filter-toggle { display: flex; width: 100%; justify-content: flex-start; }
  .attendance-filter-toggle svg:last-child { margin-left: auto; }
  .attendance-filter-toggle[aria-expanded='true'] svg:last-child { transform: rotate(180deg); }
  .attendance-filters { margin-top: 16px; }
  .attendance-filters.mobile-collapsed { display: none; }
}
</style>
