<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-vue';
import { displayAccountId } from '../account-display';
import { formatChineseDate, formatChineseMonthDay } from '../date-display';
import { memberLabels } from '../member-profile';
import { attendanceBadges, taskTypes, trainingTypes, type AssignmentSession, type AssignmentSummary, type AssignmentView } from '../task-assignment';
import EmptyState from './EmptyState.vue';

const props = defineProps<{
  members: AssignmentSummary[];
  sessions: AssignmentSession[];
  view: AssignmentView;
  currentSemester: boolean;
}>();

const viewport = ref<HTMLElement>();
const month = ref('');
const page = ref(0);
const columnsPerPage = 12;
const summaryView = computed(() => props.view === 'SUMMARY');
const trainingView = computed(() => props.view === 'TRAINING');
const months = computed(() => [...new Set(props.sessions.map(session => session.date.slice(0, 7)))]);
const filteredSessions = computed(() => month.value
  ? props.sessions.filter(session => session.date.startsWith(month.value))
  : props.sessions);
const pageCount = computed(() => Math.ceil(filteredSessions.value.length / columnsPerPage));
const pageStart = computed(() => page.value * columnsPerPage);
const pageEnd = computed(() => Math.min(pageStart.value + columnsPerPage, filteredSessions.value.length));
const shownSessions = computed(() => filteredSessions.value.slice(pageStart.value, pageEnd.value));
const rows = computed(() => props.members.map(member => ({
  member,
  info: [displayAccountId(member.username), memberLabels[member.memberType], member.orgUnit,
    props.currentSemester && !member.taskCandidate ? '非当前任务候选' : ''].filter(Boolean).join(' · '),
  cells: shownSessions.value.map(session => {
    const state = session.attendance[member.id];
    return { id: session.id, badge: state && attendanceBadges[state] };
  }),
})));
const tableName = computed(() => summaryView.value ? '训练与任务汇总表' : trainingView.value ? '训练逐场考勤表' : '任务逐场考勤表');
const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

function monthLabel(value: string) {
  return `${value.slice(0, 4)}年${Number(value.slice(5))}月`;
}

function setPage(value: number) {
  page.value = value;
  if (viewport.value) viewport.value.scrollLeft = 0;
}

function categoryLabel(session: AssignmentSession) {
  return session.kind === 'TASK' ? taskTypes[session.category] : trainingTypes[session.category];
}

function sessionTitle(session: AssignmentSession) {
  return [formatChineseDate(session.date), session.time, session.name, categoryLabel(session)].filter(Boolean).join(' · ');
}

watch(months, values => {
  if (month.value && !values.includes(month.value)) month.value = '';
});
watch([() => props.sessions, month], () => setPage(0));
</script>

<template>
  <EmptyState v-if="!summaryView && !sessions.length" :title="trainingView ? '暂无逐场训练记录' : '暂无逐场任务记录'"
    :description="trainingView ? '已登记考勤的训练会在这里显示。可以调整训练类别或切换学期。' : '有保存名单或已登记考勤的任务会在这里显示。可以调整任务类型或切换学期。'" />
  <template v-else>
    <div v-if="!summaryView" class="matrix-tools">
      <p class="matrix-instructions">横向滚动查看场次，最新场次在左。<span><b>—</b> 无记录</span></p>
      <div class="matrix-navigation">
        <label class="matrix-month"><span>月份</span>
          <select v-model="month">
            <option value="">全部月份</option>
            <option v-for="value in months" :key="value" :value="value">{{ monthLabel(value) }}</option>
          </select>
        </label>
        <div class="matrix-pages" role="group" aria-label="按时间翻看场次">
          <button v-if="pageCount > 1" type="button" class="secondary-button" aria-label="查看更新场次" title="查看更新场次"
            :disabled="page === 0" @click="setPage(page - 1)"><IconChevronLeft :size="18" aria-hidden="true" /></button>
          <span class="matrix-page-count" role="status">
            <template v-if="pageCount > 1">{{ pageStart + 1 }}–{{ pageEnd }} / </template>{{ filteredSessions.length }} 场
          </span>
          <button v-if="pageCount > 1" type="button" class="secondary-button" aria-label="查看更早场次" title="查看更早场次"
            :disabled="page === pageCount - 1" @click="setPage(page + 1)"><IconChevronRight :size="18" aria-hidden="true" /></button>
        </div>
      </div>
    </div>

    <div ref="viewport" class="matrix-viewport" role="region" :aria-label="tableName + '滚动区域'" tabindex="0">
      <table class="assignment-table" :class="{ 'assignment-summary-table': summaryView }" :aria-label="tableName">
        <thead>
          <tr>
            <th scope="col" class="matrix-person">队员</th>
            <template v-if="summaryView">
              <th scope="col" class="matrix-summary-heading">训练出勤</th>
              <th scope="col" class="matrix-summary-heading">任务安排</th>
              <th scope="col" class="matrix-summary-heading">实际出任务</th>
            </template>
            <template v-else>
              <th scope="col" class="matrix-count">
                {{ trainingView ? '出勤 / 已登记' : '已出＋待出' }}
                <small>学期小计</small>
              </th>
              <th v-for="item in shownSessions" :key="item.id" scope="col" class="matrix-session" :title="sessionTitle(item)">
                <div class="matrix-session-date">
                  <time :datetime="item.date">{{ formatChineseMonthDay(item.date) }}</time>
                  <span v-if="item.pending">待出</span>
                </div>
                <strong>{{ item.name }}</strong>
                <small>{{ item.time ? item.time + ' · ' : '' }}{{ categoryLabel(item) }}</small>
              </th>
            </template>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ member, info, cells } in rows" :key="member.id">
            <th scope="row" class="matrix-person" :title="info">
              <strong>{{ member.displayName }}</strong>
              <small>{{ info }}</small>
              <small v-if="!summaryView" class="matrix-mini-count">
                <template v-if="trainingView">出勤 {{ member.training.attended }}/{{ member.training.recorded }}</template>
                <template v-else>已出 {{ member.task.attended }} · 待出 {{ member.task.pending }}</template>
              </small>
            </th>
            <template v-if="summaryView">
              <td>
                <template v-if="member.trainingRate !== null">
                  <strong>{{ member.training.attended }} / {{ member.training.recorded }} 次</strong>
                  <span class="matrix-rate">{{ percentage.format(member.trainingRate) }}</span>
                  <small>请假 {{ member.training.leave }} · 缺勤 {{ member.training.absent }}</small>
                </template>
                <span v-else class="muted">暂无已登记训练</span>
              </td>
              <td>
                <strong>{{ member.task.assigned }} 次</strong>
                <small>待出 {{ member.task.pending }} 次</small>
                <small v-if="member.task.lastAssignedOn">最近安排 {{ formatChineseDate(member.task.lastAssignedOn) }}</small>
              </td>
              <td>
                <strong>{{ member.task.attended }} 次</strong>
                <small>已登记 {{ member.task.recorded }} 次</small>
                <small>已出＋待出 {{ member.total }} 次</small>
              </td>
            </template>
            <template v-else>
              <td class="matrix-count">
                <template v-if="trainingView">
                  <strong v-if="member.training.recorded">{{ member.training.attended }} / {{ member.training.recorded }}</strong>
                  <span v-else class="matrix-blank" aria-label="暂无已登记训练">—</span>
                </template>
                <template v-else>
                  <strong>{{ member.total }}</strong>
                  <small>已出 {{ member.task.attended }} · 待出 {{ member.task.pending }}</small>
                </template>
              </td>
              <td v-for="{ id, badge } in cells" :key="id" class="matrix-state">
                <span v-if="badge" class="matrix-badge" :data-tone="badge.tone" :title="badge.detail">{{ badge.label }}</span>
                <span v-else class="matrix-blank" title="无记录">—</span>
              </td>
            </template>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>

<style scoped>
.matrix-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 11px 0;
}
.matrix-instructions { display: flex; flex-wrap: wrap; gap: 5px 14px; margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.matrix-instructions b { color: var(--ink); font-weight: 600; }
.matrix-navigation, .matrix-month, .matrix-pages { display: flex; align-items: center; gap: 8px; }
.matrix-navigation { flex-wrap: wrap; gap: 8px 14px; }
.matrix-month { color: var(--muted); font-size: 12px; }
.matrix-month select {
  max-width: 100%;
  min-height: 36px;
  padding: 5px 8px;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  color: var(--ink);
  background: var(--surface);
  font: inherit;
}
.matrix-month select:focus-visible, .matrix-viewport:focus-visible { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 2px; }
.matrix-pages button { width: 36px; min-height: 36px; padding: 0; }
.matrix-page-count { min-width: 54px; color: var(--muted); font-size: 12px; text-align: center; white-space: nowrap; }

.matrix-viewport {
  max-width: 100%;
  max-height: clamp(190px, 59vh, 660px);
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 9px;
}
.assignment-table {
  --member-width: 172px;
  --count-width: 114px;
  --session-width: 130px;
  width: max-content;
  min-width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  color: var(--ink);
  background: var(--surface);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.assignment-table :is(th, td) { border-bottom: 1px solid var(--line); border-inline-end: 1px solid var(--line); padding: 9px 12px; }
.assignment-table :is(th, td):last-child { border-inline-end: 0; }
.assignment-table tbody tr:last-child > * { border-bottom: 0; }
.assignment-table thead th {
  position: sticky;
  z-index: 2;
  inset-block-start: 0;
  background: var(--surface-raised, var(--action-tint));
  font-size: 12px;
  font-weight: 600;
  text-align: start;
}
.assignment-table tbody tr { --matrix-row: var(--surface); }
.assignment-table tbody tr:nth-child(even) { --matrix-row: color-mix(in srgb, var(--surface-raised, var(--surface)) 38%, var(--surface)); }
.assignment-table tbody tr:hover { --matrix-row: color-mix(in srgb, var(--action-tint) 62%, var(--surface)); }
.assignment-table tbody :is(th, td) { background: var(--matrix-row); }
.assignment-table .matrix-person {
  position: sticky;
  z-index: 1;
  inset-inline-start: 0;
  width: var(--member-width);
  min-width: var(--member-width);
  max-width: var(--member-width);
  box-shadow: 2px 0 3px color-mix(in srgb, var(--line) 55%, transparent);
  text-align: start;
}
.assignment-table thead .matrix-person { z-index: 3; }
.matrix-person strong { display: block; overflow-wrap: anywhere; font-size: 14px; }
.assignment-table small { display: block; margin-top: 3px; color: var(--muted); font-size: 11px; font-weight: 400; line-height: 1.4; }
.matrix-person small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.matrix-person .matrix-mini-count { display: none; }
.assignment-table .matrix-count { min-width: var(--count-width); text-align: center; white-space: nowrap; }
.matrix-session { width: var(--session-width); min-width: var(--session-width); max-width: var(--session-width); }
.matrix-session-date { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; color: var(--muted); font-size: 11px; }
.matrix-session-date span { color: var(--info-copy, #275f89); }
.matrix-session strong { display: -webkit-box; margin-top: 4px; overflow: hidden; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: 1.4; }
.matrix-summary-heading { min-width: 150px; }
.matrix-rate { margin-inline-start: 7px; color: var(--muted); font-size: 12px; }
.matrix-state { text-align: center; }
.matrix-badge { display: inline-block; min-width: 42px; padding: 3px 7px; border-radius: 6px; font-size: 12px; line-height: 1.4; white-space: nowrap; }
.matrix-badge[data-tone='present'] { color: var(--success-copy, #21664b); background: var(--success-surface, #e4f3e9); font-weight: 650; }
.matrix-badge[data-tone='late'] { color: var(--warning-copy, #75551a); background: var(--warning-surface, #f9efd6); }
.matrix-badge[data-tone='leave'] { color: var(--info-copy, #275f89); background: var(--info-surface, #e8f1fb); }
.matrix-badge[data-tone='absent'] { color: var(--danger-copy, #a72b38); background: var(--danger-surface, #fae9ec); }
.matrix-badge[data-tone='pending'] { color: var(--ink); background: var(--action-tint); }
.matrix-badge[data-tone='assigned'] { padding: 2px 6px; color: var(--muted); border: 1px solid var(--line); }
.matrix-blank { color: var(--muted); }

@media (max-width: 600px) {
  .matrix-tools { align-items: start; }
  .matrix-navigation { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 7px; width: 100%; }
  .matrix-month { min-width: 0; }
  .matrix-month > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .matrix-month select, .matrix-pages button { min-height: 44px; }
  .matrix-pages button { width: 44px; }
  .assignment-table { --member-width: 104px; --session-width: 94px; }
  .assignment-table :is(th, td) { padding-inline: 8px; }
  .assignment-table .matrix-count { display: none; }
  .matrix-person .matrix-mini-count { display: block; color: var(--ink); }
  .matrix-month select { width: 100%; font-size: 16px; }
}
</style>
