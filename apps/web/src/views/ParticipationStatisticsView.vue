<script setup lang="ts">
import { computed, ref } from 'vue';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import { matchesMemberCategory, memberCategories, memberLabels, type MemberCategory } from '../member-profile';
import type { MemberType } from '../types';
import { useParticipationReport } from '../use-participation-report';

interface MemberStatistics {
  id: string;
  displayName: string;
  username: string;
  orgUnit: string | null;
  memberType: MemberType;
  trainingRecorded: number;
  trainingAttended: number;
  trainingAbsent: number;
  leaveCount: number;
  taskRecorded: number;
  taskAttended: number;
}

type SortField = 'name' | 'trainingAttended' | 'rate' | 'leaveCount' | 'trainingAbsent' | 'taskAttended';

const { semesters, selectedSemesterId, members, loading, error, canView, load } =
  useParticipationReport<MemberStatistics>('/participation-statistics');
const search = ref('');
const memberCategory = ref<MemberCategory>('');
const sortField = ref<SortField>('name');
const nameOrder = new Intl.Collator('zh-CN', { numeric: true });
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

function trainingRate(member: MemberStatistics) {
  return member.trainingRecorded ? member.trainingAttended / member.trainingRecorded : null;
}

const visibleMembers = computed(() => {
  const query = search.value.trim().toLowerCase();
  const category = memberCategory.value;
  const field = sortField.value;
  return members.value.filter((member) => matchesMemberCategory(member.memberType, category) && (!query || [
    member.displayName, member.username, displayAccountId(member.username), member.orgUnit ?? '',
  ].some((value) => value.toLowerCase().includes(query)))).map((member) => {
    const rate = trainingRate(member);
    return { ...member, rate, rateLabel: rate === null ? '—' : percent.format(rate) };
  }).sort((left, right) => {
    const nameComparison = nameOrder.compare(left.displayName, right.displayName)
      || nameOrder.compare(left.username, right.username);
    if (field === 'name') return nameComparison;
    if (field === 'rate') return (right.rate ?? -1) - (left.rate ?? -1) || nameComparison;
    return right[field] - left[field] || nameComparison;
  });
});

</script>

<template>
  <section class="page-heading-row">
    <div>
      <h2>队员统计</h2>
      <p>按学期查看每位队员的训练参与、请假和出任务情况。</p>
    </div>
  </section>

  <p v-if="!canView" class="alert error" role="alert">当前账号没有查看队员统计的权限。</p>
  <section v-else class="panel participation-panel" aria-label="队员参与情况" :aria-busy="loading">
    <div class="participation-controls">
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
        <span>队员类别</span>
        <select v-model="memberCategory">
          <option v-for="category in memberCategories" :key="category.value" :value="category.value">{{ category.label }}</option>
        </select>
      </label>
      <label class="field-label">
        <span>搜索队员</span>
        <input v-model="search" type="search" placeholder="姓名、账号或组别" />
      </label>
      <label class="field-label">
        <span>排序</span>
        <select v-model="sortField">
          <option value="name">姓名</option>
          <option value="trainingAttended">实际参训从多到少</option>
          <option value="rate">训练参与率从高到低</option>
          <option value="leaveCount">请假次数从多到少</option>
          <option value="trainingAbsent">训练缺勤从多到少</option>
          <option value="taskAttended">实际出任务从多到少</option>
        </select>
      </label>
    </div>

    <details class="participation-definitions">
      <summary>统计口径</summary>
      <ul>
        <li>只统计已开始且已保存考勤的训练和任务，包含系统自动登记。没有开始时间的旧场次从北京时间次日计入。已取消场次不计入。</li>
        <li>实际参训和出任务均按到场考勤计数，迟到、早退但实际到场也计入。</li>
        <li>训练参与率为实际参训次数除以已登记训练次数。已登记次数包含请假和缺勤，无记录时显示「—」。</li>
        <li>请假次数按训练和任务考勤中记为请假的场次计算，包含手动登记的请假。</li>
      </ul>
    </details>

    <div v-if="loading" class="loading-panel" role="status">正在读取队员统计…</div>
    <div v-else-if="error" class="participation-error">
      <p class="alert error" role="alert">{{ error }}</p>
      <button type="button" class="secondary-button" @click="load()">重试</button>
    </div>
    <EmptyState v-else-if="!selectedSemesterId" title="暂无学期可统计" description="创建学期后，即可查看该学期的队员统计。" />
    <EmptyState v-else-if="!members.length" title="本学期暂无队员" :description="semesters.length > 1 ? '可以选择其他学期查看。' : '当前查看范围内暂无队员。'" />
    <template v-else>
      <p class="participation-count" role="status">显示 {{ visibleMembers.length }} / {{ members.length }} 人</p>
      <EmptyState v-if="!visibleMembers.length" title="没有符合条件的队员" description="请调整队员类别或搜索关键词。" />
      <template v-else>
        <div class="participation-table-wrap">
          <table class="data-table participation-table" aria-label="按队员统计的训练和任务参与情况">
            <thead>
              <tr>
                <th scope="col">队员</th>
                <th scope="col">实际参训</th>
                <th scope="col">训练参与率</th>
                <th scope="col">请假次数</th>
                <th scope="col">训练缺勤</th>
                <th scope="col">实际出任务</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="member in visibleMembers" :key="member.id">
                <th scope="row">
                  <strong>{{ member.displayName }}</strong>
                  <small>{{ displayAccountId(member.username) }} · {{ memberLabels[member.memberType] }}<template v-if="member.orgUnit"> · {{ member.orgUnit }}</template></small>
                </th>
                <td><strong>{{ member.trainingAttended }} 次</strong><small>已登记 {{ member.trainingRecorded }} 次</small></td>
                <td>
                  <strong>{{ member.rateLabel }}</strong>
                  <span v-if="member.rate !== null" class="participation-track" aria-hidden="true">
                    <span :style="{ width: `${member.rate * 100}%` }"></span>
                  </span>
                </td>
                <td><strong>{{ member.leaveCount }} 次</strong></td>
                <td><strong>{{ member.trainingAbsent }} 次</strong></td>
                <td><strong>{{ member.taskAttended }} 次</strong><small>已登记 {{ member.taskRecorded }} 次</small></td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul class="participation-cards" aria-label="按队员统计的训练和任务参与情况">
          <li v-for="member in visibleMembers" :key="member.id">
            <h3>{{ member.displayName }}</h3>
            <p>{{ displayAccountId(member.username) }} · {{ memberLabels[member.memberType] }}<template v-if="member.orgUnit"> · {{ member.orgUnit }}</template></p>
            <dl>
              <div><dt>实际参训</dt><dd>{{ member.trainingAttended }} 次 <small>已登记 {{ member.trainingRecorded }} 次</small></dd></div>
              <div><dt>训练参与率</dt><dd>{{ member.rateLabel }}</dd></div>
              <div><dt>请假次数</dt><dd>{{ member.leaveCount }} 次</dd></div>
              <div><dt>训练缺勤</dt><dd>{{ member.trainingAbsent }} 次</dd></div>
              <div><dt>实际出任务</dt><dd>{{ member.taskAttended }} 次 <small>已登记 {{ member.taskRecorded }} 次</small></dd></div>
            </dl>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.participation-panel { min-width: 0; }
.participation-controls {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, .8fr) minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 14px;
}
.participation-controls .field-label { margin: 0; min-width: 0; }
.participation-definitions { margin-top: 16px; font-size: 13px; color: var(--muted); }
.participation-definitions summary { width: fit-content; color: var(--ink); cursor: pointer; }
.participation-definitions ul { margin: 8px 0 0; padding-inline-start: 20px; line-height: 1.8; }
.participation-count { margin: 18px 0 10px; color: var(--muted); font-size: 13px; }
.participation-error { margin-top: 18px; }
.participation-table-wrap { overflow-x: auto; }
.participation-table { width: 100%; min-width: 580px; font-variant-numeric: tabular-nums; }
.participation-table :is(th, td) { padding: 13px 10px; }
.participation-table thead th { color: var(--ink); background: var(--surface-raised, var(--action-tint)); }
.participation-table tbody :is(th, td) {
  color: var(--ink);
  background: var(--surface);
  border-bottom: 1px solid var(--line);
  vertical-align: top;
  text-align: left;
  font-size: 13px;
}
.participation-table tbody :is(th, td) strong { color: var(--ink); }
.participation-table tbody small { display: block; margin-top: 4px; color: var(--muted); font-size: 12px; }
.participation-table tbody th { min-width: 120px; white-space: normal; overflow-wrap: anywhere; }
.participation-table tbody td { white-space: nowrap; }
.participation-track {
  display: block;
  width: min(90px, 100%);
  height: 5px;
  margin-top: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--navy-100);
}
.participation-track span { display: block; height: 100%; border-radius: inherit; background: var(--navy-900); }
.participation-cards { display: none; }

@media (max-width: 1120px) {
  .participation-controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 760px) {
  .participation-table-wrap { display: none; }
  .participation-cards { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
  .participation-cards li {
    min-width: 0;
    padding: 14px;
    border: 1px solid var(--line);
    border-radius: 9px;
    color: var(--ink);
    background: var(--surface-raised, var(--surface));
  }
  .participation-cards h3 { margin: 0; font-size: 15px; overflow-wrap: anywhere; }
  .participation-cards p { margin: 4px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  .participation-cards dl {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin: 12px 0 0;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .participation-cards dt { color: var(--muted); font-size: 12px; }
  .participation-cards dd { margin: 3px 0 0; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .participation-cards dd small { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
}

@media (max-width: 560px) {
  .participation-controls { grid-template-columns: minmax(0, 1fr); gap: 10px; }
}
</style>
