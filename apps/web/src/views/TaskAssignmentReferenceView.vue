<script setup lang="ts">
import { computed, ref } from 'vue';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import { formatChineseDate } from '../date-display';
import { matchesMemberCategory, memberCategories, memberLabels, type MemberCategory } from '../member-profile';
import { taskSizeLabels } from '../task-planner';
import { trainingPeriodLabels } from '../training-planner';
import type { MemberType } from '../types';
import { useParticipationReport } from '../use-participation-report';

const trainingTypes = {
  WEEKDAY: trainingPeriodLabels.WEEKDAY, WEEKEND: trainingPeriodLabels.WEEKEND,
  SPECIAL: trainingPeriodLabels.SPECIAL, COMPETITION: '备赛训练',
};
const taskTypes = { ...taskSizeLabels, UNSIZED: '旧任务' };
type TrainingType = keyof typeof trainingTypes;
type TaskType = keyof typeof taskTypes;
type SortField = 'total' | 'assigned' | 'attended';

interface TrainingCounts {
  recorded: number;
  attended: number;
  leave: number;
  absent: number;
}
interface TaskCounts {
  assigned: number;
  pending: number;
  recorded: number;
  attended: number;
  lastAssignedOn: string | null;
}
interface AssignmentMember {
  id: string;
  displayName: string;
  username: string;
  memberType: MemberType;
  orgUnit: string | null;
  taskCandidate: boolean;
  training: Partial<Record<TrainingType, TrainingCounts>>;
  task: Partial<Record<TaskType, TaskCounts>>;
}

const { semesters, selectedSemesterId, members, loading, error, canView, load } =
  useParticipationReport<AssignmentMember>('/participation-statistics/task-assignment');
const search = ref('');
const memberCategory = ref<MemberCategory>('');
const trainingType = ref<TrainingType | ''>('');
const taskType = ref<TaskType | ''>('');
const sort = ref<SortField>('total');
const candidatesOnly = ref(true);
const currentSemester = computed(() => semesters.value.some((item) => item.id === selectedSemesterId.value && item.isActive));
const collator = new Intl.Collator('zh-CN', { numeric: true });
const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

function summarize(member: AssignmentMember) {
  const training: TrainingCounts = { recorded: 0, attended: 0, leave: 0, absent: 0 };
  for (const counts of trainingType.value ? [member.training[trainingType.value]] : Object.values(member.training)) {
    if (!counts) continue;
    training.recorded += counts.recorded;
    training.attended += counts.attended;
    training.leave += counts.leave;
    training.absent += counts.absent;
  }

  const task: TaskCounts = { assigned: 0, pending: 0, recorded: 0, attended: 0, lastAssignedOn: null };
  for (const counts of taskType.value ? [member.task[taskType.value]] : Object.values(member.task)) {
    if (!counts) continue;
    task.assigned += counts.assigned;
    task.pending += counts.pending;
    task.recorded += counts.recorded;
    task.attended += counts.attended;
    if (counts.lastAssignedOn && (!task.lastAssignedOn || counts.lastAssignedOn > task.lastAssignedOn)) {
      task.lastAssignedOn = counts.lastAssignedOn;
    }
  }
  return {
    ...member, training, task,
    trainingRate: training.recorded ? training.attended / training.recorded : null,
    total: task.attended + task.pending,
  };
}

const visibleMembers = computed(() => {
  const query = search.value.trim().toLowerCase();
  return members.value
    .filter((member) => (!currentSemester.value || !candidatesOnly.value || member.taskCandidate)
      && matchesMemberCategory(member.memberType, memberCategory.value)
      && (!query || [member.displayName, member.username, displayAccountId(member.username), member.orgUnit ?? '']
        .some((value) => value.toLowerCase().includes(query))))
    .map(summarize)
    .sort((left, right) => {
      const field = sort.value;
      const primary = field === 'total' ? left.total - right.total : left.task[field] - right.task[field];
      return primary || left.task.attended - right.task.attended || left.task.assigned - right.task.assigned
        || collator.compare(left.displayName, right.displayName) || collator.compare(left.username, right.username);
    });
});

const totalsRange = computed(() => {
  const totals = visibleMembers.value.map((member) => member.total);
  if (!totals.length) return '';
  const min = Math.min(...totals);
  const max = Math.max(...totals);
  return min === max ? String(min) : min + '–' + max;
});
const maxAssigned = computed(() => Math.max(1, ...visibleMembers.value.map(({ task }) => task.assigned)));
</script>

<template>
  <section class="page-heading-row">
    <div>
      <h2>任务安排参考</h2>
      <p>比较队员的训练出勤、实际出任务和待出任务，方便均衡安排人选。</p>
    </div>
  </section>
  <p v-if="!canView" class="alert error" role="alert">当前账号没有查看任务安排参考的权限。</p>
  <section v-else class="panel assignment-panel" aria-label="按队员查看训练与任务安排" :aria-busy="loading">
    <div class="assignment-filters">
      <label class="field-label assignment-wide-field">
        <span>学期</span>
        <select :value="selectedSemesterId" :disabled="!semesters.length" @change="load(($event.target as HTMLSelectElement).value)">
          <option v-if="!selectedSemesterId" value="" disabled>{{ loading ? '读取中…' : '暂无学期' }}</option>
          <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
            {{ semester.name }}{{ semester.isActive ? '（当前）' : '' }}
          </option>
        </select>
      </label>
      <label class="field-label assignment-wide-field">
        <span>搜索队员</span>
        <input v-model="search" type="search" placeholder="姓名、账号或组别" />
      </label>
      <label class="field-label">
        <span>队员类别</span>
        <select v-model="memberCategory">
          <option v-for="option in memberCategories" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </label>
      <label class="field-label">
        <span>训练类别</span>
        <select v-model="trainingType">
          <option value="">全部训练</option>
          <option v-for="(label, value) in trainingTypes" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label class="field-label">
        <span>任务类型</span>
        <select v-model="taskType">
          <option value="">全部任务</option>
          <option v-for="(label, value) in taskTypes" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label class="field-label">
        <span>排序（从少到多）</span>
        <select v-model="sort">
          <option value="total">已出＋待出</option>
          <option value="assigned">安排次数</option>
          <option value="attended">实际出任务</option>
        </select>
      </label>
    </div>
    <div class="assignment-options">
      <label v-if="currentSemester" class="assignment-candidates"><input v-model="candidatesOnly" type="checkbox" />仅看当前任务候选</label>
      <details class="assignment-definitions">
        <summary>统计口径</summary>
        <ul>
          <li>训练出勤按已开始且已登记考勤的训练计算。迟到、早退计入出勤，请假和缺勤计入已登记场次。</li>
          <li>任务安排取保存的任务名单。待出任务是名单内尚未开始且仍开放的场次。最近安排显示已开始场次的最近日期。</li>
          <li>实际出任务取已开始场次的到场考勤。旧任务没有保存名单时，仍可统计实际出任务。已取消场次不计入。</li>
          <li>当前任务候选按今日的任务发布名单规则筛选，发布时按实际任务日期复核。</li>
        </ul>
      </details>
    </div>
    <div v-if="loading" class="loading-panel" role="status">正在读取任务安排参考…</div>
    <div v-else-if="error">
      <p class="alert error" role="alert">{{ error }}</p>
      <button class="secondary-button" type="button" @click="load()">重试</button>
    </div>
    <EmptyState v-else-if="!selectedSemesterId" title="暂无可查看的学期" description="启用学期后即可查看训练与任务情况。" />
    <EmptyState v-else-if="!members.length" title="本学期暂无队员" :description="semesters.length > 1 ? '可以选择其他学期查看。' : '当前查看范围内暂无队员。'" />
    <template v-else>
      <div class="assignment-results" role="status">
        <span>显示 {{ visibleMembers.length }} / {{ members.length }} 人</span>
        <span v-if="totalsRange">已出＋待出 <strong>{{ totalsRange }} 次</strong></span>
      </div>
      <EmptyState v-if="!visibleMembers.length" title="没有符合条件的队员"
        :description="currentSemester && candidatesOnly ? '可取消「仅看当前任务候选」，或调整队员类别和关键词。' : '请调整队员类别或搜索关键词。'" />
      <template v-else>
        <div class="assignment-header" aria-hidden="true">
          <span>队员</span>
          <div class="assignment-metrics"><span>训练出勤</span><span>任务安排</span><span>实际出任务</span></div>
        </div>
        <ul class="assignment-rows" role="list">
          <li v-for="member in visibleMembers" :key="member.id" class="assignment-row">
            <div class="assignment-member">
              <h3>{{ member.displayName }}</h3>
              <p>{{ displayAccountId(member.username) }} · {{ memberLabels[member.memberType] }}<template v-if="member.orgUnit"> · {{ member.orgUnit }}</template></p>
              <p v-if="currentSemester && !member.taskCandidate">非当前任务候选</p>
            </div>
            <dl class="assignment-metrics">
              <div class="assignment-training">
                <dt>训练出勤</dt>
                <dd v-if="member.trainingRate !== null">
                  <strong>{{ member.training.attended }} / {{ member.training.recorded }} 次</strong>
                  <span class="assignment-rate">{{ percentage.format(member.trainingRate) }}</span>
                  <span class="assignment-track" aria-hidden="true"><span :style="{ width: (member.trainingRate * 100) + '%' }"></span></span>
                  <small>请假 {{ member.training.leave }} · 缺勤 {{ member.training.absent }}</small>
                </dd>
                <dd v-else class="assignment-empty-training">暂无已登记训练</dd>
              </div>
              <div>
                <dt>任务安排</dt>
                <dd>
                  <strong>{{ member.task.assigned }} 次</strong>
                  <span class="assignment-track" aria-hidden="true"><span :style="{ width: (member.task.assigned / maxAssigned * 100) + '%' }"></span></span>
                  <small>待出 {{ member.task.pending }} 次</small>
                  <small v-if="member.task.lastAssignedOn">最近安排 {{ formatChineseDate(member.task.lastAssignedOn) }}</small>
                </dd>
              </div>
              <div>
                <dt>实际出任务</dt>
                <dd>
                  <strong>{{ member.task.attended }} 次</strong>
                  <small>已登记 {{ member.task.recorded }} 次</small>
                  <small>已出＋待出 {{ member.total }} 次</small>
                </dd>
              </div>
            </dl>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.assignment-panel { min-width: 0; }
.assignment-filters {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 12px 14px;
}
.assignment-filters .field-label { min-width: 0; margin: 0; }
.assignment-options { display: flex; flex-wrap: wrap; gap: 9px 20px; margin: 16px 0; font-size: 13px; color: var(--muted); }
.assignment-candidates { display: inline-flex; align-items: center; align-self: start; gap: 7px; color: var(--ink); cursor: pointer; }
.assignment-candidates input { margin: 0; width: 16px; height: 16px; accent-color: var(--navy-900); }
.assignment-definitions summary { width: fit-content; color: var(--ink); cursor: pointer; }
.assignment-definitions ul { margin: 8px 0 0; padding-inline-start: 18px; line-height: 1.8; }
.assignment-results { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 10px 0; color: var(--muted); font-size: 13px; }
.assignment-results strong { color: var(--ink); }
.assignment-header, .assignment-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2.6fr);
  gap: 14px;
  padding: 13px 12px;
}
.assignment-header {
  color: var(--ink);
  background: var(--surface-raised, var(--action-tint));
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
}
.assignment-rows { margin: 0; padding: 0; list-style: none; }
.assignment-row { border-bottom: 1px solid var(--line); font-size: 13px; font-variant-numeric: tabular-nums; }
.assignment-member h3 { margin: 0; color: var(--ink); font-size: 14px; overflow-wrap: anywhere; }
.assignment-member p { margin: 4px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.assignment-metrics { display: grid; grid-template-columns: 1fr 1fr .85fr; gap: 14px; margin: 0; }
.assignment-metrics > div { min-width: 0; }
.assignment-metrics dt { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.assignment-metrics dd { margin: 0; color: var(--ink); }
.assignment-metrics dd small { display: block; margin-top: 4px; color: var(--muted); font-size: 12px; }
.assignment-rate { margin-left: 6px; color: var(--muted); font-size: 12px; }
.assignment-metrics .assignment-empty-training { color: var(--muted); }
.assignment-track { display: block; width: min(100%, 135px); height: 5px; margin-top: 5px; border-radius: 999px; background: var(--navy-100); }
.assignment-track span { display: block; height: 100%; border-radius: inherit; background: var(--navy-900); }

@media (max-width: 820px) {
  .assignment-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .assignment-header { display: none; }
  .assignment-rows { display: grid; gap: 10px; }
  .assignment-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 13px;
    background: var(--surface-raised, var(--surface));
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  .assignment-metrics { padding-top: 10px; border-top: 1px solid var(--line); }
  .assignment-metrics dt { position: static; width: auto; height: auto; margin-bottom: 3px; clip-path: none; color: var(--muted); font-size: 12px; }
}
@media (max-width: 520px) {
  .assignment-filters { gap: 9px; }
  .assignment-wide-field { grid-column: 1 / -1; }
  .assignment-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .assignment-training { grid-column: 1 / -1; }
}
</style>
