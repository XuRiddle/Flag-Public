<script setup lang="ts">
import { computed, ref } from 'vue';
import { isObserver } from '../api';
import { useScoreEditor } from '../score-settings';
import ScoreInput from './ScoreInput.vue';
import { defaultTrainingPeriod, suggestedEndTime, trainingDurationMinutes, trainingMemberCategories, trainingMemberCategoryLabels, trainingPeriodLabels, trainingPeriods, weekdayOptions,
  type TrainingMemberCategory } from '../training-planner';
const { sections, semester, busy, error, load, feedback, save: saveSection, dirty } = useScoreEditor();
const config = computed(() => sections.value && semester.value && ({
  semester: semester.value, defaults: sections.value.schedule, leave: sections.value.leave,
}));
const notice = computed(() => !dirty('schedule') && !dirty('leave') && feedback.value.schedule?.notice);
const selectedCategory = ref<TrainingMemberCategory | null>(null);
const selectedSchedule = computed(() => {
  const defaults = config.value?.defaults;
  return (selectedCategory.value && defaults?.byMemberCategory?.[selectedCategory.value]) || defaults;
});
const hasIndependentSchedule = computed(() => Boolean(selectedCategory.value && config.value?.defaults.byMemberCategory?.[selectedCategory.value]));
const sessionLengths = [
  { period: 'WEEKDAY', start: 'smallTime', duration: 'smallDurationMinutes' },
  { period: 'WEEKEND', start: 'largeTime', duration: 'largeDurationMinutes' },
] as const;
const timeFields = computed(() => {
  const schedule = selectedSchedule.value;
  if (!schedule) return [];
  return sessionLengths.map(field => {
    const minutes = trainingDurationMinutes(schedule, field.period);
    return { ...field, minutes, label: trainingPeriodLabels[field.period], end: suggestedEndTime(schedule[field.start], minutes) };
  });
});
const weeklySchedule = computed(() => {
  const schedule = selectedSchedule.value;
  if (!schedule) return [];
  return weekdayOptions.map(day => {
    const period = schedule.weekdays.includes(day.value) ? defaultTrainingPeriod(schedule, day.value) : '';
    const time = period === 'WEEKEND' ? schedule.largeTime : period === 'WEEKDAY' ? schedule.smallTime : '';
    return { ...day, period, time };
  });
});
function setIndependentSchedule(enabled: boolean) {
  if (!config.value || !selectedCategory.value) return;
  const defaults = config.value.defaults;
  const profiles = defaults.byMemberCategory ?? (defaults.byMemberCategory = {});
  if (enabled) {
    const { smallTime, largeTime, location, weekdays } = defaults;
    profiles[selectedCategory.value] ??= {
      smallTime, largeTime, location, weekdays: [...weekdays],
      smallDurationMinutes: trainingDurationMinutes(defaults, 'WEEKDAY'),
      largeDurationMinutes: trainingDurationMinutes(defaults, 'WEEKEND'),
      largeWeekdays: weekdays.filter(day => defaultTrainingPeriod(defaults, day) === 'WEEKEND'),
    };
  } else delete profiles[selectedCategory.value];
}
function setDayPeriod(weekday: number, period: string) {
  const schedule = selectedSchedule.value;
  if (!schedule || (selectedCategory.value && !hasIndependentSchedule.value)) return;
  // Compute both arrays from the same view, including schedules saved before per-day choices existed.
  const days = weeklySchedule.value.map(day => day.value === weekday ? { ...day, period } : day);
  schedule.weekdays = days.filter(day => day.period).map(day => day.value);
  schedule.largeWeekdays = days.filter(day => day.period === 'WEEKEND').map(day => day.value);
}
async function save() {
  if (!config.value || busy.value || isObserver.value) return;
  const defaults = config.value.defaults;
  for (const category of [null, ...trainingMemberCategories]) {
    const schedule = category ? defaults.byMemberCategory?.[category] : defaults;
    if (!schedule) continue;
    const label = category ? trainingMemberCategoryLabels[category] : '全队共用安排';
    if (!schedule.weekdays.length) {
      selectedCategory.value = category;
      error.value = `请为${label}选择至少一个默认训练日。`;
      return;
    }
    for (const field of sessionLengths) {
      const duration = trainingDurationMinutes(schedule, field.period);
      if (!suggestedEndTime(schedule[field.start], duration)) {
        selectedCategory.value = category;
        error.value = `${label}的${trainingPeriodLabels[field.period]}时长须为正整数分钟，结束时间须在当天。`;
        return;
      }
    }
  }
  await saveSection('schedule');
}
</script>
<template>
  <section id="training-defaults" class="panel training-defaults-panel">
    <div class="panel-heading">
      <div>
        <h3 id="default-schedule-heading">默认训练安排</h3>
        <p v-if="config" class="muted">{{ config.semester.name }}<template v-if="config.semester.status === 'CLOSED'"> · 已封账</template><template v-else-if="isObserver"> · 只读</template></p>
      </div>
      <button class="text-button" type="button" :disabled="busy" @click="load">重新读取</button>
    </div>
    <p v-if="busy && !config" class="muted" role="status">正在读取训练默认信息…</p>
    <p v-if="error || feedback.schedule?.error" class="alert error" role="alert">{{ error || feedback.schedule?.error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <form v-if="config" @submit.prevent="save" @input="feedback.schedule = undefined; error = ''">
      <section class="default-schedule" aria-labelledby="default-schedule-heading">
        <div class="schedule-audience">
          <div class="section-tabs section-tabs-three-columns" role="group" aria-label="默认训练对象">
            <button type="button" :aria-pressed="selectedCategory === null" @click="selectedCategory = null">全队共用</button>
            <button v-for="category in trainingMemberCategories" :key="category" type="button" :aria-pressed="selectedCategory === category"
              @click="selectedCategory = category">{{ trainingMemberCategoryLabels[category] }}</button>
          </div>
          <label v-if="selectedCategory" class="setting-toggle independent-choice">
            <span class="setting-toggle-copy">{{ trainingMemberCategoryLabels[selectedCategory] }}独立安排</span>
            <input class="setting-toggle-input" type="checkbox" role="switch" :checked="hasIndependentSchedule"
              :disabled="isObserver || busy || config.semester.status === 'CLOSED'"
              @change="setIndependentSchedule(($event.target as HTMLInputElement).checked)" />
            <span class="setting-toggle-track" aria-hidden="true"></span>
          </label>
        </div>
        <fieldset v-if="selectedSchedule" class="training-defaults-fields"
          :disabled="isObserver || busy || config.semester.status === 'CLOSED' || (selectedCategory !== null && !hasIndependentSchedule)">
          <div class="defaults-time-grid">
            <template v-for="field in timeFields" :key="field.period">
              <label class="field-label">
                <span>{{ field.label }}集合时间</span>
                <input v-model="selectedSchedule[field.start]" type="time" required />
              </label>
              <label class="field-label">
                <span>{{ field.label }}时长（分钟）</span>
                <input :value="field.minutes" :aria-label="field.label + '时长（分钟）'" type="number" min="1" max="1439" step="1" required
                  inputmode="numeric" @input="selectedSchedule[field.duration] = ($event.target as HTMLInputElement).valueAsNumber" />
                <small class="end-preview" :class="{ invalid: !field.end }" aria-live="polite">
                  {{ field.end ? `预计 ${field.end} 结束` : '请确保在当天结束' }}
                </small>
              </label>
            </template>
            <label class="field-label"><span>集合地点</span><input v-model="selectedSchedule.location" maxlength="120" required /></label>
          </div>
          <div class="schedule-days" id="weekly-schedule-title">每周训练安排</div>
          <div class="weekly-schedule" role="group" aria-labelledby="weekly-schedule-title">
            <label v-for="day in weeklySchedule" :key="day.value" class="weekday" :data-period="day.period">
              <span class="weekday-label">{{ day.label }}</span>
              <span class="weekday-time" aria-hidden="true">{{ day.time }}</span>
              <select :aria-label="day.label + '默认训练类型'" :value="day.period"
                @change="setDayPeriod(day.value, ($event.target as HTMLSelectElement).value)">
                <option value="">不训练</option>
                <option value="WEEKDAY">小训练</option>
                <option value="WEEKEND">大训练</option>
              </select>
            </label>
          </div>
        </fieldset>
      </section>
      <fieldset class="training-defaults-fields penalty-settings" :disabled="isObserver || busy || config.semester.status === 'CLOSED'">
        <h4>发布权限与请假分值</h4>
        <div class="training-penalty-rows">
          <div class="training-penalty-head" aria-hidden="true"><span>允许发布</span><span>预备役分值</span><span>其他身份分值</span></div>
          <div v-for="period in trainingPeriods" :key="period" class="training-penalty-row">
            <label class="training-enabled setting-toggle">
              <span class="setting-toggle-copy">{{ trainingPeriodLabels[period] }}<small class="mobile-penalty-label">允许发布</small></span>
              <input v-model="config.defaults.enabledPeriods" class="setting-toggle-input" type="checkbox" role="switch" :aria-label="`${trainingPeriodLabels[period]}允许发布`" :value="period" />
              <span class="setting-toggle-track" aria-hidden="true"></span>
            </label>
            <div v-for="identity in (['reserve', 'other'] as const)" :key="identity" class="field-label">
              <span>{{ identity === 'reserve' ? '预备役' : '其他身份' }}分值</span>
              <ScoreInput v-model="config.leave[period + '_LEAVE'][identity]"
                :label="trainingPeriodLabels[period] + '请假' + (identity === 'reserve' ? '预备役' : '其他身份') + '分值'" />
            </div>
          </div>
          <div class="training-penalty-row">
            <strong class="training-enabled">病假</strong>
            <div v-for="identity in (['reserve', 'other'] as const)" :key="identity" class="field-label">
              <span>{{ identity === 'reserve' ? '预备役' : '其他身份' }}分值</span>
              <ScoreInput v-model="config.leave.SICK_LEAVE[identity]" :label="'病假' + (identity === 'reserve' ? '预备役' : '其他身份') + '分值'" />
            </div>
          </div>
        </div>
        <p class="training-settings-note">正数加分，负数减分，0 不计分。修改请假分值会同步更新本学期已封账和未封账的请假计分。调整时间只影响新排期。</p>
        <button v-if="!isObserver" class="primary-button" type="submit" :disabled="busy">{{ busy ? '保存中…' : '保存训练默认信息' }}</button>
        <span v-if="dirty('schedule') || dirty('leave')" class="unsaved">未保存</span>
      </fieldset>
    </form>
  </section>
</template>
<style scoped>
.panel-heading p { margin: 6px 0 0; font-size: 13px; }
.training-defaults-fields { min-width: 0; margin: 0; padding: 0; border: 0; }
.schedule-audience { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px; margin-bottom: 16px; }
.schedule-audience .section-tabs { margin: 0; }
.schedule-audience button { justify-content: center; }
.independent-choice { font-size: 14px; }
.defaults-time-grid, .training-penalty-row, .training-penalty-head {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  gap: 16px;
}
.default-schedule { container-type: inline-size; }
.defaults-time-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); align-items: start; }
.defaults-time-grid .field-label { min-width: 0; }
.defaults-time-grid .end-preview { color: var(--navy-900); font-variant-numeric: tabular-nums; }
.defaults-time-grid .end-preview.invalid { color: var(--red-700); }
@container (max-width: 800px) {
  .defaults-time-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
  .defaults-time-grid .field-label { margin: 0; }
  .defaults-time-grid .field-label:last-child { grid-column: 1 / -1; }
}
.schedule-days { margin-bottom: 12px; font-size: var(--text-body); font-weight: 600; color: var(--ink); }
.weekly-schedule { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 10px; }
.weekday {
  --day-ink: var(--muted);
  --day-bg: var(--surface);
  --day-border: var(--control-border);
  display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 8px; min-width: 0;
  font-size: var(--text-small); font-weight: 600;
}
.weekday[data-period="WEEKDAY"] { --day-ink: var(--navy-900); --day-bg: var(--navy-100); }
.weekday[data-period="WEEKEND"] { --day-ink: var(--red-700); --day-bg: var(--red-100); }
.weekday:not([data-period=""]) { --day-border: color-mix(in srgb, var(--day-ink) 42%, var(--day-bg)); }
.weekday-label { color: var(--ink); }
.weekday-time { color: var(--day-ink); font-variant-numeric: tabular-nums; }
.training-defaults-panel .weekly-schedule .weekday[data-period] select {
  grid-column: 1 / -1; width: 100%; min-width: 0; min-height: var(--control-height); padding: 6px 8px;
  background-color: var(--day-bg); color: var(--day-ink); border: 1px solid var(--day-border);
  border-radius: var(--control-radius); font-size: var(--control-font-size); font-weight: inherit; cursor: pointer;
}
.weekday select option { background: var(--surface); color: var(--ink); }
.weekday select:disabled { cursor: default; }
.weekday select:focus-visible { outline: 2px solid var(--day-ink); outline-offset: 2px; }
@container (max-width: 670px) {
  .weekly-schedule { grid-template-columns: 1fr; gap: 8px; }
  .weekday { grid-template-columns: auto 1fr minmax(110px, 50%); column-gap: 12px; }
  .training-defaults-panel .weekly-schedule .weekday[data-period] select { grid-column: auto; min-height: 42px; }
}
.penalty-settings { margin-top: 16px; padding-top: 20px; border-top: 1px solid var(--line); }
.penalty-settings h4 { margin: 0 0 16px; font-size: 16px; }
.training-penalty-head { padding: 10px 12px; border-radius: var(--control-radius); color: var(--muted); background: var(--surface-raised, var(--navy-100)); font-size: 13px; font-weight: 600; }
.training-penalty-row { padding: 12px; border-bottom: 1px solid var(--line); }
.training-penalty-row .field-label { min-width: 0; margin: 0; }
.training-enabled { display: flex; font-size: 14px; font-weight: 600; }
.unsaved { margin-left: 12px; font-weight: 600; color: var(--red-700); }
.training-settings-note { margin: 12px 0 20px; color: var(--muted); font-size: 13px; line-height: 1.6; }
@media (min-width: 681px) {
  .training-penalty-row .field-label > span, .training-penalty-row .mobile-penalty-label { display: none; }
}
@media (max-width: 680px) {
  .training-penalty-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .independent-choice { width: 100%; }
  .training-penalty-head { display: none; }
  .training-penalty-row { padding-inline: 0; }
  .training-enabled { grid-column: 1 / -1; }
  .training-enabled .mobile-penalty-label { display: inline; margin-left: 8px; }
  input:not([type='checkbox']) { min-width: 0; max-width: 100%; font-size: 16px; min-height: 44px; }
}
</style>
