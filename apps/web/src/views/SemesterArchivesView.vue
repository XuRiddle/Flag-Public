<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { onActivated, onBeforeUnmount, onDeactivated, reactive, ref } from 'vue';
import { api, appState, isObserver } from '../api';
import EmptyState from '../components/EmptyState.vue';

interface Semester {
  id: string; name: string; startsOn: string; endsOn: string; baseHours: number; isActive: boolean;
  status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED'; reviewStartedAt: string | null; closedAt: string | null;
  memberCount: number; leaveCount: number; pendingLeaveCount: number; pendingCancellationCount: number; sessionCount: number;
  openSessionCount: number; scoreEventCount: number; finalizedMemberCount: number;
}

const emit = defineEmits<{ semesterContextChanged: [] }>();
const semesters = ref<Semester[]>([]);
const loading = ref(true);
const saving = ref(false);
const showCreate = ref(false);
const error = ref('');
const notice = ref('');
let readRequest: AbortController | undefined;
const form = reactive({
  name: '2026—2027学年春季学期', startsOn: '2027-02-22', endsOn: '2027-07-11',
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

async function createSemester() {
  if (saving.value || isObserver.value) return;
  const draft = { ...form };
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/semesters', { method: 'POST', body: JSON.stringify(draft) });
    notice.value = result.message;
    showCreate.value = false;
    if (draft.activate) {
      appState.currentSemesterName = draft.name;
      emit('semesterContextChanged');
    }
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期创建失败';
  } finally {
    saving.value = false;
  }
}

async function activateSemester(semester: Semester) {
  if (saving.value || isObserver.value) return;
  if (!window.confirm(`确认启用“${semester.name}”吗？之后新增请假、考勤和计分将进入该学期。`)) return;
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/semesters/${semester.id}/activate`, { method: 'PATCH' });
    notice.value = result.message;
    appState.currentSemesterName = semester.name;
    emit('semesterContextChanged');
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
    close: `确认正式封账“${semester.name}”吗？系统会锁定最终志愿时长，封账后不能再修改该学期记录。`,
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
      <div>
        <div class="semester-heading-title">
          <h3 id="semester-archives-heading">学期档案</h3>
          <span v-if="!loading && semesters.length" class="muted">{{ semesters.length }} 个学期</span>
        </div>
        <p>期末先进入结算复核，处理待审批事项和未封账场次。正式封账后保存最终志愿时长快照。</p>
      </div>
      <div v-if="!isObserver" class="page-heading-actions">
        <RouterLink class="secondary-button" to="/transition">使用换届向导</RouterLink>
        <button class="primary-button" type="button" :disabled="saving" @click="showCreate = true">＋ 普通创建学期</button>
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
          <div class="semester-main"><span class="status-pill" :class="statusClass(semester.status)">{{ statusLabels[semester.status] }}{{ semester.isActive ? ' · 当前' : '' }}</span><h3>{{ semester.name }}</h3><p>{{ formatChineseDate(semester.startsOn) }} 至 {{ formatChineseDate(semester.endsOn) }} · 满时长 {{ semester.baseHours }} 小时<span v-if="semester.closedAt"> · {{ formatChineseDateTime(semester.closedAt) }} 封账</span></p></div>
          <div class="semester-counts"><span><strong>{{ semester.memberCount }}</strong>队员</span><span><strong>{{ semester.sessionCount }}</strong>场次</span><span><strong>{{ semester.leaveCount }}</strong>请假</span><span><strong>{{ semester.scoreEventCount }}</strong>流水</span></div>
          <div class="semester-actions">
            <button v-if="!isObserver && semester.status === 'DRAFT'" class="secondary-button" type="button" :disabled="saving" @click="activateSemester(semester)">启用此学期</button>
            <button v-if="!isObserver && semester.status === 'ACTIVE' && semester.isActive" class="secondary-button" type="button" :disabled="saving" @click="transitionSemester(semester, 'start-review')">进入结算复核</button>
            <template v-if="semester.status === 'REVIEW' && semester.isActive">
              <small v-if="semester.pendingLeaveCount || semester.pendingCancellationCount || semester.openSessionCount">尚有 {{ semester.pendingLeaveCount }} 条待审批请假、{{ semester.pendingCancellationCount }} 条待审批销假、{{ semester.openSessionCount }} 个未封账场次</small>
              <RouterLink v-if="semester.pendingLeaveCount || semester.pendingCancellationCount" class="text-button" to="/leaves">处理请假与销假</RouterLink>
              <button v-if="!isObserver" class="secondary-button" type="button" :disabled="saving" @click="transitionSemester(semester, 'resume')">退出复核</button>
              <button v-if="!isObserver" class="primary-button" type="button" :disabled="saving || Boolean(semester.pendingLeaveCount || semester.pendingCancellationCount || semester.openSessionCount)" @click="transitionSemester(semester, 'close')">完成封账</button>
            </template>
            <span v-if="semester.status === 'CLOSED'" class="archive-note">已锁定 {{ semester.finalizedMemberCount }} 人最终结果</span>
          </div>
        </article>
      </div>
    </template>
  </section>

  <div v-if="showCreate" class="modal-backdrop" @click.self="showCreate = false">
    <form class="modal-card" @submit.prevent="createSemester">
      <div class="modal-heading"><div><p class="eyebrow">新学期</p><h3>创建新学期档案</h3></div><button type="button" aria-label="关闭新学期表单" @click="showCreate = false">×</button></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <label class="field-label"><span>学期名称</span><input v-model="form.name" minlength="4" maxlength="80" required /></label>
      <div class="form-columns"><label class="field-label"><span>开始日期</span><ChineseDateInput v-model="form.startsOn" type="date" required /></label><label class="field-label"><span>结束日期</span><ChineseDateInput v-model="form.endsOn" type="date" required /></label></div>
      <label class="field-label"><span>全队默认满志愿时长</span><input v-model.number="form.baseHours" type="number" min="0" max="500" step="0.5" required /></label>
      <label class="check-label"><input v-model="form.copyCurrentMembers" type="checkbox" /><span>复制当前学期队员名单和身份</span></label>
      <label class="check-label"><input v-model="form.activate" type="checkbox" /><span>创建后立即切换为当前学期</span></label>
      <div class="form-note">建议先创建但不立即启用。当前学期完成封账后，再启用新学期并到“队员管理”调整新学期身份。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showCreate = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '创建中…' : '创建学期' }}</button></div>
    </form>
  </div>
</template>
<style scoped>
.semester-heading { align-items: flex-start; flex-wrap: wrap; }
.semester-heading > div:first-child { flex: 1 1 320px; min-width: 0; }
.semester-heading-title { display: flex; align-items: baseline; gap: 10px; }
.semester-heading-title span { font-size: 12px; }
.semester-heading p { margin: 7px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
.semester-status { margin: 12px 0 0; font-size: 13px; }
.semester-card { color: var(--ink); background: var(--surface-raised, var(--surface)); border-color: var(--line); }
.semester-card.active { background: var(--action-tint); border-color: var(--control-border); }
.semester-main p, .semester-counts span, .semester-actions small, .archive-note { color: var(--muted); font-size: 12px; }
.semester-main p { line-height: 1.6; }
.semester-counts span, .archive-note { background: var(--surface); border: 1px solid var(--line); }
.semester-counts strong { color: var(--ink); }
.semester-actions button { min-height: 40px; font-size: 13px; }
@media (max-width: 680px) {
  .semester-actions button { min-height: 44px; }
  .semester-main h3 { overflow-wrap: anywhere; }
  .semester-counts span { padding-inline: 4px; }
}
</style>
