<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { IconArrowBack, IconCalendarX, IconHandMove, IconSearch, IconUsers } from '@tabler/icons-vue';
import { api, hasCapability, session } from '../api';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import type { LeaveRecord, MemberType, UserRole } from '../types';

interface LoanRequestItem { variantId: string; categoryName: string; label: string; quantity: number }
interface LoanRequest {
  id: string; status: 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED';
  requesterName: string; requesterUsername: string; purpose: string; createdAt: string;
  items: LoanRequestItem[]; canReview: boolean; canDispatch: boolean;
}
interface LoanItem { variantId: string; name: string; label: string; quantity: number; returnedQuantity: number }
interface Loan {
  id: string; borrowerName: string; borrowerUsername: string; purpose: string; dueAt: string | null;
  status: 'BORROWED' | 'PARTIAL' | 'RETURNED' | 'OVERDUE'; canManage: boolean; items: LoanItem[];
}
interface Member {
  id: string; username: string; displayName: string; role: UserRole; memberType: MemberType;
  gradeLabel: string | null; orgUnit: string | null; isActive: boolean;
}
interface RunResult { id: string; name: string; success: boolean; message: string }
type Section = 'leaves' | 'uniform' | 'returns' | 'members';

const router = useRouter();
const loading = ref(true);
const running = ref(false);
const error = ref('');
const notice = ref('');
const section = ref<Section>('leaves');
const search = ref('');
const leaves = ref<LeaveRecord[]>([]);
const requests = ref<LoanRequest[]>([]);
const loans = ref<Loan[]>([]);
const members = ref<Member[]>([]);
const selected = ref(new Set<string>());
const results = ref<RunResult[]>([]);
const confirmed = ref(false);
const reviewForm = reactive({ decision: 'APPROVED' as 'APPROVED' | 'REJECTED', note: '' });
const memberChanges = reactive({ memberType: '', orgUnit: '', isActive: '' });
watch([section, search, selected, reviewForm, memberChanges], () => {
  confirmed.value = false;
}, { flush: 'sync' });
const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役',
  formal: '正式役', retained: '留队', retired: '退役',
};
const loanStatusLabels: Record<Loan['status'], string> = {
  BORROWED: '借用中', PARTIAL: '部分归还', RETURNED: '已归还', OVERDUE: '已逾期',
};

const canReviewLeaves = computed(() => session.user?.role === 'admin' || ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal'].some(hasCapability));
const canReviewUniform = computed(() => session.user?.role === 'admin' || hasCapability('asset.uniform.review'));
const canManageReturns = computed(() => session.user?.role === 'admin'
  || (hasCapability('asset.loan.return.manage')
    && (hasCapability('asset.uniform.dispatch')
      || (!hasCapability('asset.uniform.review') && hasCapability('asset.non_uniform.issue')))));
const canManageMembers = computed(() => session.user?.role === 'admin');
const sections = computed(() => [
  canReviewLeaves.value && { value: 'leaves' as const, label: '批量批假', count: pendingLeaves.value.length },
  canReviewUniform.value && { value: 'uniform' as const, label: '借用申请审批', count: pendingRequests.value.length },
  canManageReturns.value && { value: 'returns' as const, label: '批量归还', count: manageableLoans.value.length },
  canManageMembers.value && { value: 'members' as const, label: '队员资料', count: filteredMembers.value.length },
].filter(Boolean) as { value: Section; label: string; count: number }[]);

const keyword = computed(() => search.value.trim().toLowerCase());
const pendingLeaves = computed(() => leaves.value.filter((item) => item.status === 'PENDING' && item.canReview && matches(`${item.displayName} ${item.username} ${item.reason} ${item.trainingDate} ${formatChineseDate(item.trainingDate)}`)));
const pendingRequests = computed(() => requests.value.filter((item) => item.status === 'PENDING' && item.canReview && matches(`${item.requesterName} ${item.requesterUsername} ${item.purpose}`)));
const manageableLoans = computed(() => loans.value.filter((item) => item.status !== 'RETURNED' && item.canManage && matches(`${item.borrowerName} ${item.borrowerUsername} ${item.purpose}`)));
const filteredMembers = computed(() => members.value.filter((item) => item.id !== session.user?.id && matches(`${item.displayName} ${item.username} ${item.orgUnit ?? ''} ${item.gradeLabel ?? ''}`)));
const currentRows = computed<{ id: string }[]>(() => ({
  leaves: pendingLeaves.value, uniform: pendingRequests.value, returns: manageableLoans.value, members: filteredMembers.value,
})[section.value]);
const selectedCount = computed(() => selected.value.size);
const allSelected = computed(() => currentRows.value.length > 0 && currentRows.value.every((item) => selected.value.has(item.id)));
const memberProfileError = computed(() => {
  if (section.value !== 'members') return '';
  const formalGroups = ['训练组', '后勤组', '活动宣教组', '主席团'];
  for (const id of selected.value) {
    const member = members.value.find((item) => item.id === id);
    if (!member) continue;
    const targetType = (memberChanges.memberType || member.memberType) as MemberType;
    const targetOrg = memberChanges.orgUnit || member.orgUnit || '';
    if (targetType === 'formal' && !formalGroups.includes(targetOrg)) {
      return `${member.displayName}调整后为正式役，所属组别必须是训练组、后勤组或活动宣教组`;
    }
  }
  return '';
});
const canRun = computed(() => {
  if (!selectedCount.value || !confirmed.value || loading.value || running.value) return false;
  if ((section.value === 'leaves' || section.value === 'uniform') && reviewForm.decision === 'REJECTED' && reviewForm.note.trim().length < 2) return false;
  if (section.value === 'members' && !memberChanges.memberType && !memberChanges.orgUnit && memberChanges.isActive === '') return false;
  if (section.value === 'members' && memberProfileError.value) return false;
  return true;
});
const resultSummary = computed(() => ({
  success: results.value.filter((item) => item.success).length,
  failed: results.value.filter((item) => !item.success).length,
}));

function matches(value: string) { return !keyword.value || value.toLowerCase().includes(keyword.value); }
function itemText(items: LoanRequestItem[]) { return items.map((item) => `${item.categoryName} ${item.label} ×${item.quantity}`).join('、'); }
function loanItemText(items: LoanItem[]) { return items.filter((item) => item.quantity > item.returnedQuantity).map((item) => `${item.name} ${item.label} ×${item.quantity - item.returnedQuantity}`).join('、'); }

function openBatchRegistration() {
  if (!canManageMembers.value || running.value) return;
  void router.push({ name: 'members', query: { action: 'import' } });
}

async function load() {
  confirmed.value = false;
  loading.value = true;
  error.value = '';
  try {
    const [leaveRows, requestRows, loanRows, memberRows] = await Promise.all([
      canReviewLeaves.value ? api<LeaveRecord[]>('/leaves') : Promise.resolve([]),
      canReviewUniform.value ? api<LoanRequest[]>('/assets/loan-requests') : Promise.resolve([]),
      canManageReturns.value ? api<Loan[]>('/assets/loans') : Promise.resolve([]),
      canManageMembers.value ? api<Member[]>('/members') : Promise.resolve([]),
    ]);
    leaves.value = leaveRows; requests.value = requestRows; loans.value = loanRows; members.value = memberRows;
    if (!sections.value.some((item) => item.value === section.value) && sections.value[0]) section.value = sections.value[0].value;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '批量工作台数据加载失败';
  } finally {
    loading.value = false;
  }
}

function switchSection(value: Section) {
  section.value = value; search.value = ''; selected.value = new Set(); results.value = [];
}
function toggle(id: string) {
  if (running.value) return;
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  selected.value = next;
}
function toggleAll() {
  selected.value = allSelected.value ? new Set() : new Set(currentRows.value.map((item) => item.id));
}

async function executeBatch() {
  if (!canRun.value) return;
  running.value = true; error.value = ''; notice.value = ''; results.value = [];
  const ids = [...selected.value];
  for (const id of ids) {
    try {
      if (section.value === 'leaves') {
        const row = leaves.value.find((item) => item.id === id)!;
        const result = await api<{ message: string }>(`/leaves/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status: reviewForm.decision, reviewNote: reviewForm.note.trim() || undefined }) });
        results.value.push({ id, name: `${row.displayName} · ${formatChineseDate(row.trainingDate)}`, success: true, message: result.message });
      } else if (section.value === 'uniform') {
        const row = requests.value.find((item) => item.id === id)!;
        const result = await api<{ message: string }>(`/assets/loan-requests/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status: reviewForm.decision, reviewNote: reviewForm.note.trim() || undefined }) });
        results.value.push({ id, name: `${row.requesterName} · 物资申请`, success: true, message: result.message });
      } else if (section.value === 'returns') {
        const row = loans.value.find((item) => item.id === id)!;
        const returnItems = row.items.filter((item) => item.quantity > item.returnedQuantity).map((item) => ({ variantId: item.variantId, quantity: item.quantity - item.returnedQuantity, disposition: 'AVAILABLE' }));
        const result = await api<{ message: string }>(`/assets/loans/${id}/return`, { method: 'POST', body: JSON.stringify({ items: returnItems }) });
        results.value.push({ id, name: `${row.borrowerName} · ${row.purpose}`, success: true, message: result.message });
      } else {
        const row = members.value.find((item) => item.id === id)!;
        const payload: Record<string, unknown> = {};
        if (memberChanges.memberType) payload.memberType = memberChanges.memberType;
        if (memberChanges.orgUnit) payload.orgUnit = memberChanges.orgUnit;
        if (memberChanges.isActive !== '') payload.isActive = memberChanges.isActive === 'true';
        const result = await api<{ message: string }>(`/members/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        results.value.push({ id, name: `${row.displayName}（${displayAccountId(row.username)}）`, success: true, message: result.message });
      }
    } catch (reason) {
      const rowName = currentRows.value.find((item) => item.id === id)?.id.slice(0, 8) ?? id.slice(0, 8);
      results.value.push({ id, name: rowName, success: false, message: reason instanceof Error ? reason.message : '执行失败' });
    }
  }
  const failedIds = new Set(results.value.filter((item) => !item.success).map((item) => item.id));
  selected.value = failedIds;
  notice.value = `批量操作完成：成功 ${resultSummary.value.success} 条，失败 ${resultSummary.value.failed} 条${failedIds.size ? '；失败项已保留勾选，可修正后重试' : ''}`;
  await load();
  running.value = false;
}

onMounted(() => void load());
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">批量操作</p><h2>批量工作台</h2><p>集中处理重复日常事务；每条业务仍独立执行权限、联动与审计校验。</p></div>
    <div class="heading-actions"><button v-if="canManageMembers" class="primary-button" type="button" :disabled="running" @click="openBatchRegistration">批量注册队员账号</button><button class="secondary-button" type="button" :disabled="loading || running" @click="load">刷新数据</button></div>
  </section>
  <div v-if="error" class="alert error">{{ error }}<button type="button" @click="error = ''">×</button></div>
  <div v-if="notice" class="alert success">{{ notice }}<button type="button" @click="notice = ''">×</button></div>

  <section class="panel batch-workbench">
    <nav class="section-tabs" aria-label="批量工作台栏目">
      <button v-for="item in sections" :key="item.value" type="button" :aria-pressed="section === item.value" :disabled="running" @click="switchSection(item.value)">
        <component :is="{ leaves: IconCalendarX, uniform: IconHandMove, returns: IconArrowBack, members: IconUsers }[item.value]" :size="18" :stroke-width="1.7" aria-hidden="true" />
        <span>{{ item.label }}</span><b class="section-tab-count">{{ item.count }}</b>
      </button>
    </nav>

    <div class="batch-toolbar">
      <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="search" :disabled="running" placeholder="搜索人员、账号或事由" /></label>
      <button class="secondary-button compact" type="button" :disabled="loading || running || !currentRows.length" @click="toggleAll">{{ allSelected ? '取消全选' : '全选当前结果' }}</button>
      <span class="muted">已选择 {{ selectedCount }} 条</span>
    </div>

    <div v-if="loading" class="loading-panel compact">正在读取可批量处理的事项…</div>
    <EmptyState v-else-if="!sections.length" title="当前账号没有批量操作权限" description="普通队员仍可在消息中心查看本人事项。" />
    <EmptyState v-else-if="!currentRows.length" title="当前没有可处理事项" description="调整搜索条件，或等待新的业务申请。" />

    <div v-else class="batch-table-wrap">
      <table v-if="section === 'leaves'" class="data-table batch-table"><thead><tr><th>选择</th><th>队员</th><th>训练日期</th><th>类型</th><th>原因</th><th>审批路径</th></tr></thead><tbody><tr v-for="item in pendingLeaves" :key="item.id" :class="{ selected: selected.has(item.id) }" @click="toggle(item.id)"><td><input type="checkbox" :checked="selected.has(item.id)" :disabled="running" @click.stop="toggle(item.id)" /></td><td><strong>{{ item.displayName }}</strong><small>{{ displayAccountId(item.username) }}</small></td><td>{{ formatChineseDate(item.trainingDate) }}</td><td>{{ item.leaveType }}</td><td>{{ item.reason }}</td><td>{{ item.routingLabel }}</td></tr></tbody></table>
      <table v-else-if="section === 'uniform'" class="data-table batch-table"><thead><tr><th>选择</th><th>申请人</th><th>物资明细</th><th>用途</th><th>提交时间</th></tr></thead><tbody><tr v-for="item in pendingRequests" :key="item.id" :class="{ selected: selected.has(item.id) }" @click="toggle(item.id)"><td><input type="checkbox" :checked="selected.has(item.id)" :disabled="running" @click.stop="toggle(item.id)" /></td><td><strong>{{ item.requesterName }}</strong><small>{{ displayAccountId(item.requesterUsername) }}</small></td><td>{{ itemText(item.items) }}</td><td>{{ item.purpose }}</td><td>{{ formatChineseDate(item.createdAt, '未设置') }}</td></tr></tbody></table>
      <table v-else-if="section === 'returns'" class="data-table batch-table"><thead><tr><th>选择</th><th>借用人</th><th>待归还物资</th><th>应还日期</th><th>状态</th></tr></thead><tbody><tr v-for="item in manageableLoans" :key="item.id" :class="{ selected: selected.has(item.id) }" @click="toggle(item.id)"><td><input type="checkbox" :checked="selected.has(item.id)" :disabled="running" @click.stop="toggle(item.id)" /></td><td><strong>{{ item.borrowerName }}</strong><small>{{ displayAccountId(item.borrowerUsername) }}</small></td><td>{{ loanItemText(item.items) }}</td><td>{{ formatChineseDate(item.dueAt, '未设置') }}</td><td><span class="status-pill" :class="item.status.toLowerCase()">{{ loanStatusLabels[item.status] }}</span></td></tr></tbody></table>
      <table v-else class="data-table batch-table"><thead><tr><th>选择</th><th>队员</th><th>身份</th><th>组别</th><th>状态</th></tr></thead><tbody><tr v-for="item in filteredMembers" :key="item.id" :class="{ selected: selected.has(item.id) }" @click="toggle(item.id)"><td><input type="checkbox" :checked="selected.has(item.id)" :disabled="running" @click.stop="toggle(item.id)" /></td><td><strong>{{ item.displayName }}</strong><small>{{ displayAccountId(item.username) }}</small></td><td>{{ memberTypeLabels[item.memberType] }}</td><td>{{ item.orgUnit || '未设置' }}</td><td>{{ item.isActive ? '在队' : '停用' }}</td></tr></tbody></table>
    </div>

    <section v-if="selectedCount" class="batch-execution-card">
      <div class="batch-execution-heading"><div><p class="eyebrow">执行预览</p><h3>准备处理 {{ selectedCount }} 条记录</h3></div><span>逐条执行 · 失败不中断 · 全程留痕</span></div>
      <div v-if="section === 'leaves' || section === 'uniform'" class="batch-option-grid">
        <label class="field-label"><span>批量结论</span><select v-model="reviewForm.decision" :disabled="running"><option value="APPROVED">批准</option><option value="REJECTED">驳回</option></select></label>
        <label class="field-label"><span>{{ reviewForm.decision === 'REJECTED' ? '驳回原因（必填）' : '审批说明（选填）' }}</span><input v-model="reviewForm.note" :disabled="running" maxlength="500" placeholder="所有选中记录使用相同说明" /></label>
      </div>
      <div v-else-if="section === 'returns'" class="batch-return-notice"><strong>按正常归还入库</strong><p>将把每张借用单的全部未归还数量登记为“完好可用”。损坏、丢失或部分归还请前往<RouterLink to="/asset-return">物资归还</RouterLink>逐单办理。</p></div>
      <div v-else class="batch-option-grid member-options">
        <label class="field-label"><span>队员身份</span><select v-model="memberChanges.memberType" :disabled="running"><option value="">保持不变</option><option value="reserve_first">预备役</option><option value="formal">正式役</option><option value="retained">留队</option><option value="retired">退役</option></select></label>
        <label class="field-label"><span>所属组别</span><select v-model="memberChanges.orgUnit" :disabled="running"><option value="">保持不变</option><option value="训练组">训练组</option><option value="后勤组">后勤组</option><option value="活动宣教组">活动宣教组</option><option value="主席团">主席团</option></select></label>
        <label class="field-label"><span>账号状态</span><select v-model="memberChanges.isActive" :disabled="running"><option value="">保持不变</option><option value="true">启用</option><option value="false">停用</option></select></label>
        <small v-if="memberProfileError" class="validation-note">{{ memberProfileError }}</small>
      </div>
      <div class="batch-confirm-row">
        <label class="check-label">
          <input v-model="confirmed" type="checkbox" :disabled="loading || running" />
          <span>确认对所选记录执行以上操作</span>
        </label>
        <button class="primary-button" type="button" :disabled="!canRun" @click="executeBatch">{{ running ? '正在逐条执行…' : `执行 ${selectedCount} 条操作` }}</button>
      </div>
      <p class="batch-risk-note">账号角色、关键岗位和换届晋升等高风险操作不在此处批量修改，请使用队员管理或换届向导。</p>
    </section>

    <section v-if="results.length" class="batch-results">
      <div><p class="eyebrow">执行结果</p><h3>执行结果</h3><span class="success-text">成功 {{ resultSummary.success }}</span><span class="error-text">失败 {{ resultSummary.failed }}</span></div>
      <ul><li v-for="item in results" :key="item.id" :class="item.success ? 'success' : 'failed'"><b>{{ item.success ? '成功' : '失败' }}</b><strong>{{ item.name }}</strong><span>{{ item.message }}</span></li></ul>
    </section>
  </section>
</template>
