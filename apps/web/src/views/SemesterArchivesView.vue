<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { computed, onActivated, onBeforeUnmount, onDeactivated, reactive, ref } from 'vue';
import { api, appState, hasCapability, isObserver, refreshSession } from '../api';
import { useRouter } from 'vue-router';
import EmptyState from '../components/EmptyState.vue';

interface Semester {
  id: string; name: string; startsOn: string; endsOn: string; baseHours: number; isActive: boolean;
  status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED'; reviewStartedAt: string | null; closedAt: string | null;
  memberCount: number; leaveCount: number; pendingLeaveCount: number; pendingCancellationCount: number; sessionCount: number;
  openTrainingCount: number; openTaskCount: number;
  firstOpenTrainingId: string | null; firstOpenTaskId: string | null;
  suggestion?: { name: string; startsOn: string; endsOn: string; baseHours: number };
  openSessionCount: number; scoreEventCount: number; finalizedMemberCount: number;
}

const emit = defineEmits<{ semesterContextChanged: [] }>();
const router = useRouter();
const semesters = ref<Semester[]>([]);
const currentSemester = computed(() => semesters.value.find(s => s.isActive));
const canActivate = computed(() => !currentSemester.value || currentSemester.value.status === 'CLOSED');
const overlapsCurrent = (draft: Semester) => Boolean(currentSemester.value && draft.startsOn <= currentSemester.value.endsOn);
const loading = ref(true);
const saving = ref(false);
const showCreate = ref(false);
const error = ref('');
const notice = ref('');
let readRequest: AbortController | undefined;
const form = reactive({
  name: '', startsOn: '', endsOn: '',
  baseHours: 20, copyCurrentMembers: true, activate: false,
});
const statusLabels: Record<Semester['status'], string> = {
  DRAFT: '待启用', ACTIVE: '进行中', REVIEW: '结算复核', CLOSED: '已封账',
};

function statusClass(status: Semester['status']) {
  return status === 'ACTIVE' ? 'approved' : status === 'REVIEW' ? 'pending' : status === 'CLOSED' ? 'cancelled' : 'partial';
}

async function load() {
  readRequest?.abort();
  const request = new AbortController();
  readRequest = request;
  loading.value = true;
  error.value = '';
  try {
    const result = await api<Semester[]>('/semesters', { signal: request.signal });
    if (!request.signal.aborted) semesters.value = result;
  } catch (reason) {
    if (!request.signal.aborted) error.value = reason instanceof Error ? reason.message : '学期数据加载失败';
  } finally {
    if (readRequest === request) {
      readRequest = undefined;
      loading.value = false;
    }
  }
}

function openCreate() {
  error.value = '';
  Object.assign(form, currentSemester.value?.suggestion ?? { name: '', startsOn: '', endsOn: '', baseHours: 20 },
    { copyCurrentMembers: true, activate: false });
  showCreate.value = true;
}

async function refreshAfterActivation(name: string) {
  appState.currentSemesterName = name;
  try {
    const user = await refreshSession();
    if (user && user.role !== 'admin') {
      await router.replace('/');
      return;
    }
  } catch {
    notice.value += '。当前账号权限已变动，请刷新页面或重新登录。';
  }
  emit('semesterContextChanged');
}

async function createSemester() {
  if (saving.value || isObserver.value) return;
  const draft = { ...form };
  if (draft.activate && (!canActivate.value || !window.confirm(`确认创建并立即启用“${draft.name}”？新名单与学期职务将立即生效，分队需重新编组。`))) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/semesters', { method: 'POST', body: JSON.stringify(draft) });
    notice.value = result.message;
    showCreate.value = false;
    if (draft.activate) await refreshAfterActivation(draft.name);
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期创建失败';
  } finally {
    saving.value = false;
  }
}

async function activateSemester(semester: Semester) {
  if (saving.value || isObserver.value) return;
  if (!window.confirm(`确认启用“${semester.name}”吗？新名单、退队安排和学期职务将立即生效。分队需重新编组。`)) return;
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/semesters/${semester.id}/activate`, { method: 'PATCH' });
    notice.value = result.message;
    await refreshAfterActivation(semester.name);
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期切换失败';
  } finally {
    saving.value = false;
  }
}

async function transitionSemester(semester: Semester, action: 'start-review' | 'resume' | 'close') {
  if (saving.value || isObserver.value) return;
  const prompts = {
    'start-review': `确认让“${semester.name}”进入结算复核吗？复核期间将停止队员提交新的请假，但具备权限的审批人员仍可处理遗留记录。`,
    resume: `确认退出“${semester.name}”的结算复核并恢复日常使用吗？`,
    close: `确认正式封账“${semester.name}”吗？系统会保留原始结算，锁定考勤。后续如需重算志愿时长，可在统计导出生成独立版本。`,
  };
  if (!window.confirm(prompts[action])) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/semesters/${semester.id}/${action}`, { method: 'PATCH' });
    notice.value = result.message;
    emit('semesterContextChanged');
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期状态更新失败';
  } finally {
    saving.value = false;
  }
}

onActivated(load);
onDeactivated(() => { showCreate.value = false; });
onBeforeUnmount(() => { readRequest?.abort(); readRequest = undefined; });
</script>

<template>
  <section id="semester-archives" class="panel semester-panel" aria-labelledby="semester-archives-heading" :aria-busy="loading">
    <header class="panel-heading semester-heading">
      <div class="semester-heading-title">
        <h3 id="semester-archives-heading">学期列表</h3>
        <span v-if="!loading && semesters.length" class="muted">{{ semesters.length }} 个学期</span>
      </div>
      <div v-if="!isObserver" class="page-heading-actions">
        <RouterLink class="secondary-button" to="/transition">换届向导</RouterLink>
        <button class="primary-button featured-action" type="button" :disabled="saving || loading" @click="openCreate">创建学期</button>
      </div>
    </header>
    <p v-if="notice" class="alert success" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''">×</button></p>
    <p v-if="error && !showCreate" class="alert error" role="alert">{{ error }}<button type="button" aria-label="关闭错误提示" @click="error = ''">×</button></p>
    <p v-if="loading" class="muted semester-status" role="status">正在读取学期档案…</p>
    <template v-else>
      <button v-if="error && !semesters.length" type="button" class="secondary-button" @click="load">重新读取</button>
      <EmptyState v-else-if="!semesters.length" title="还没有学期" description="创建学期后才能登记请假、考勤与计分。" />
      <div v-else class="semester-list">
        <article v-for="semester in semesters" :key="semester.id" class="semester-card" :class="{ active: semester.isActive }">
          <div class="semester-main">
            <span class="status-pill" :class="statusClass(semester.status)">{{ statusLabels[semester.status] }}{{ semester.isActive ? ' · 当前' : '' }}</span>
            <h4>{{ semester.name }}</h4>
            <p>{{ formatChineseDate(semester.startsOn) }} 至 {{ formatChineseDate(semester.endsOn) }} · 满时长 {{ semester.baseHours }} 小时<span v-if="semester.closedAt"> · {{ formatChineseDateTime(semester.closedAt) }} 封账</span></p>
          </div>
          <div class="semester-counts"><span><strong>{{ semester.memberCount }}</strong>队员</span><span><strong>{{ semester.sessionCount }}</strong>场次</span><span><strong>{{ semester.leaveCount }}</strong>请假</span><span><strong>{{ semester.scoreEventCount }}</strong>流水</span></div>
          <div class="semester-actions">
            <RouterLink v-if="semester.status !== 'DRAFT' && hasCapability('report.export')" class="secondary-button" :to="{ path: '/reports', query: { semesterId: semester.id } }">{{ semester.status === 'CLOSED' ? '导出结算结果' : '核对志愿时长' }}</RouterLink>
            <template v-if="!isObserver && semester.status === 'DRAFT'">
              <small v-if="overlapsCurrent(semester)">草稿已过期或与当前学期重叠</small>
              <small v-else-if="!canActivate">当前学期封账后可启用</small>
              <button class="secondary-button" type="button" :disabled="saving || !canActivate || overlapsCurrent(semester)" @click="activateSemester(semester)">启用此学期</button>
            </template>
            <template v-if="semester.isActive && semester.status !== 'CLOSED'">
              <RouterLink v-if="semester.pendingLeaveCount || semester.pendingCancellationCount" class="text-button" to="/leaves">待审批请假 {{ semester.pendingLeaveCount }} · 销假 {{ semester.pendingCancellationCount }}</RouterLink>
              <RouterLink v-if="semester.firstOpenTrainingId" class="text-button" :to="{ path: '/training-attendance', query: { sessionId: semester.firstOpenTrainingId } }">未封账训练 {{ semester.openTrainingCount }}</RouterLink>
              <RouterLink v-if="semester.firstOpenTaskId" class="text-button" :to="{ path: '/task-attendance', query: { sessionId: semester.firstOpenTaskId } }">未封账任务 {{ semester.openTaskCount }}</RouterLink>
            </template>
            <button v-if="!isObserver && semester.status === 'ACTIVE' && semester.isActive" class="secondary-button" type="button" :disabled="saving" @click="transitionSemester(semester, 'start-review')">进入结算复核</button>
            <template v-if="semester.status === 'REVIEW' && semester.isActive">
              <small v-if="!semester.openSessionCount && !semester.pendingLeaveCount && !semester.pendingCancellationCount">没有待审记录，场次已全部封账或取消</small>
              <button v-if="!isObserver" class="secondary-button" type="button" :disabled="saving" @click="transitionSemester(semester, 'resume')">退出复核</button>
              <button v-if="!isObserver" class="primary-button" type="button" :disabled="saving || Boolean(semester.pendingLeaveCount || semester.pendingCancellationCount || semester.openSessionCount)" @click="transitionSemester(semester, 'close')">完成封账</button>
            </template>
            <span v-if="semester.status === 'CLOSED'" class="archive-note">已归档 {{ semester.finalizedMemberCount }} 人原始结算</span>
          </div>
        </article>
      </div>
    </template>
  </section>

  <div v-if="showCreate" class="modal-backdrop" @click.self="showCreate = false">
    <form class="modal-card" @submit.prevent="createSemester">
      <div class="modal-heading"><h3>创建学期</h3><button type="button" aria-label="关闭新学期表单" @click="showCreate = false">×</button></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <label class="field-label"><span>学期名称</span><input v-model="form.name" minlength="4" maxlength="80" required /></label>
      <div class="form-columns"><label class="field-label"><span>开始日期</span><ChineseDateInput v-model="form.startsOn" type="date" required /></label><label class="field-label"><span>结束日期</span><ChineseDateInput v-model="form.endsOn" type="date" required /></label></div>
      <label class="field-label"><span>全队默认满志愿时长（小时）</span><input v-model.number="form.baseHours" type="number" min="0" max="500" step="0.5" required /></label>
      <label v-if="currentSemester" class="field-label"><span>沿用当前学期在役名单、部门和学期职务</span><select v-model="form.copyCurrentMembers"><option :value="true">创建时复制</option><option :value="false">启用时复制</option></select></label>
      <p v-if="currentSemester" class="form-note">计分规则和训练默认安排在创建时复制。分队需重新编组。</p>
      <label v-if="canActivate" class="check-label"><input v-model="form.activate" type="checkbox" /><span>创建后立即切换为当前学期</span></label>
      <div v-if="form.activate" class="form-note">切换后，新增请假、考勤和计分将归入新学期。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showCreate = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '创建中…' : '创建学期' }}</button></div>
    </form>
  </div>
</template>
<style scoped>
.semester-panel .semester-heading { align-items: center; }
.semester-heading .page-heading-actions { padding-top: 0; }
.semester-heading-title { display: flex; align-items: baseline; gap: 10px; }
.semester-heading-title span { font-size: 13px; }
.semester-status { margin: 12px 0 0; font-size: 13px; }
.semester-list { gap: 12px; }
.semester-card { color: var(--ink); background: var(--surface); border-color: var(--line); border-radius: var(--control-radius); gap: 16px; }
.semester-card.active { background: var(--action-tint); border-color: var(--control-border); box-shadow: inset 3px 0 var(--navy-900); }
.semester-main h4 { margin: 8px 0 5px; font-size: 16px; overflow-wrap: anywhere; }
.semester-main p, .semester-counts span, .semester-actions small, .archive-note { color: var(--muted); font-size: 13px; line-height: 1.6; }
.semester-counts { gap: 0; }
.semester-counts span, .archive-note { background: transparent; padding: 0 6px; }
.semester-counts span + span { border-left: 1px solid var(--line); border-radius: 0; }
.semester-counts strong { color: var(--ink); font-family: inherit; font-size: 18px; font-variant-numeric: tabular-nums; }
.semester-card { grid-template-columns: minmax(0, 1fr) auto; }
.semester-actions { grid-column: 1 / -1; gap: 8px; max-width: none; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--line); }
.semester-actions .text-button { white-space: normal; }
.semester-actions small, .archive-note { width: auto; margin-right: auto; text-align: left; }
.semester-actions small { color: var(--muted); }
.semester-actions button { min-height: 40px; font-size: 14px; }
@media (max-width: 900px) {
  .semester-card { grid-template-columns: minmax(0, 1fr); }
  .semester-actions { justify-content: flex-start; }
}
@media (max-width: 680px) {
  .semester-actions button { min-height: 44px; }
  .semester-counts span { padding-inline: 2px; }
  .semester-heading .page-heading-actions { width: 100%; }
  .semester-heading .page-heading-actions > * { flex: 1; }
}
</style>
