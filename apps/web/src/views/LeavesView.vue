<script setup lang="ts">
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { sessionTimeLabel } from '../training-schedule';
import { isObserver } from '../api';
import { trainingPeriodLabels, type TrainingPeriod } from '../training-planner';
import { displayAccountId } from '../account-display';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, session } from '../api';
import EmptyState from '../components/EmptyState.vue';
import RequestEmailReminder from '../components/RequestEmailReminder.vue';
import type { LeaveRecord, LeaveRoutingContext } from '../types';

const records = ref<LeaveRecord[]>([]);
const routingContext = ref<LeaveRoutingContext | null>(null);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const showForm = ref(false);
const showLeaveHistory = ref(false);
const saving = ref(false);
let refreshTimer: number | undefined;
const form = reactive({ leaveType: 'PRIVATE', trainingSessionId: '', reason: '' });
interface LeaveTrainingOption { id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod; scheduledAt: string | null; endsAt?: string | null; location: string | null; targetGroupId?: string | null; targetGroupName?: string | null }
const leaveFlow = ref<'REGULAR' | 'COMPETITION'>('REGULAR');
const allTrainingOptions = ref<LeaveTrainingOption[]>([]);
const trainingOptions = computed(() => allTrainingOptions.value.filter((training) =>
  leaveFlow.value === 'COMPETITION' ? Boolean(training.targetGroupId) : !training.targetGroupId));
const trainingLoading = ref(false);
const routingLoading = ref(false);
let routingRevision = 0;
let disposed = false;
const formError = ref('');
const selectedTraining = computed(() => trainingOptions.value.find((item) => item.id === form.trainingSessionId));
async function loadRouting() {
  const revision = ++routingRevision;
  routingLoading.value = Boolean(form.trainingSessionId); routingContext.value = null;
  if (!form.trainingSessionId) return;
  try {
    const query = `?trainingSessionId=${encodeURIComponent(form.trainingSessionId)}`;
    const routing = await api<LeaveRoutingContext>(`/leaves/routing-context${query}`);
    if (!disposed && revision === routingRevision) routingContext.value = routing;
  } catch (reason) {
    if (!disposed && revision === routingRevision) formError.value = reason instanceof Error ? reason.message : '审批关系读取失败';
  } finally {
    if (!disposed && revision === routingRevision) routingLoading.value = false;
  }
}
watch(() => form.trainingSessionId, () => {
  if (showForm.value) { formError.value = ''; void loadRouting(); }
});
async function openLeaveForm(flow: 'REGULAR' | 'COMPETITION' = 'REGULAR') {
  if (leaveFlow.value !== flow) form.trainingSessionId = '';
  leaveFlow.value = flow;
  showForm.value = true; trainingLoading.value = true; formError.value = '';
  try {
    const options = await api<LeaveTrainingOption[]>('/leaves/training-options');
    allTrainingOptions.value = options;
    if (!trainingOptions.value.some((item) => item.id === form.trainingSessionId)) form.trainingSessionId = '';
    await loadRouting();
  } catch (reason) { allTrainingOptions.value = []; formError.value = reason instanceof Error ? reason.message : '训练场次读取失败'; }
  finally { trainingLoading.value = false; }
}

const pending = computed(() => records.value.filter((record) => record.canReview));
const pendingCancellations = computed(() => records.value.filter((record) => record.canReviewCancellation));
const currentRecords = computed(() => records.value.filter((record) => !record.isHistory || record.canReviewCancellation));
const historyRecords = computed(() => records.value.filter((record) => record.isHistory && !record.canReviewCancellation));
const canManageLeaves = computed(() => {
  const capabilities = session.user?.capabilities ?? [];
  return isObserver.value || session.user?.role === 'admin'
    || capabilities.some((capability) => [
      'leave.review.assigned',
      'leave.review.squad',
      'leave.review.formal',
    ].includes(capability))
    || records.value.some((record) => record.username !== session.user?.username);
});

const labels = {
  leave: { PUBLIC: '公假', PRIVATE: '私假', SICK: '病假', PERSONAL: '事假' },
  status: { PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回', CANCELLED: '已撤销' },
  cancellation: { PENDING: '销假待审批', APPROVED: '销假已批准', REJECTED: '销假已驳回', CANCELLED: '场次取消，销假已终止' },
} as const;

function trainingDescription(record: LeaveRecord) { return [trainingPeriodLabels[record.trainingPeriod], record.scheduledAt ? sessionTimeLabel(record) : '', record.trainingName].filter(Boolean).join(' · '); }

function dateOnly(value: string) {
  return value.slice(0, 10);
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  error.value = '';
  try {
    records.value = await api<LeaveRecord[]>('/leaves');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '请假记录加载失败';
  } finally {
    if (!silent) loading.value = false;
  }
}

async function submit() {
  if (saving.value || trainingLoading.value || routingLoading.value || !selectedTraining.value || !routingContext.value?.available) return;
  formError.value = '';
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/leaves', {
      method: 'POST',
      body: JSON.stringify(form),
    });
    notice.value = result.message;
    showForm.value = false;
    form.trainingSessionId = '';
    form.reason = '';
    await load();
  } catch (reason) {
    formError.value = reason instanceof Error ? reason.message : '提交失败';
  } finally {
    saving.value = false;
  }
}

async function review(record: LeaveRecord, status: 'APPROVED' | 'REJECTED') {
  const input = window.prompt(status === 'APPROVED' ? '审批意见（可留空）' : '请填写驳回原因');
  if (input === null) return;
  const reviewNote = input.trim();
  if (status === 'REJECTED' && !reviewNote) return;
  try {
    const result = await api<{ message: string }>(`/leaves/${record.id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reviewNote }),
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '审批失败';
  }
}

async function cancel(record: LeaveRecord) {
  if (record.status === 'PENDING' && record.canCancelDirectly) {
    if (!window.confirm(`确认撤销 ${formatChineseDate(record.trainingDate)} 的待审批请假吗？撤销后将移入请假历史。`)) return;
    try {
      const result = await api<{ message: string }>(`/leaves/${record.id}/cancel`, { method: 'PATCH' });
      notice.value = result.message;
      await load();
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : '撤销失败';
    }
    return;
  }
  if (record.status === 'APPROVED' && record.canRequestCancellation) {
    if (!window.confirm(`确认申请撤销 ${formatChineseDate(record.trainingDate)} 已批准的请假吗？本场有权审批的负责人批准前，原请假仍然生效。`)) return;
    try {
      const result = await api<{ message: string }>(`/leaves/${record.id}/cancellation-request`, { method: 'POST' });
      notice.value = result.message;
      await load();
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : '销假申请提交失败';
    }
  }
}

async function reviewCancellation(record: LeaveRecord, status: 'APPROVED' | 'REJECTED') {
  if (!record.cancellationRequestId) return;
  const input = window.prompt(status === 'APPROVED' ? '销假审批意见（可留空）' : '请填写驳回销假的原因');
  if (input === null) return;
  const reviewNote = input.trim();
  if (status === 'REJECTED' && !reviewNote) return;
  try {
    const result = await api<{ message: string }>(`/leaves/cancellation-requests/${record.cancellationRequestId}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reviewNote }),
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '销假审批失败';
  }
}

function cancellationDescription(record: LeaveRecord) {
  if (!record.cancellationRequestStatus) return '';
  const approvers = record.cancellationApproverNames.join('、') || '待分配';
  if (record.cancellationRequestStatus === 'PENDING') return `销假申请已提交给 ${approvers}`;
  const reviewer = record.cancellationReviewerName || '审批人';
  return `${labels.cancellation[record.cancellationRequestStatus]} · ${reviewer}${record.cancellationReviewNote ? `：${record.cancellationReviewNote}` : ''}`;
}

onMounted(() => {
  void load();
  refreshTimer = window.setInterval(() => void load(true), 60_000);
});
onBeforeUnmount(() => { disposed = true; routingRevision++; window.clearInterval(refreshTimer); });
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">请假流程</p><h2>训练请假与审批</h2><p>常规训练与备赛训练分别申请。预备役无需先加入分队；未入分队的常规请假由刀手审批，备赛请假由主席团审批。</p></div>
    <div class="page-heading-actions">
      <button class="secondary-button" type="button" @click="showLeaveHistory = true">请假历史 {{ historyRecords.length }}</button>
      <button v-if="!isObserver" class="primary-button" type="button" @click="openLeaveForm('REGULAR')">＋ 常规训练请假</button>
      <button v-if="!isObserver" class="primary-button" type="button" @click="openLeaveForm('COMPETITION')">＋ 备赛训练请假</button>
    </div>
  </section>

  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>

  <section v-if="pending.length" class="panel approval-panel">
    <div class="panel-heading"><div><p class="eyebrow">待审批</p><h3>等待我审批</h3></div><span class="count-badge">{{ pending.length }}</span></div>
    <div class="approval-list">
      <article v-for="record in pending" :key="record.id" class="approval-row">
        <div class="date-block" :title="formatChineseDate(record.trainingDate)"><strong>{{ dateOnly(record.trainingDate).slice(8) }}</strong><span>{{ dateOnly(record.trainingDate).slice(5, 7) }}月</span></div>
        <div class="approval-main">
          <strong>{{ record.displayName }} · {{ labels.leave[record.leaveType] }}</strong>
          <p>{{ record.reason }}</p>
          <small>{{ trainingDescription(record) }} · {{ record.routingLabel }} · 提交于 {{ formatChineseDateTime(record.createdAt) }}</small>
        </div>
        <div class="approval-actions">
          <button class="secondary-button danger" @click="review(record, 'REJECTED')">驳回</button>
          <button class="primary-button" @click="review(record, 'APPROVED')">批准</button>
        </div>
      </article>
    </div>
  </section>

  <section v-if="pendingCancellations.length" class="panel approval-panel cancellation-approval-panel">
    <div class="panel-heading"><div><p class="eyebrow">销假审批</p><h3>等待我处理的撤销申请</h3></div><span class="count-badge">{{ pendingCancellations.length }}</span></div>
    <div class="approval-list">
      <article v-for="record in pendingCancellations" :key="`cancel-${record.id}`" class="approval-row">
        <div class="date-block" :title="formatChineseDate(record.trainingDate)"><strong>{{ dateOnly(record.trainingDate).slice(8) }}</strong><span>{{ dateOnly(record.trainingDate).slice(5, 7) }}月</span></div>
        <div class="approval-main">
          <strong>{{ record.displayName }}申请撤销已批准请假</strong>
          <p>{{ record.reason }}</p>
          <small>原请假：{{ labels.leave[record.leaveType] }} · 销假提交于 {{ record.cancellationRequestedAt ? formatChineseDateTime(record.cancellationRequestedAt) : '未记录' }}</small>
        </div>
        <div class="approval-actions">
          <button class="secondary-button danger" @click="reviewCancellation(record, 'REJECTED')">驳回销假</button>
          <button class="primary-button" @click="reviewCancellation(record, 'APPROVED')">批准销假</button>
        </div>
      </article>
    </div>
  </section>

  <section class="panel records-panel">
    <div class="panel-heading"><div><p class="eyebrow">当前记录</p><h3>{{ canManageLeaves ? '当前相关请假' : '我的当前请假' }}</h3><p>已批准记录会保留至训练日结束，次日自动归入请假历史。</p></div><span class="muted">共 {{ currentRecords.length }} 条</span></div>
    <div v-if="loading" class="loading-panel compact">正在加载记录…</div>
    <EmptyState v-else-if="!currentRecords.length" title="当前没有待处理或未结束的请假" description="已办妥和已结束的记录可以在右上角“请假历史”中查询。" />
    <div v-else class="data-table-wrap">
      <table class="data-table">
        <thead><tr><th>训练日期</th><th v-if="canManageLeaves">队员</th><th>类型</th><th>原因</th><th>审批路由 / 审批人</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="record in currentRecords" :key="record.id">
            <td><strong>{{ formatChineseDate(record.trainingDate) }}</strong><small>{{ trainingDescription(record) }}</small></td>
            <td v-if="canManageLeaves">{{ record.displayName }}<small>{{ displayAccountId(record.username) }}</small></td>
            <td>{{ labels.leave[record.leaveType] }}</td>
            <td class="reason-cell">{{ record.reason }}<small v-if="record.reviewNote">意见：{{ record.reviewNote }}</small><small v-if="record.cancellationRequestStatus">{{ cancellationDescription(record) }}</small></td>
            <td>
              {{ record.status === 'PENDING' ? (record.eligibleApproverNames.join('、') || '待分配') : (record.approverName || '未记录') }}
              <small>{{ record.routingLabel }}<template v-if="record.isLegacyRouting"> · 兼容模式</template></small>
            </td>
            <td><span class="status-pill" :class="record.status.toLowerCase()">{{ labels.status[record.status] }}</span><small v-if="record.cancellationRequestStatus" class="cancellation-state">{{ labels.cancellation[record.cancellationRequestStatus] }}</small></td>
            <td>
              <div class="leave-record-actions">
                <RequestEmailReminder v-if="!isObserver && record.username === session.user?.username && record.status === 'PENDING'" source-type="LEAVE" :source-id="record.id" :source-status="record.status" :disabled="showLeaveHistory || showForm" />
                <button v-if="record.canCancelDirectly" class="text-button" @click="cancel(record)">撤销</button>
                <button v-else-if="record.canRequestCancellation" class="text-button" @click="cancel(record)">申请撤销</button>
                <span v-else-if="record.username === session.user?.username && record.cancellationRequestStatus === 'PENDING'" class="muted">销假审批中</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <div v-if="showLeaveHistory" class="modal-backdrop" @click.self="showLeaveHistory = false">
    <section class="modal-card wide history-modal-card">
      <div class="modal-heading"><div><p class="eyebrow">请假历史</p><h3>{{ canManageLeaves ? '相关队员历史记录' : '我的请假历史' }}</h3><p class="modal-subtitle">已驳回、已撤销以及训练日已经结束的请假统一保存在这里。</p></div><button type="button" @click="showLeaveHistory = false">×</button></div>
      <EmptyState v-if="!historyRecords.length" title="暂无请假历史" description="请假办妥或训练日结束后会自动归档到这里。" />
      <div v-else class="history-entry-list">
        <article v-for="record in historyRecords" :key="`history-${record.id}`" class="history-entry-row">
          <div><strong>{{ formatChineseDate(record.trainingDate) }} · {{ record.displayName }}</strong><small>{{ labels.leave[record.leaveType] }} · {{ trainingDescription(record) }}</small></div>
          <div><p>{{ record.reason }}</p><small>审批：{{ record.approverName || record.eligibleApproverNames.join('、') || '未记录' }}<template v-if="record.reviewNote"> · {{ record.reviewNote }}</template></small><small v-if="record.cancellationRequestStatus">{{ cancellationDescription(record) }}</small></div>
          <div class="history-entry-status"><span class="status-pill" :class="record.status.toLowerCase()">{{ labels.status[record.status] }}</span><small>{{ formatChineseDateTime(record.createdAt) }} 提交</small></div>
        </article>
      </div>
    </section>
  </div>

  <div v-if="showForm" class="modal-backdrop" @click.self="showForm = false">
    <form class="modal-card" @submit.prevent="submit">
      <div class="modal-heading"><div><p class="eyebrow">新请假单</p><h3>{{ leaveFlow === 'COMPETITION' ? '提交备赛训练请假' : '提交常规训练请假' }}</h3></div><button type="button" @click="showForm = false">×</button></div>
      <p class="form-note">{{ leaveFlow === 'COMPETITION' ? '仅选择本人在参训名单中的备赛场次，由主席团级别账号审批，与是否加入分队无关。' : '常规训练按组织关系审批：预备役已入分队交由分队长，未入分队交由刀手。预备役暂缺审批人也可先提交。' }}</p>
        <p v-if="formError" class="alert error" role="alert">{{ formError }}</p>
      <label class="field-label"><span>选择训练场次</span><select v-model="form.trainingSessionId" :disabled="trainingLoading || saving" required><option disabled value="">{{ trainingLoading ? '正在读取训练…' : '请选择已发布的训练场次' }}</option><option v-for="training in trainingOptions" :key="training.id" :value="training.id">{{ formatChineseDate(training.sessionDate) }} · {{ trainingPeriodLabels[training.trainingPeriod] }} · {{ sessionTimeLabel(training) }} · {{ training.name }}{{ training.targetGroupName ? ` · ${training.targetGroupName}` : '' }}</option></select></label>
      <p v-if="selectedTraining" class="form-note">{{ selectedTraining.targetGroupName ? `${selectedTraining.targetGroupName} · ` : '' }}{{ formatChineseDate(selectedTraining.sessionDate) }} · {{ trainingPeriodLabels[selectedTraining.trainingPeriod] }} · {{ sessionTimeLabel(selectedTraining) }} · {{ selectedTraining.location || '地点待定' }}</p>
      <p v-else-if="!trainingLoading && !trainingOptions.length" class="form-note">暂无可申请的训练场次。这里只显示本人名单内已发布且未关闭、未封账、未取消的训练；已申请过且未撤销的场次不重复显示。</p>
      <label class="field-label"><span>请假类型</span><select v-model="form.leaveType"><option value="PUBLIC">公假</option><option value="PRIVATE">私假</option><option value="SICK">病假</option><option value="PERSONAL">事假</option></select></label>
      <label class="field-label"><span>请假原因</span><textarea v-model="form.reason" rows="5" minlength="4" maxlength="500" placeholder="请准确说明无法参训的原因" required></textarea></label>
      <div v-if="routingContext?.available" class="form-note route-note">
        <strong>审批路由：{{ routingContext.routingLabel }}</strong>
        <span>{{ routingContext.eligibleApproverNames.length ? `本次审批人：${routingContext.eligibleApproverNames.join('、')}` : '当前暂无有效审批人，可先提交；审批人配置后自动进入其待办。' }}</span>
        <span v-if="routingContext.isLegacyFallback">当前尚未完成组织关系配置，暂时使用旧版指定负责人。</span>
      </div>
      <div v-else class="form-note route-note unavailable">
        <strong>暂时无法提交</strong>
        <span>{{ routingLoading ? '正在读取本场审批关系，请稍候' : routingContext?.blockingReason || '请选择训练场次并核对审批关系' }}</span>
      </div>
        <div class="form-note">训练类型和日期以所选场次为准。训练开始后或日期已过仍可补交，补交与提前提交使用相同审批和计分规则；场次关闭、封账或取消后停止提交。获批后可在“志愿计分 → 我的考勤”查看对应记录。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving || trainingLoading || routingLoading || !selectedTraining || !routingContext?.available">{{ saving ? '提交中…' : '确认提交' }}</button></div>
    </form>
  </div>
</template>

<style scoped>
.leave-record-actions { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
@media(max-width:680px) { .modal-card input, .modal-card select, .modal-card textarea { min-width:0;max-width:100%;font-size:16px; } }
</style>
