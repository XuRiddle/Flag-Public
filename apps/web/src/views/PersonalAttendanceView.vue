<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { onMounted, ref } from 'vue';
import { api, hasCapability } from '../api';
import DeductionForm from '../components/DeductionForm.vue';
import EmptyState from '../components/EmptyState.vue';
import PersonalAttendanceOverview from '../components/PersonalAttendanceOverview.vue';
import { taskSizeLabels, type TaskSize } from '../task-planner';

interface AttendanceData {
  semester: { name: string } | null;
  counts: { recorded: number; present: number; leave: number; absent: number };
  records: { sessionId: string; name: string; sessionDate: string; sessionType: string; status: string; taskSize?: TaskSize | null; targetGroupName?: string | null }[];
  tasks: { id: string; name: string; sessionDate: string; scheduledAt: string; taskSize: TaskSize; taskNotes: string; location: string; status: string }[];
}
const data = ref<AttendanceData | null>(null);
const groups = ref<Array<{ id: string; name: string; description: string; memberCount: number; status: string }>>([]);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const canDeduct = ref(false);
const showDeduction = ref(false);
const labels: Record<string, string> = { PRESENT: '正常出勤', LEAVE_APPROVED: '已批准请假', LEAVE_PERSONAL: '事假', LEAVE_SICK: '病假', EXPLAINED_LATE: '说明情况后迟到', UNEXCUSED_LATE: '无故迟到', ABSENT: '旷训', EARLY_LEAVE: '早退', TASK_LATE: '任务迟到', TASK_MISSED_DUE_TO_LATE: '因迟到缺席任务' };
async function load() {
  loading.value = true; error.value = '';
  try {
    data.value = await api<AttendanceData>('/attendance/mine');
    groups.value = hasCapability('attendance.read.own') ? await api<typeof groups.value>('/training-groups/mine') : [];
    canDeduct.value = data.value.semester
      ? (await api<{ targets: unknown[] }>('/scoring/deduction-options')).targets.length > 0
      : false;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '考勤记录加载失败'; }
  finally { loading.value = false; }
}
function deducted(_userId: string, message: string) { showDeduction.value = false; notice.value = message; }
function taskTime(value: string) { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)); }
onMounted(load);
</script>

<template>
  <h2 class="visually-hidden">我的考勤</h2>
  <div v-if="notice" class="alert success" role="status">{{ notice }}</div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="load">重试</button></div>
  <div v-else-if="loading" class="loading-panel">正在读取考勤记录…</div>
  <template v-else-if="data">
    <section v-if="groups.length" class="panel personal-training-groups">
      <div class="panel-heading"><h3>我的备赛小组</h3><span class="muted">{{ groups.length }} 个</span></div>
      <article v-for="group in groups" :key="group.id">
        <div class="personal-plan-heading">
          <strong>{{ group.name }}</strong>
          <span>{{ group.memberCount }} 人</span>
          <span class="status-pill" :class="group.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ group.status === 'ACTIVE' ? '使用中' : group.status === 'SEALED' ? '已封存' : '已归档' }}</span>
        </div>
        <p v-if="group.description">{{ group.description }}</p>
      </article>
    </section>
    <section v-if="data.tasks?.length" class="panel personal-task-plans">
      <div class="panel-heading"><h3>我的任务安排</h3><span class="muted">{{ data.tasks.length }} 场未封账</span></div>
      <article v-for="task in data.tasks" :key="task.id">
        <div class="personal-plan-heading">
          <strong>{{ task.name }}</strong>
          <span>{{ taskSizeLabels[task.taskSize] }}</span>
          <span class="status-pill" :class="task.status === 'CLOSED' ? 'cancelled' : 'pending'">{{ task.status === 'CLOSED' ? '待封账' : '按时集合' }}</span>
        </div>
        <p>{{ formatChineseDate(task.sessionDate) }} {{ taskTime(task.scheduledAt) }} · {{ task.location || '地点待定' }}</p>
        <p v-if="task.taskNotes" class="personal-task-notes">{{ task.taskNotes }}</p>
      </article>
    </section>
    <PersonalAttendanceOverview :counts="data.counts" :records="data.records" />
    <section class="panel personal-attendance-records">
      <div class="panel-heading">
        <div class="personal-record-heading"><h3>出勤与请假</h3><span>{{ data.semester?.name || '未启用学期' }}</span></div>
        <button v-if="canDeduct" class="secondary-button" type="button" @click="showDeduction = true">登记职责范围内计分</button>
      </div>
      <EmptyState v-if="!data.records.length" title="暂无已登记考勤" description="请假获批或负责人登记考勤后，会显示在这里。" />
      <div v-else class="data-table-wrap">
        <table class="data-table">
          <thead><tr><th scope="col">日期</th><th scope="col">场次</th><th scope="col">考勤状态</th></tr></thead>
          <tbody>
            <tr v-for="record in data.records" :key="record.sessionId">
              <td><time :datetime="record.sessionDate">{{ formatChineseDate(record.sessionDate) }}</time></td>
              <td>
                <strong>{{ record.name }}</strong>
                <small>{{ record.taskSize ? taskSizeLabels[record.taskSize] : record.sessionType === 'TRAINING' ? '训练' : '任务' }}{{ record.targetGroupName ? ` · ${record.targetGroupName}` : '' }}</small>
              </td>
              <td>
                <span class="status-pill" :class="record.status === 'PRESENT' ? 'approved' : record.status.startsWith('LEAVE_') ? 'pending' : 'rejected'">
                  {{ record.taskSize && record.status === 'PRESENT' ? '正常出任务' : record.taskSize && record.status === 'ABSENT' ? '任务缺勤' : labels[record.status] || record.status }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </template>
  <DeductionForm v-if="showDeduction" @close="showDeduction = false" @saved="deducted" />
</template>

<style scoped>
.personal-training-groups, .personal-task-plans { margin-bottom: 16px; overflow-wrap: anywhere; }
article + article { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
article p { margin: 6px 0 0; color: var(--muted); font-size: 14px; line-height: 1.6; }
.personal-task-notes { white-space: pre-wrap; color: var(--ink); }
.personal-plan-heading, .personal-record-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; color: var(--muted); font-size: 13px; }
.personal-plan-heading strong { color: var(--ink); font-size: 15px; }
.personal-record-heading h3 { color: var(--ink); }
.personal-attendance-records .panel-heading { align-items: center; }
.personal-attendance-records time { font-variant-numeric: tabular-nums; }

@media (max-width: 760px) {
  .personal-attendance-records .data-table { min-width: 0; table-layout: fixed; }
  .personal-attendance-records .status-pill { white-space: normal; line-height: 1.4; }
  .personal-attendance-records .data-table :is(th, td) {
    padding-inline: 8px;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
