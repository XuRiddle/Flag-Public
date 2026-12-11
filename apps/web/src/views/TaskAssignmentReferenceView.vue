<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { IconAdjustments, IconCalendarCheck, IconChevronDown, IconFlag, IconSearch, IconUsers } from '@tabler/icons-vue';
import { displayAccountId } from '../account-display';
import AssignmentReferenceTable from '../components/AssignmentReferenceTable.vue';
import EmptyState from '../components/EmptyState.vue';
import { matchesMemberCategory, memberCategories, type MemberCategory } from '../member-profile';
import { summarizeAssignment, taskTypes, trainingTypes, type AssignmentMember, type AssignmentSession, type AssignmentView,
  type TaskType, type TrainingType } from '../task-assignment';
import { useParticipationReport } from '../use-participation-report';

type SortField = 'total' | 'assigned' | 'attended' | 'name';
const { semesters, selectedSemesterId, members, report, loading, error, canView, load } =
  useParticipationReport<AssignmentMember, { sessions?: AssignmentSession[] }>('/participation-statistics/task-assignment');

const views = [
  { id: 'TASK', label: '任务逐场', icon: IconFlag },
  { id: 'TRAINING', label: '训练逐场', icon: IconCalendarCheck },
  { id: 'SUMMARY', label: '队员汇总', icon: IconUsers },
] as const;
const view = ref<AssignmentView>('TASK');
const search = ref('');
const memberCategoriesByView = reactive<Record<AssignmentView, MemberCategory>>({ TASK: 'formal', TRAINING: '', SUMMARY: '' });
const trainingType = ref<TrainingType | ''>('');
const taskType = ref<TaskType | ''>('');
const sort = ref<SortField>('total');
const candidatesOnly = ref(true);
const matrixAvailable = computed(() => Array.isArray(report.value?.sessions));
const activeView = computed(() => matrixAvailable.value ? view.value : 'SUMMARY');
const memberCategory = computed({
  get: () => memberCategoriesByView[activeView.value],
  set: (category: MemberCategory) => { memberCategoriesByView[activeView.value] = category; },
});
const selectedCategoryLabel = computed(() => memberCategories.find((item) => item.value === memberCategory.value)?.label);
const sessionColumns = computed(() => (report.value?.sessions ?? []).filter(session => {
  if (session.kind !== activeView.value) return false;
  return session.kind === 'TRAINING' ? !trainingType.value || session.category === trainingType.value
    : !taskType.value || session.category === taskType.value;
}));
const quickFilters = computed(() => [memberCategory.value, trainingType.value, taskType.value, sort.value !== 'total'].filter(Boolean).length);
const currentSemester = computed(() => semesters.value.some(item => item.id === selectedSemesterId.value && item.isActive));
const collator = new Intl.Collator('zh-CN', { numeric: true });

const visibleMembers = computed(() => {
  const query = search.value.trim().toLowerCase();
  return members.value
    .filter(member => (!currentSemester.value || !candidatesOnly.value || member.taskCandidate)
      && matchesMemberCategory(member.memberType, memberCategory.value)
      && (!query || [member.displayName, member.username, displayAccountId(member.username), member.orgUnit ?? '']
        .some(value => value.toLowerCase().includes(query))))
    .map(member => summarizeAssignment(member, trainingType.value, taskType.value))
    .sort((left, right) => {
      const byName = collator.compare(left.displayName, right.displayName) || collator.compare(left.username, right.username);
      const field = sort.value;
      if (field === 'name') return byName;
      const primary = field === 'total' ? left.total - right.total : left.task[field] - right.task[field];
      return primary || left.task.attended - right.task.attended || left.task.assigned - right.task.assigned || byName;
    });
});

const totalsRange = computed(() => {
  const totals = visibleMembers.value.map(member => member.total);
  if (!totals.length) return '';
  const minimum = Math.min(...totals);
  const maximum = Math.max(...totals);
  return minimum === maximum ? String(minimum) : minimum + '–' + maximum;
});
</script>

<template>
  <section class="page-heading-row assignment-heading">
    <div>
      <h2>任务安排参考</h2>
      <p>逐场查看队员出勤，结合已出和待出次数安排人选。</p>
    </div>
  </section>
  <p v-if="!canView" class="alert error" role="alert">当前账号没有查看任务安排参考的权限。</p>
  <section v-else class="panel assignment-panel" aria-label="训练与任务安排" :aria-busy="loading">
    <div class="assignment-main-filters">
      <label class="field-label">
        <span>学期</span>
        <select :value="selectedSemesterId" :disabled="!semesters.length" @change="load(($event.target as HTMLSelectElement).value)">
          <option v-if="!selectedSemesterId" value="" disabled>{{ loading ? '读取中…' : '暂无学期' }}</option>
          <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
            {{ semester.name }}{{ semester.isActive ? '（当前）' : '' }}
          </option>
        </select>
      </label>
      <label class="field-label">
        <span>搜索队员</span>
        <span class="assignment-search"><IconSearch :size="17" aria-hidden="true" />
          <input v-model="search" type="search" placeholder="姓名、账号或组别" />
        </span>
      </label>
    </div>
    <div class="assignment-options">
      <label v-if="currentSemester" class="assignment-candidates"><input v-model="candidatesOnly" type="checkbox" />仅看当前任务候选</label>
      <details class="assignment-definitions">
        <summary>统计口径</summary>
        <ul>
          <li>训练按已开始且已登记考勤的场次计算。迟到、早退计入出勤，请假和缺勤计入已登记场次。</li>
          <li>任务安排来自已保存名单。「待出」是尚未开始的开放场次，「未登记」表示已在名单中，暂无考勤。</li>
          <li>实际出任务按已开始场次的到场考勤计算。没有名单的旧任务仍可显示已登记的考勤。已取消场次不计入。</li>
          <li>逐场表的月份仅筛选场次列。左侧小计与队员汇总按整个学期及所选类别统计。</li>
          <li>当前任务候选按今日的任务发布规则筛选，发布时以实际任务日期为准。</li>
        </ul>
      </details>
    </div>
    <details class="assignment-advanced">
      <summary><IconAdjustments :size="17" aria-hidden="true" /><strong>筛选与排序</strong>
        <span v-if="quickFilters">已选 {{ quickFilters }} 项<template v-if="memberCategory">，{{ selectedCategoryLabel }}</template></span>
        <IconChevronDown class="assignment-disclosure" :size="17" aria-hidden="true" />
      </summary>
      <div class="assignment-extra-filters">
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
          <span>队员排序</span>
          <select v-model="sort">
            <option value="total">已出＋待出（从少到多）</option>
            <option value="assigned">安排次数（从少到多）</option>
            <option value="attended">实际出任务（从少到多）</option>
            <option value="name">按姓名</option>
          </select>
        </label>
      </div>
    </details>

    <div class="assignment-results">
      <nav v-if="matrixAvailable" class="section-tabs section-tabs-three-columns" aria-label="任务安排参考栏目">
        <button v-for="choice in views" :key="choice.id" type="button" :aria-pressed="activeView === choice.id"
          @click="view = choice.id"><component :is="choice.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />{{ choice.label }}</button>
      </nav>
      <p v-if="!loading && !error && members.length" class="assignment-counts" role="status">
        <span>显示 <strong>{{ visibleMembers.length }}</strong> / {{ members.length }} 人</span>
        <span v-if="totalsRange && activeView !== 'TRAINING'">已出＋待出 <strong>{{ totalsRange }} 次</strong></span>
      </p>
    </div>

    <div v-if="loading" class="loading-panel" role="status">正在读取任务安排参考…</div>
    <div v-else-if="error">
      <p class="alert error" role="alert">{{ error }}</p>
      <button class="secondary-button" type="button" @click="load()">重试</button>
    </div>
    <EmptyState v-else-if="!selectedSemesterId" title="暂无可查看的学期" description="启用学期后即可查看训练与任务情况。" />
    <EmptyState v-else-if="!members.length" title="本学期暂无队员" :description="semesters.length > 1 ? '可以选择其他学期查看。' : '当前查看范围内暂无队员。'" />
    <template v-else>
      <EmptyState v-if="!visibleMembers.length" title="没有符合条件的队员"
        :description="currentSemester && candidatesOnly ? '可取消「仅看当前任务候选」，或调整队员类别和关键词。' : '请调整队员类别或搜索关键词。'" />
      <p v-if="!matrixAvailable" class="assignment-legacy">当前服务提供队员汇总。逐场表随服务更新显示。</p>
      <div v-show="!!visibleMembers.length">
        <AssignmentReferenceTable :members="visibleMembers" :sessions="sessionColumns" :view="activeView" :current-semester="currentSemester" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.assignment-heading { margin-bottom: 18px; }
.assignment-panel { min-width: 0; color: var(--ink); }
.assignment-main-filters, .assignment-extra-filters { display: grid; gap: 10px 14px; }
.assignment-main-filters { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); }
.assignment-extra-filters { grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 0 12px 12px; }
.assignment-panel .field-label { min-width: 0; margin: 0; }
.assignment-panel .field-label :is(select, input) { min-width: 0; min-height: 44px; }
.assignment-search { display: grid; position: relative; }
.assignment-search svg { position: absolute; inset-inline-start: 11px; inset-block-start: 50%; color: var(--muted); transform: translateY(-50%); pointer-events: none; }
.assignment-search input { padding-inline-start: 36px; }
.assignment-options { display: flex; flex-wrap: wrap; gap: 5px 16px; align-items: start; margin: 9px 0 4px; font-size: 13px; color: var(--muted); }
.assignment-candidates { display: inline-flex; align-items: center; min-height: 44px; gap: 7px; color: var(--ink); cursor: pointer; }
.assignment-candidates input { margin: 0; width: 16px; height: 16px; accent-color: var(--action-accent); }
.assignment-definitions summary { width: fit-content; min-height: 44px; padding-block: 12px; color: var(--muted); cursor: pointer; }
.assignment-definitions ul { margin: 0 0 12px; padding-inline-start: 18px; line-height: 1.8; }
.assignment-advanced { border: 1px solid var(--line); border-radius: 8px; }
.assignment-advanced summary { display: flex; align-items: center; gap: 7px; min-height: 44px; padding: 7px 12px; color: var(--ink); cursor: pointer; font-size: 13px; }
.assignment-advanced summary::-webkit-details-marker { display: none; }
.assignment-advanced summary > span { color: var(--muted); font-size: 12px; }
.assignment-disclosure { margin-inline-start: auto; }
.assignment-advanced[open] .assignment-disclosure { transform: rotate(180deg); }
.assignment-results { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 14px; margin: 16px 0 8px; }
.assignment-results .section-tabs { margin: 0; }
.assignment-counts { display: flex; flex-wrap: wrap; margin: 0; gap: 6px 14px; color: var(--muted); font-size: 13px; }
.assignment-counts strong { color: var(--ink); }
.assignment-legacy { color: var(--muted); font-size: 13px; }

@media (max-width: 860px) {
  .assignment-extra-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .assignment-main-filters { grid-template-columns: minmax(0, 1fr); }
  .assignment-options { gap: 2px 13px; }
  .assignment-panel .field-label :is(select, input) { font-size: 16px; }
}
</style>
