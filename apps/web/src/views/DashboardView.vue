<script setup lang="ts">
import { formatChineseDate, formatChineseMonthDay } from '../date-display';
import { computed, onMounted, ref } from 'vue';
import {
  IconArchive, IconArrowRight, IconAward, IconCalendarX, IconCalendarPlus,
  IconCalendarCheck, IconUsersGroup, IconUsers, IconInbox, IconShirt,
  IconArrowBackUp, IconFileSpreadsheet, IconBook2,
} from '@tabler/icons-vue';
import { api, currentUiTheme, isObserver, refreshSession, session } from '../api';
import { buildWorkbench, pendingWorkbenchItems, type WorkbenchContext, type WorkbenchInboxItem, type WorkbenchIcon } from '../dashboard-workbench';
import { displayAccountText } from '../account-display';
import { inboxDescription } from '../inbox-display';
import { canViewTrainingSchedule, isSystemDeveloper } from '../view-access';
import ThemeArtwork from '../components/ThemeArtwork.vue';
import ModuleSnowman from '../components/ModuleSnowman.vue';
import { selectSnowmanSlots } from '../winter-snowmen';

interface DashboardData {
  semester: string;
  workbench?: WorkbenchContext;
  score: number;
  pendingDeduction: number;
  volunteerHours: number;
  baseHours: number;
  capAtFullHours: boolean;
  baseScore: number;
  coefficient: number;
  memberType: keyof typeof memberTypeLabels;
  attendance: { recorded: number; present: number; leave: number; absent: number };
  leaves: { total: number; pending: number; approved: number };
  pendingApprovals: number;
  pendingAssetApprovals: number;
  pendingAssetRequests: number;
  activeLoans: number;
  overdueLoans: number;
  lowStockVariants: number;
  inventory: { available: number; total: number };
  nextTraining: { date: string; label: string; time: string | null; location: string | null; targetGroupName?: string | null } | null;
}

const data = ref<DashboardData | null>(null);
const loading = ref(true);
const error = ref('');
const inboxItems = ref<WorkbenchInboxItem[]>([]);
const inboxLoading = ref(true);
const inboxError = ref('');
const snowmen = selectSnowmanSlots(['workbench', 'personal', 'notices'], 2);
const memberTypeLabels = {
  reserve_first: '预备役', reserve_second: '预备役',
  formal: '正式役队员', retained: '留队队员', retired: '退役队员',
} as const;
const icons = {
  inbox: IconInbox, calendar: IconCalendarPlus, attendance: IconCalendarCheck, leave: IconCalendarX,
  squad: IconUsersGroup, stock: IconArchive, return: IconArrowBackUp, uniform: IconShirt,
  score: IconAward, members: IconUsers, report: IconFileSpreadsheet, book: IconBook2,
} satisfies Record<WorkbenchIcon, unknown>;
const profile = computed(() => buildWorkbench(session.user, data.value?.workbench));
const primaryAction = computed(() => profile.value.dailyActions[0] ?? profile.value.actions[0]);
const actionGroups = computed(() => [
  { id: 'workbench-daily-actions', title: '日常事务', items: profile.value.dailyActions },
  { id: 'workbench-actions', title: isObserver.value ? '信息查看' : profile.value.kind === 'member' ? '个人查询' : '岗位职权', items: profile.value.actions },
].filter((group) => group.items.length));
const personalActions = computed(() => profile.value.personalActions.filter((item) =>
  ![...profile.value.dailyActions, ...profile.value.actions].some((entry) => entry.id === item.id)));
const pendingItems = computed(() => pendingWorkbenchItems(inboxItems.value));
const visibleNotices = computed(() => (isObserver.value ? inboxItems.value.filter((item) => !item.isCompleted) : pendingItems.value).slice(0, 5));
const memberTypeLabel = computed(() => memberTypeLabels[data.value?.memberType ?? session.user?.memberType ?? 'formal']);
const isMinimalTheme = computed(() => currentUiTheme() === 'minimal');
const isFormationTheme = computed(() => currentUiTheme() === 'dawn-formation');
const heroTitle = computed(() => `${session.user?.displayName ?? '队员'}，${isObserver.value ? '欢迎参观' : '今日队务'}。`);
const heroMessage = computed(() => {
  if (isObserver.value) return profile.value.description;
  if (inboxLoading.value || inboxError.value) return profile.value.description;
  return pendingItems.value.length ? `有 ${pendingItems.value.length} 项与你相关的待办，优先处理逾期事项和待审批申请。` : '当前没有待处理事项，可从下方进入日常工作。';
});
const focusMetrics = computed(() => {
  const d = data.value;
  if (!d || ['member', 'observer'].includes(profile.value.kind)) return [];
  const count = (type: string, status?: string) => inboxLoading.value || inboxError.value ? '—' : pendingItems.value.filter((item) => item.type === type && (!status || item.status === status)).length;
  const personal = [
    { label: '已登记出勤', value: d.attendance.present, unit: '次', detail: '本学期有效场次，包含迟到、早退' },
    { label: '请假场次', value: d.attendance.leave, unit: '次', detail: '已批准请假及负责人补登' },
  ];
  if (profile.value.kind === 'command') return [
    { label: '请假与销假待审', value: count('LEAVE'), unit: '条', detail: '当前待办理申请' },
    { label: '新队员待审核', value: count('REGISTRATION'), unit: '人', detail: '注册资料与申报职务' },
    { label: '礼服待处理', value: count('UNIFORM_REQUEST'), unit: '条', detail: '审批与出库' },
    { label: '逾期借用', value: d.overdueLoans, unit: '单', detail: '全队归还跟进' },
  ];
  if (profile.value.kind === 'logistics') return [
    { label: '礼服待审批', value: count('UNIFORM_REQUEST', 'PENDING'), unit: '条', detail: '分配给你的借用审批' },
    { label: '礼服待出库', value: count('UNIFORM_REQUEST', 'APPROVED'), unit: '条', detail: '按本人出库权限统计' },
    { label: '归还待跟进', value: count('LOAN'), unit: '单', detail: '未归还与逾期物资' },
    { label: '库存预警', value: d.lowStockVariants, unit: '个规格', detail: '核对库存与采购需求' },
  ];
  if (profile.value.kind === 'publicity') return [
    { label: '归还待跟进', value: count('LOAN'), unit: '单', detail: '本人经办或借用的物资' },
    { label: '逾期借用', value: inboxLoading.value || inboxError.value ? '—' : pendingItems.value.filter((item) => item.type === 'LOAN' && item.priority === 'URGENT').length, unit: '单', detail: '仅统计当前可见的借用' },
    ...personal,
  ];
  return [
    { label: '请假与销假待审', value: count('LEAVE'), unit: '条', detail: '当前分配给你的申请' },
    profile.value.kind === 'squad'
      ? { label: '分队待办', value: count('SQUAD'), unit: '项', detail: '入队、退队及移出确认' }
      : { label: '下一次训练', value: formatChineseMonthDay(d.nextTraining?.date, '待安排'), unit: '', detail: d.nextTraining?.label ?? '可在训练计划中安排场次' },
    ...personal,
  ];
});

async function loadDashboard() {
  loading.value = !data.value;
  error.value = '';
  try {
    const [result] = await Promise.all([api<DashboardData>('/dashboard'), refreshSession()]);
    data.value = result;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '主页加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadInbox() {
  inboxLoading.value = true;
  inboxError.value = '';
  try {
    const result = await api<{ items: WorkbenchInboxItem[] }>('/inbox');
    inboxItems.value = result.items;
  } catch (reason) {
    inboxError.value = reason instanceof Error ? reason.message : '待办加载失败';
  } finally {
    inboxLoading.value = false;
  }
}

async function refreshWorkbench() {
  await Promise.all([loadDashboard(), loadInbox()]);
}

onMounted(refreshWorkbench);
</script>

<template>
  <div v-if="loading" class="loading-panel">正在整理本学期数据…</div>
  <div v-else-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="refreshWorkbench">重新加载</button></div>
  <div v-else-if="data" class="dashboard-grid">
    <section class="hero-card" data-tutorial="dashboard-overview">
      <div v-if="!isMinimalTheme" class="hero-artwork" aria-hidden="true">
        <ThemeArtwork :pattern="isFormationTheme ? 'dawn' : 'trio-reveal'" class="hero-illustration" />
      </div>
      <div class="hero-copy">
        <p class="eyebrow">{{ data.semester }} · {{ profile.title }}</p>
        <h2>{{ heroTitle }}</h2>
        <p>{{ heroMessage }}</p>
        <div class="workbench-duty-tags"><span v-for="duty in profile.duties" :key="duty">{{ duty }}</span></div>
        <div class="hero-actions">
          <RouterLink :to="primaryAction?.to ?? '/inbox'" class="primary-button">{{ primaryAction?.label ?? '消息待办' }}</RouterLink>
          <RouterLink to="/inbox" class="secondary-button">{{ isObserver ? '查看消息' : '查看全部待办' }}</RouterLink>
          <RouterLink v-if="canViewTrainingSchedule(session.user)" to="/training-schedule" class="secondary-button">训练与任务排期</RouterLink>
          <RouterLink v-if="isSystemDeveloper(session.user)" to="/developer" class="secondary-button">开发者中心</RouterLink>
        </div>
      </div>
      <div v-if="data.nextTraining" class="training-ticket">
        <span>下一次训练</span>
        <strong :title="formatChineseDate(data.nextTraining.date)">{{ formatChineseMonthDay(data.nextTraining.date) }}</strong>
        <p>{{ data.nextTraining.label }} · {{ data.nextTraining.time || '时间待定' }}{{ data.nextTraining.targetGroupName ? ` · ${data.nextTraining.targetGroupName}` : '' }}</p>
        <small>{{ data.nextTraining.location || '集合地点以训练群通知为准' }}</small>
      </div>
      <div v-else class="training-ticket empty-ticket"><span>下一次训练</span><strong>待安排</strong><p>当前学期暂无未结束场次</p><small>训练安排发布后会显示在这里</small></div>
    </section>

    <section v-if="isObserver" class="metric-grid">
      <article class="metric-card">
        <div class="metric-heading"><span>待审批请假</span><small>全队 · 本学期</small></div>
        <strong>{{ data.pendingApprovals }}<em>条</em></strong><p>查看请假申请与审批进度</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>待处理礼服申请</span><small>全队</small></div>
        <strong>{{ data.pendingAssetApprovals }}<em>条</em></strong><p>包含待审批和待出库申请</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>逾期借用</span><small>全队</small></div>
        <strong>{{ data.overdueLoans }}<em>单</em></strong><p>查看超过归还期限的物资记录</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>可用库存</span><small>全队</small></div>
        <strong>{{ data.inventory.available }}<em>件</em></strong><p>总库存 {{ data.inventory.total }} 件 · {{ data.lowStockVariants }} 个规格库存不足</p>
      </article>
    </section>
    <section v-else-if="focusMetrics.length" class="metric-grid" aria-label="岗位重点数据">
      <article v-for="metric in focusMetrics" :key="metric.label" class="metric-card">
        <div class="metric-heading"><span>{{ metric.label }}</span></div>
        <strong>{{ metric.value }}<em>{{ metric.unit }}</em></strong><p>{{ metric.detail }}</p>
      </article>
    </section>
    <section v-else class="metric-grid">
      <article class="metric-card score-card">
        <div class="metric-heading"><span>已登记出勤</span><small>本学期</small></div>
        <strong>{{ data.attendance.present }}<em>次</em></strong><p>包含已登记的迟到、早退</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>请假场次</span><small>本学期</small></div>
        <strong>{{ data.attendance.leave }}<em>次</em></strong><p>已批准请假及负责人补登事假、病假</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>我的请假</span><small>本学期</small></div>
        <strong>{{ data.leaves.total }}<em>次</em></strong>
        <p>{{ data.leaves.pending }} 条待审批 · {{ data.leaves.approved }} 条已批准</p>
      </article>
      <article class="metric-card">
        <div class="metric-heading"><span>未归还物资</span><small>个人借用</small></div>
        <strong>{{ data.activeLoans }}<em>单</em></strong>
        <p>库内可用 {{ data.inventory.available }} / {{ data.inventory.total }} 件</p>
      </article>
    </section>

    <section class="panel workbench-panel snowman-perch" aria-labelledby="workbench-heading">
      <ModuleSnowman :variant="snowmen.workbench" />
      <div class="panel-heading">
        <div><p class="eyebrow">{{ isObserver ? '信息查看' : '岗位常用' }}</p><h3 id="workbench-heading">{{ profile.title }}</h3><p class="workbench-description">{{ profile.description }}</p></div>
      </div>
      <section v-for="group in actionGroups" :key="group.id" class="workbench-action-group" :aria-labelledby="`${group.id}-heading`">
        <h4 :id="`${group.id}-heading`">{{ group.title }}</h4>
        <div :id="group.id" class="workbench-action-grid" :class="{ 'workbench-daily-grid': group.id === 'workbench-daily-actions' }">
          <RouterLink v-for="item in group.items" :key="item.id" :to="item.to" class="workbench-action" :data-tutorial="item.tutorial">
            <span class="workbench-action-icon"><component :is="icons[item.icon]" :size="22" :stroke-width="1.6" aria-hidden="true" /></span>
            <div><strong>{{ item.label }}</strong><small>{{ item.description }}</small></div>
            <IconArrowRight class="action-arrow" :size="17" aria-hidden="true" />
          </RouterLink>
        </div>
      </section>
    </section>

    <div v-if="session.user?.role === 'admin'" class="workbench-personal-summary">
      <span>我的本学期：{{ data.score }} 分<template v-if="data.pendingDeduction">（预扣 {{ data.pendingDeduction }} 分，待封账）</template> · 预计志愿时长 {{ data.volunteerHours }} 小时</span><RouterLink to="/scoring">查看明细</RouterLink>
    </div>
    <div v-else-if="profile.kind === 'logistics'" class="workbench-personal-summary"><span>我的本学期：已登记出勤 {{ data.attendance.present }} 次 · 请假 {{ data.attendance.leave }} 次</span><RouterLink :to="profile.personalActions.find((item) => item.id === 'score')?.to ?? '/scoring'">查看考勤</RouterLink></div>
    <section class="dashboard-lower snowman-row">
      <article class="panel action-panel snowman-perch">
        <ModuleSnowman :variant="snowmen.personal" />
        <div class="panel-heading"><div><p class="eyebrow">{{ isObserver ? '帮助与消息' : '个人事项' }}</p><h3>{{ isObserver ? '查询入口' : '我的常用功能' }}</h3></div></div>
        <div class="action-list">
          <RouterLink v-for="item in personalActions" :key="item.id" :to="item.to" :data-tutorial="item.tutorial"><span><component :is="icons[item.icon]" :size="19" :stroke-width="1.7" aria-hidden="true" /></span><div><strong>{{ item.label }}</strong><small>{{ item.description }}</small></div><IconArrowRight class="action-arrow" :size="18" aria-hidden="true" /></RouterLink>
        </div>
      </article>
      <article class="panel notice-panel snowman-perch" aria-labelledby="workbench-notices">
        <ModuleSnowman :variant="snowmen.notices" />
        <div class="panel-heading">
          <div><p class="eyebrow">{{ isObserver ? '运行概况' : '优先处理' }}</p><h3 id="workbench-notices">{{ isObserver ? '全队事项' : '与我相关的待办' }}</h3></div>
          <button type="button" class="text-button" :disabled="inboxLoading" @click="loadInbox">{{ inboxLoading ? '刷新中…' : '刷新' }}</button>
        </div>
        <div v-if="inboxLoading" class="loading-panel compact" role="status">正在整理待办…</div>
        <div v-else-if="inboxError" class="workbench-inline-error" role="alert"><p>{{ inboxError }}</p><button class="secondary-button" type="button" @click="loadInbox">重新加载待办</button></div>
        <template v-else>
          <div v-if="!visibleNotices.length" class="workbench-empty"><IconInbox :size="30" :stroke-width="1.4" aria-hidden="true" /><strong>{{ isObserver ? '暂无需要关注的事项' : '当前待办已处理完毕' }}</strong><p>新的申请或归还提醒会显示在这里。</p></div>
          <div v-for="item in visibleNotices" :key="item.key" class="notice-item" :class="{ urgent: item.priority === 'URGENT' }">
            <span>{{ item.priority === 'URGENT' ? '逾期' : isObserver ? '记录' : '待办' }}</span>
            <div><strong>{{ displayAccountText(item.title) }}</strong><p>{{ displayAccountText(inboxDescription(item)) }}</p></div>
            <RouterLink :to="item.link">{{ isObserver ? '查看记录' : item.actionLabel }}</RouterLink>
          </div>
          <RouterLink to="/inbox" class="workbench-more">{{ isObserver ? '查看全部消息' : `查看全部待办（${pendingItems.length}）` }} <IconArrowRight :size="15" aria-hidden="true" /></RouterLink>
        </template>
      </article>
    </section>
  </div>
</template>

<style scoped>
.workbench-duty-tags { display: flex; flex-wrap: wrap; gap: 7px; }
.workbench-duty-tags span { padding: 4px 9px; border: 1px solid currentColor; border-radius: 999px; font-size: 11px; opacity: .85; }
.hero-actions { flex-wrap: wrap; }
.workbench-panel { margin-top: 16px; --snowman-extra-margin: calc(16px + var(--snowman-height)); }
.workbench-description { margin: 7px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.workbench-action-group + .workbench-action-group { margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--border, #e6e1d8); }
.workbench-action-group h4 { margin: 0 0 12px; color: var(--ink); font-size: 14px; }
.workbench-action-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.workbench-daily-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.workbench-action { display: flex; align-items: center; gap: 10px; padding: 14px; border: 1px solid var(--border, #e6e1d8); border-radius: 10px; transition: border-color .15s, background .15s; }
.workbench-action:hover { border-color: var(--red-700); background: rgba(163, 30, 45, .035); }
.workbench-action:focus-visible, .workbench-more:focus-visible { outline: 2px solid var(--red-700); outline-offset: 3px; }
.workbench-action-icon { display: grid; place-items: center; flex: 0 0 40px; height: 40px; border-radius: 10px; background: rgba(163, 30, 45, .07); color: var(--red-700); }
.workbench-action > div { min-width: 0; }
.workbench-action strong { display: block; color: var(--ink); font-size: 14px; }
.workbench-action small { display: block; margin-top: 6px; color: var(--muted); font-size: 11px; line-height: 1.6; }
.action-arrow { flex: 0 0 auto; margin-left: auto; }
.workbench-personal-summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 9px; padding: 15px 4px 0; color: var(--muted); font-size: 12px; }
.workbench-personal-summary a, .workbench-more { color: var(--red-700); }
.workbench-empty { display: grid; justify-items: center; gap: 10px; padding: 28px 12px; color: var(--muted); text-align: center; }
.workbench-empty strong { color: var(--ink); font-size: 14px; }
.workbench-empty p { margin: 0; font-size: 12px; }
.workbench-more { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 18px; font-size: 12px; }
.workbench-inline-error p { font-size: 12px; }
.notice-item > div { min-width: 0; overflow-wrap: anywhere; }
@media (min-width: 1400px) { .workbench-action-grid:not(.workbench-daily-grid) { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 1100px) { .workbench-action-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media screen and (max-width: 900px) {
  .dashboard-lower.snowman-row:has(> .snowman-perch > .module-snowman) { padding-block-start: 0; }
  .dashboard-lower > .snowman-perch { --snowman-extra-margin: var(--snowman-height); }
}
@media (max-width: 600px) {
  .hero-actions { margin-top: 16px; }
  .training-ticket { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 10px; width: 100%; margin-top: 16px; padding: 13px 15px; }
  .training-ticket strong { grid-column: 2; grid-row: 1 / 3; align-self: center; margin: 0; font-size: 24px; }
  .training-ticket p { margin: 0; font-size: 12px; }
  .training-ticket small { grid-column: 1 / -1; line-height: 1.5; }
  .workbench-panel { padding: 18px 14px; margin-top: 10px; --snowman-extra-margin: calc(10px + var(--snowman-height)); }
  .workbench-action-grid { gap: 8px; }
  .workbench-action { display: grid; grid-template-columns: 28px minmax(0, 1fr); align-content: start; align-items: center; gap: 8px; padding: 12px 10px; }
  .workbench-action > div { display: contents; }
  .workbench-action-icon { width: 28px; height: 28px; border-radius: 8px; }
  .workbench-action-icon svg { width: 19px; height: 19px; }
  .workbench-action .action-arrow { display: none; }
  .workbench-action strong { font-size: 13px; }
  .workbench-action small { grid-column: 1 / -1; margin: 0; font-size: 11px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .notice-item { flex-wrap: wrap; }
  .notice-item > div { flex: 1; min-width: 120px; }
  .notice-item > a { padding: 7px 0; }
}
</style>
