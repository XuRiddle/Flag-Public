<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDateTime } from '../date-display';
import { displayAccountText } from '../account-display';
import { inboxDescription } from '../inbox-display';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { IconSearch } from '@tabler/icons-vue';
import { api } from '../api';
import { useRoute } from 'vue-router';
import EmptyState from '../components/EmptyState.vue';
import ModuleSnowman from '../components/ModuleSnowman.vue';
import { selectSnowmanSlots } from '../winter-snowmen';

type InboxPriority = 'URGENT' | 'ACTION' | 'INFO';
type InboxType = 'ATTENDANCE' | 'LEAVE' | 'UNIFORM_REQUEST' | 'RETURN_REQUEST' | 'SQUAD' | 'CATEGORY_PROPOSAL' | 'LOAN' | 'ASSET_NOTE' | 'REGISTRATION';
interface InboxItem {
  key: string; type: InboxType; category: string; priority: InboxPriority;
  title: string; description: string; status: string; actionLabel: string;
  link: string; createdAt: string; entityId: string; personName?: string; isRead: boolean;
  isCompleted: boolean; completedAt?: string | null;
}
interface InboxResult {
  items: InboxItem[];
  counts: { total: number; unread: number; urgent: number; action: number };
}

const route = useRoute();
const snowmen = selectSnowmanSlots(['urgent', 'action']);
const items = ref<InboxItem[]>([]);
const counts = reactive({ total: 0, unread: 0, urgent: 0, action: 0 });
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const filters = reactive({ filter: 'all', type: '', search: '' });
const showHistory = ref(false);
const historyItems = ref<InboxItem[]>([]);
const historyLoading = ref(false);
const historyFilters = reactive({ startDate: '', endDate: '' });
let refreshTimer: number | undefined;
let markAllClockTimer: number | undefined;
const markAllPending = ref<{ timeoutId: number; deadline: number } | null>(null);
const markAllClock = ref(Date.now());

const typeLabels: Record<InboxType, string> = {
  ATTENDANCE: '考勤计分', LEAVE: '训练请假', UNIFORM_REQUEST: '借用申请', RETURN_REQUEST: '归还申请', SQUAD: '分队事务',
  CATEGORY_PROPOSAL: '类别提议', LOAN: '物资归还', ASSET_NOTE: '仓库待办',
  REGISTRATION: '队员注册',
};
if (typeof route.query.filter === 'string' && ['all', 'unread', 'action', 'notice'].includes(route.query.filter)) filters.filter = route.query.filter;
if (typeof route.query.type === 'string' && Object.hasOwn(typeLabels, route.query.type)) filters.type = route.query.type;
const priorityLabels: Record<InboxPriority, string> = { URGENT: '逾期', ACTION: '待操作', INFO: '通知' };
const filterTabs = computed(() => [
  { value: 'all', label: `全部 ${counts.total}` },
  { value: 'unread', label: `未读 ${counts.unread}` },
  { value: 'action', label: `待办 ${counts.action}` },
  { value: 'notice', label: '通知' },
]);
const historyDateInvalid = computed(() => Boolean(
  historyFilters.startDate && historyFilters.endDate
  && historyFilters.startDate > historyFilters.endDate,
));

async function load(silent = false) {
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams({ filter: filters.filter });
    if (filters.type) params.set('type', filters.type);
    if (filters.search.trim()) params.set('search', filters.search.trim());
    const result = await api<InboxResult>(`/inbox?${params}`);
    items.value = result.items;
    Object.assign(counts, result.counts);
    window.dispatchEvent(new CustomEvent('flag-inbox-updated', { detail: result.counts }));
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '消息与待办加载失败';
  } finally {
    loading.value = false;
  }
}

async function markRead(item: InboxItem) {
  if (item.isRead) return;
  busy.value = true;
  try {
    await api('/inbox/read', { method: 'POST', body: JSON.stringify({ itemKeys: [item.key] }) });
    item.isRead = true;
    counts.unread = Math.max(0, counts.unread - 1);
    window.dispatchEvent(new CustomEvent('flag-inbox-updated', { detail: counts }));
    if (filters.filter === 'unread') items.value = items.value.filter((entry) => entry.key !== item.key);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '标记已读失败';
  } finally {
    busy.value = false;
  }
}

async function loadHistory() {
  if (historyDateInvalid.value) return;
  historyLoading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams();
    if (historyFilters.startDate) params.set('startDate', historyFilters.startDate);
    if (historyFilters.endDate) params.set('endDate', historyFilters.endDate);
    const result = await api<{ items: InboxItem[]; total: number }>(`/inbox/history?${params}`);
    historyItems.value = result.items;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '办理历史加载失败';
  } finally {
    historyLoading.value = false;
  }
}

function openHistory() {
  showHistory.value = true;
  void loadHistory();
}

function markAllSeconds() {
  if (!markAllPending.value) return 0;
  return Math.max(1, Math.ceil((markAllPending.value.deadline - markAllClock.value) / 1000));
}

function cancelMarkAllRead() {
  if (!markAllPending.value) return;
  window.clearTimeout(markAllPending.value.timeoutId);
  markAllPending.value = null;
  if (markAllClockTimer !== undefined) window.clearInterval(markAllClockTimer);
  markAllClockTimer = undefined;
}

function toggleMarkAllRead() {
  if (markAllPending.value) {
    cancelMarkAllRead();
    return;
  }
  if (busy.value || counts.unread === 0) return;
  const deadline = Date.now() + 3000;
  const timeoutId = window.setTimeout(() => void markAllRead(), 3000);
  markAllPending.value = { timeoutId, deadline };
  markAllClock.value = Date.now();
  markAllClockTimer = window.setInterval(() => { markAllClock.value = Date.now(); }, 100);
}

async function markAllRead() {
  if (!markAllPending.value) return;
  markAllPending.value = null;
  if (markAllClockTimer !== undefined) window.clearInterval(markAllClockTimer);
  markAllClockTimer = undefined;
  busy.value = true;
  try {
    await api('/inbox/read-all', { method: 'POST' });
    items.value.forEach((item) => { item.isRead = true; });
    counts.unread = 0;
    if (filters.filter === 'unread') items.value = [];
    window.dispatchEvent(new CustomEvent('flag-inbox-updated', { detail: counts }));
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '全部标记已读失败';
  } finally {
    busy.value = false;
  }
}

function timeText(value: string) {
  return formatChineseDateTime(value);
}

function statusText(status: string) {
  return ({
    PENDING: '待处理', APPROVED: '已批准', ACCEPTED: '已通过', DISPATCHED: '已出库',
    REJECTED: '已驳回', CANCELLED: '已撤销', RETURNED: '已归还', RESOLVED: '已处理',
    DELETED: '已删除', BORROWED: '借用中', PARTIAL: '部分归还', OVERDUE: '已逾期', OPEN: '待处理',
  } as Record<string, string>)[status] ?? status;
}

onMounted(() => {
  void load();
  refreshTimer = window.setInterval(() => void load(true), 60_000);
});
onBeforeUnmount(() => {
  window.clearInterval(refreshTimer);
  cancelMarkAllRead();
});
</script>

<template>
  <section class="page-heading-row inbox-heading">
    <div>
      <p class="eyebrow">统一消息</p>
      <h2>消息与待办中心</h2>
      <p>请假、借用、分队和仓库事项统一汇总；业务状态变化会自动同步。</p>
    </div>
    <div class="inbox-heading-actions">
      <button class="secondary-button" type="button" @click="openHistory">办理历史</button>
      <button class="secondary-button mark-all-read-button" :class="{ processing: markAllPending }" type="button" :disabled="busy || (counts.unread === 0 && !markAllPending)" @click="toggleMarkAllRead">{{ markAllPending ? `撤销（${markAllSeconds()}秒）` : '全部标为已读' }}</button>
    </div>
  </section>

  <div v-if="error" class="alert error">{{ error }}<button type="button" @click="error = ''">×</button></div>

  <section class="inbox-summary-grid snowman-row">
    <article class="inbox-summary-card urgent snowman-perch"><ModuleSnowman :variant="snowmen.urgent" /><span>紧急事项</span><strong>{{ counts.urgent }}</strong><small>逾期提醒</small></article>
    <article class="inbox-summary-card action snowman-perch"><ModuleSnowman :variant="snowmen.action" /><span>待办事项</span><strong>{{ counts.action }}</strong><small>需要你操作</small></article>
    <article class="inbox-summary-card"><span>未读消息</span><strong>{{ counts.unread }}</strong><small>尚未阅读</small></article>
    <article class="inbox-summary-card"><span>事项总数</span><strong>{{ counts.total }}</strong><small>当前可见事项</small></article>
  </section>

  <section class="panel inbox-panel">
    <form class="inbox-toolbar" @submit.prevent="load()">
      <div class="inbox-filter-tabs">
        <button v-for="tab in filterTabs" :key="tab.value" type="button" :class="{ active: filters.filter === tab.value }" @click="filters.filter = tab.value; load()">{{ tab.label }}</button>
      </div>
      <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="filters.search" placeholder="搜索人员、事项或说明" /></label>
      <select v-model="filters.type" @change="load()">
        <option value="">全部业务</option>
        <option v-for="(label, value) in typeLabels" :key="value" :value="value">{{ label }}</option>
      </select>
      <button class="primary-button compact" type="submit">筛选</button>
    </form>

    <div v-if="loading" class="loading-panel compact">正在汇总当前业务事项…</div>
    <EmptyState v-else-if="!items.length" title="当前没有匹配的消息" description="新的审批、归还或分队事项会自动出现在这里。" />
    <div v-else class="inbox-list">
      <article v-for="item in items" :key="item.key" class="inbox-row" :class="[`priority-${item.priority.toLowerCase()}`, { unread: !item.isRead }]">
        <button class="inbox-read-dot" type="button" :title="item.isRead ? '已读' : '标记为已读'" :disabled="item.isRead || busy" @click="markRead(item)"><span></span></button>
        <div class="inbox-kind"><strong>{{ typeLabels[item.type] }}</strong><small>{{ priorityLabels[item.priority] }}</small></div>
        <div class="inbox-copy">
          <div><h3>{{ item.title }}</h3><span class="status-pill" :class="item.status.toLowerCase()">{{ statusText(item.status) }}</span></div>
          <p>{{ displayAccountText(inboxDescription(item)) }}</p>
          <small>{{ timeText(item.createdAt) }}<template v-if="item.personName"> · {{ item.personName }}</template></small>
        </div>
        <RouterLink class="secondary-button compact" :to="item.link" @click="markRead(item)">{{ item.actionLabel }}</RouterLink>
      </article>
    </div>
  </section>

  <div v-if="showHistory" class="modal-backdrop" @click.self="showHistory = false">
    <section class="modal-card wide inbox-history-modal">
      <div class="modal-heading">
        <div><p class="eyebrow">办理历史</p><h3>已经归档的办理信息</h3><p class="modal-subtitle">每周一自动归档上一周及更早已经办结的事项；未办结任务不会进入这里。</p></div>
        <button type="button" @click="showHistory = false">×</button>
      </div>
      <form class="inbox-history-filter" @submit.prevent="loadHistory">
        <label class="field-label"><span>开始日期</span><ChineseDateInput v-model="historyFilters.startDate" type="date" /></label>
        <label class="field-label"><span>截止日期</span><ChineseDateInput v-model="historyFilters.endDate" type="date" /></label>
        <button class="primary-button compact" type="submit" :disabled="historyLoading || historyDateInvalid">查询</button>
        <button class="secondary-button compact" type="button" @click="historyFilters.startDate = ''; historyFilters.endDate = ''; loadHistory()">清除日期</button>
      </form>
      <div v-if="historyDateInvalid" class="form-note unavailable">开始日期不能晚于截止日期。</div>
      <div v-if="historyLoading" class="loading-panel compact">正在读取办理历史…</div>
      <EmptyState v-else-if="!historyItems.length" title="该日期范围内没有办理历史" description="可清除日期范围查看全部，或等待下一个周一自动归档。" />
      <div v-else class="inbox-history-list">
        <article v-for="item in historyItems" :key="`history-${item.key}`" class="inbox-history-row">
          <div class="inbox-kind"><strong>{{ typeLabels[item.type] }}</strong><small>已归档</small></div>
          <div class="inbox-copy">
            <div><h3>{{ item.title }}</h3><span class="status-pill" :class="item.status.toLowerCase()">{{ statusText(item.status) }}</span></div>
            <p>{{ displayAccountText(inboxDescription(item)) }}</p>
            <small>办结于 {{ timeText(item.completedAt || item.createdAt) }}<template v-if="item.personName"> · {{ item.personName }}</template></small>
          </div>
          <RouterLink class="secondary-button compact" :to="item.link" @click="showHistory = false">查看详情</RouterLink>
        </article>
      </div>
    </section>
  </div>
</template>
