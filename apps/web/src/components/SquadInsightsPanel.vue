<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { displayAccountId } from '../account-display';
import { computed, onMounted, ref } from 'vue';
import { api, session } from '../api';
import EmptyState from './EmptyState.vue';

interface Captain {
  id: string;
  username: string;
  displayName: string;
}

interface MemberMetrics {
  userId: string;
  approvedLeaveCount: number;
  pendingLeaveCount: number;
  rejectedLeaveCount: number;
  leavePoints: number;
  score: number;
  attendanceCount: number;
  presentCount: number;
  approvedLeaveAttendanceCount: number;
  attendanceAlertCount: number;
  activeLoanCount: number;
  overdueLoanCount: number;
  activeLoanItemCount: number;
  pendingLoanRequestCount: number;
}

interface InsightMember {
  membershipId: string;
  squadId: string;
  joinedAt: string;
  userId: string;
  username: string;
  displayName: string;
  memberType: string;
  gradeLabel: string | null;
  orgUnit: string | null;
  metrics: MemberMetrics;
}

interface InsightSquad {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  traineeSquadronCode: string;
  traineeSquadronName: string;
  captains: Captain[];
  members: InsightMember[];
  summary: {
    memberCount: number;
    pendingLeaveCount: number;
    attendanceAlertCount: number;
    activeLoanCount: number;
  };
}

interface InsightContext {
  semester: { id: string; name: string; status: string } | null;
  canViewAll: boolean;
  squads: InsightSquad[];
}

interface LeaveDetail {
  id: string;
  trainingDate: string;
  trainingPeriod: string;
  leaveType: 'PUBLIC' | 'PRIVATE' | 'SICK' | 'PERSONAL';
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
  approverName: string | null;
  routingLabel: string;
}

interface AttendanceDetail {
  id: string;
  sessionDate: string;
  sessionName: string;
  sessionType: 'TRAINING' | 'TASK';
  trainingPeriod: string;
  status: string;
  notes: string | null;
}

interface LoanDetail {
  id: string;
  purpose: string;
  status: string;
  itemSummary: string;
  dueAt: string | null;
  reviewNote?: string | null;
  createdAt?: string;
  borrowedAt?: string;
  returnedAt?: string | null;
}

interface MemberDetail {
  semester: { id: string; name: string; status: string };
  member: InsightMember & {
    squadName: string;
    traineeSquadronCode: string;
    traineeSquadronName: string;
  };
  metrics: MemberMetrics;
  leaves: LeaveDetail[];
  attendance: AttendanceDetail[];
  loanRequests: LoanDetail[];
  loans: LoanDetail[];
}

const context = ref<InsightContext | null>(null);
const selectedSquadId = ref('');
const loading = ref(true);
const detailLoading = ref(false);
const error = ref('');
const detail = ref<MemberDetail | null>(null);

const selectedSquad = computed(() =>
  context.value?.squads.find((squad) => squad.id === selectedSquadId.value)
    ?? context.value?.squads[0]
    ?? null,
);

const leaveLabels = { PUBLIC: '公假', PRIVATE: '私假', SICK: '病假', PERSONAL: '事假' } as const;
const statusLabels: Record<string, string> = {
  PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回', CANCELLED: '已撤销',
  PRESENT: '正常出勤', LEAVE_APPROVED: '已批准请假', LEAVE_PERSONAL: '事假（人工登记）', LEAVE_SICK: '病假（人工登记）', EXPLAINED_LATE: '说明后迟到',
  UNEXCUSED_LATE: '无故迟到', ABSENT: '旷训', EARLY_LEAVE: '早退',
  TASK_LATE: '任务迟到', TASK_MISSED_DUE_TO_LATE: '因迟到缺席任务',
  DISPATCHED: '已出库', BORROWED: '借用中', PARTIAL: '部分归还', RETURNED: '已归还',
  OVERDUE: '已逾期',
};

function selectSquad(id: string) {
  selectedSquadId.value = id;
  detail.value = null;
}

function metricTone(value: number) {
  return value > 0 ? 'attention' : 'normal';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    context.value = await api<InsightContext>('/squad-insights/context');
    if (!selectedSquadId.value || !context.value.squads.some((item) => item.id === selectedSquadId.value)) {
      selectedSquadId.value = context.value.squads[0]?.id ?? '';
    }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '分队状态看板加载失败';
  } finally {
    loading.value = false;
  }
}

async function openMember(member: InsightMember) {
  if (!selectedSquad.value) return;
  detailLoading.value = true;
  error.value = '';
  try {
    detail.value = await api<MemberDetail>(
      `/squad-insights/squads/${selectedSquad.value.id}/members/${member.userId}`,
    );
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '队员档案加载失败';
  } finally {
    detailLoading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="panel squad-insights-panel">
    <div class="panel-heading">
      <div>
        <p class="eyebrow">分队概览</p>
        <h3>队员状态看板</h3>
        <p>{{ context?.canViewAll ? '查看全部分队，并下钻核对每名队员的训练与物资记录。' : '只显示你当前带领分队内的队员数据。' }}</p>
      </div>
      <span v-if="context?.semester" class="status-pill approved">{{ context.semester.name }}</span>
    </div>

    <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
    <div v-if="loading" class="loading-panel compact">正在汇总请假、考勤、计分与物资记录……</div>
    <EmptyState v-else-if="!context?.squads.length" title="暂无可查看的分队数据" description="建立分队并加入队员后，这里会自动生成状态看板。" />

    <template v-else-if="selectedSquad">
      <div class="squad-insight-tabs" role="tablist" aria-label="选择分队">
        <button
          v-for="squad in context.squads"
          :key="squad.id"
          type="button"
          :class="{ active: squad.id === selectedSquad.id }"
          @click="selectSquad(squad.id)"
        >
          <strong>{{ squad.name }}</strong>
          <small>{{ squad.traineeSquadronCode }} · {{ squad.summary.memberCount }} 人</small>
        </button>
      </div>

      <div class="insight-squad-heading">
        <div>
          <span class="status-pill" :class="selectedSquad.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ selectedSquad.status === 'ACTIVE' ? '使用中' : '已归档' }}</span>
          <h3>{{ selectedSquad.name }}</h3>
          <p>{{ selectedSquad.traineeSquadronName }} · 分队长：{{ selectedSquad.captains.map((captain) => captain.displayName).join('、') }}</p>
        </div>
      </div>

      <div class="insight-summary-grid">
        <article><span>当前队员</span><strong>{{ selectedSquad.summary.memberCount }}</strong><small>本学期有效归属</small></article>
        <article><span>待审批请假</span><strong :class="metricTone(selectedSquad.summary.pendingLeaveCount)">{{ selectedSquad.summary.pendingLeaveCount }}</strong><small>等待负责人处理</small></article>
        <article><span>考勤异常</span><strong :class="metricTone(selectedSquad.summary.attendanceAlertCount)">{{ selectedSquad.summary.attendanceAlertCount }}</strong><small>不含已批准请假</small></article>
        <article><span>未归还借用</span><strong :class="metricTone(selectedSquad.summary.activeLoanCount)">{{ selectedSquad.summary.activeLoanCount }}</strong><small>当前有效借用单</small></article>
      </div>

      <EmptyState v-if="!selectedSquad.members.length" title="该分队暂无队员" description="队员确认入队后，会显示在此看板中。" />
      <div v-else class="data-table-wrap squad-insight-table-wrap">
        <table class="data-table squad-insight-table">
          <thead><tr><th>队员</th><th>请假</th><th v-if="session.user?.role === 'admin'">请假计分</th><th>考勤</th><th v-if="session.user?.role === 'admin'">当前考核分</th><th>礼服与物资</th><th></th></tr></thead>
          <tbody>
            <tr v-for="member in selectedSquad.members" :key="member.userId">
              <td><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }} · {{ member.gradeLabel || '未设置年级' }}</small></td>
              <td><strong>{{ member.metrics.approvedLeaveCount }} 次已批准</strong><small v-if="member.metrics.pendingLeaveCount">{{ member.metrics.pendingLeaveCount }} 次待审批</small><small v-else>无待审批</small></td>
              <td v-if="session.user?.role === 'admin'"><strong :class="{ 'metric-negative': member.metrics.leavePoints < 0 }">{{ member.metrics.leavePoints }} 分</strong><small>含撤销返分</small></td>
              <td><strong>{{ member.metrics.presentCount }}/{{ member.metrics.attendanceCount }} 次正常</strong><small :class="{ 'metric-negative': member.metrics.attendanceAlertCount > 0 }">{{ member.metrics.attendanceAlertCount }} 次异常 · {{ member.metrics.approvedLeaveAttendanceCount }} 次批假</small></td>
              <td v-if="session.user?.role === 'admin'"><strong>{{ member.metrics.score }} 分</strong><small>本学期</small></td>
              <td><strong>{{ member.metrics.activeLoanCount }} 单 / {{ member.metrics.activeLoanItemCount }} 件未还</strong><small :class="{ 'metric-negative': member.metrics.overdueLoanCount > 0 }">{{ member.metrics.overdueLoanCount }} 单逾期 · {{ member.metrics.pendingLoanRequestCount }} 单待处理</small></td>
              <td><button class="secondary-button compact" type="button" :disabled="detailLoading" @click="openMember(member)">查看档案</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>

  <div v-if="detail" class="modal-backdrop" @click.self="detail = null">
    <section class="modal-card wide member-insight-modal">
      <div class="modal-heading">
        <div><p class="eyebrow">队员档案</p><h3>{{ detail.member.displayName }} · 队员档案</h3><p class="modal-subtitle">{{ detail.member.squadName }} · {{ detail.member.gradeLabel || '未设置年级' }}</p></div>
        <button type="button" @click="detail = null">×</button>
      </div>

      <div class="member-detail-summary">
        <article v-if="session.user?.role === 'admin'"><span>当前考核分</span><strong>{{ detail.metrics.score }}</strong><small>本学期</small></article>
        <article><span>已批准请假</span><strong>{{ detail.metrics.approvedLeaveCount }}</strong><small v-if="session.user?.role === 'admin'">净计分 {{ detail.metrics.leavePoints }} 分</small></article>
        <article><span>考勤异常</span><strong>{{ detail.metrics.attendanceAlertCount }}</strong><small>共登记 {{ detail.metrics.attendanceCount }} 次</small></article>
        <article><span>未归还物资</span><strong>{{ detail.metrics.activeLoanItemCount }}</strong><small>{{ detail.metrics.activeLoanCount }} 张借用单</small></article>
      </div>

      <section class="member-detail-section">
        <h4>请假记录 <span>{{ detail.leaves.length }} 条</span></h4>
        <EmptyState v-if="!detail.leaves.length" title="暂无请假记录" description="本学期没有提交过训练请假。" />
        <div v-else class="data-table-wrap"><table class="data-table compact-table"><thead><tr><th>日期</th><th>类型</th><th>原因</th><th>审批</th><th>状态</th></tr></thead><tbody><tr v-for="leave in detail.leaves" :key="leave.id"><td>{{ formatChineseDate(leave.trainingDate) }}</td><td>{{ leaveLabels[leave.leaveType] }}</td><td>{{ leave.reason }}<small v-if="leave.reviewNote">意见：{{ leave.reviewNote }}</small></td><td>{{ leave.approverName || leave.routingLabel }}<small>{{ leave.routingLabel }}</small></td><td><span class="status-pill" :class="leave.status.toLowerCase()">{{ statusLabels[leave.status] }}</span></td></tr></tbody></table></div>
      </section>

      <section class="member-detail-section">
        <h4>考勤记录 <span>{{ detail.attendance.length }} 条</span></h4>
        <EmptyState v-if="!detail.attendance.length" title="暂无考勤记录" description="当前学期还没有登记该队员的考勤。" />
        <div v-else class="data-table-wrap"><table class="data-table compact-table"><thead><tr><th>日期</th><th>场次</th><th>类别</th><th>结果</th><th>说明</th></tr></thead><tbody><tr v-for="record in detail.attendance" :key="record.id"><td>{{ formatChineseDate(record.sessionDate) }}</td><td>{{ record.sessionName }}</td><td>{{ record.sessionType === 'TRAINING' ? '训练' : '任务' }}</td><td><span class="status-pill" :class="record.status === 'PRESENT' ? 'approved' : record.status === 'LEAVE_APPROVED' ? 'pending' : 'rejected'">{{ statusLabels[record.status] || record.status }}</span></td><td>{{ record.notes || '—' }}</td></tr></tbody></table></div>
      </section>

      <section class="member-detail-section">
        <h4>礼服与物资借还</h4>
        <div class="member-loan-columns">
          <div><h5>借用申请</h5><EmptyState v-if="!detail.loanRequests.length" title="暂无借用申请" description="本学期没有提交物资借用申请。" /><div v-else class="member-record-list"><article v-for="request in detail.loanRequests" :key="request.id"><div><strong>{{ request.itemSummary || request.purpose }}</strong><small>{{ formatChineseDate(request.createdAt) }} · {{ request.purpose }}</small></div><span class="status-pill" :class="request.status.toLowerCase()">{{ statusLabels[request.status] || request.status }}</span></article></div></div>
          <div><h5>实际借用单</h5><EmptyState v-if="!detail.loans.length" title="暂无实际借用" description="没有已出库的物资借还记录。" /><div v-else class="member-record-list"><article v-for="loan in detail.loans" :key="loan.id"><div><strong>{{ loan.itemSummary || loan.purpose }}</strong><small>{{ formatChineseDate(loan.borrowedAt) }} 借出 · 应还 {{ formatChineseDate(loan.dueAt) }}</small></div><span class="status-pill" :class="loan.status.toLowerCase()">{{ statusLabels[loan.status] || loan.status }}</span></article></div></div>
        </div>
      </section>
    </section>
  </div>
</template>
