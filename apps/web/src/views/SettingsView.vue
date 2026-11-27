<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { isObserver } from '../api';
import { onMounted, reactive, ref } from 'vue';
import { api, appState, authToken, downloadUrl } from '../api';
import VolunteerPolicySettings from '../components/VolunteerPolicySettings.vue';
import TrainingDefaultsSettings from '../components/TrainingDefaultsSettings.vue';
import EmptyState from '../components/EmptyState.vue';

interface Semester {
  id: string; name: string; startsOn: string; endsOn: string; baseHours: number; isActive: boolean;
  status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED'; reviewStartedAt: string | null; closedAt: string | null;
  memberCount: number; leaveCount: number; pendingLeaveCount: number; pendingCancellationCount: number; sessionCount: number;
  openSessionCount: number; scoreEventCount: number; finalizedMemberCount: number;
}

const semesters = ref<Semester[]>([]);
const loading = ref(true);
const saving = ref(false);
const downloading = ref(false);
const showCreate = ref(false);
const error = ref('');
const notice = ref('');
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
  loading.value = true;
  try {
    semesters.value = await api<Semester[]>('/semesters');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期数据加载失败';
  } finally {
    loading.value = false;
  }
}

async function refreshSemesters() { semesters.value = await api<Semester[]>('/semesters'); }

async function createSemester() {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/semesters', { method: 'POST', body: JSON.stringify(form) });
    notice.value = result.message;
    showCreate.value = false;
    await load();
    if (form.activate) appState.currentSemesterName = form.name;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期创建失败';
  } finally {
    saving.value = false;
  }
}

async function activateSemester(semester: Semester) {
  if (!window.confirm(`确认启用“${semester.name}”吗？之后新增请假、考勤和计分将进入该学期。`)) return;
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/semesters/${semester.id}/activate`, { method: 'PATCH' });
    notice.value = result.message;
    appState.currentSemesterName = semester.name;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期切换失败';
  } finally {
    saving.value = false;
  }
}

async function transitionSemester(semester: Semester, action: 'start-review' | 'resume' | 'close') {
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
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期状态更新失败';
  } finally {
    saving.value = false;
  }
}

async function downloadSnapshot() {
  downloading.value = true;
  try {
    const response = await fetch(downloadUrl('/reports/backup.json'), { headers: { Authorization: `Bearer ${authToken()}` } });
    if (!response.ok) throw new Error('数据快照生成失败');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `国旗队业务数据快照-${new Date().toLocaleDateString('sv-SE')}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '数据快照生成失败';
  } finally {
    downloading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">学年与系统</p><h2>学期、换届与数据保护</h2><p>期末先进入结算复核，处理完待审批与未封账场次后封账；最终时长会生成独立快照。</p></div>
    <div v-if="!isObserver" class="page-heading-actions"><RouterLink class="secondary-button" to="/transition">使用换届向导</RouterLink><button class="primary-button" type="button" @click="showCreate = true">＋ 普通创建学期</button></div>
  </section>
  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在读取学期档案…</div>
  <template v-else>
    <nav class="settings-section-links" aria-label="系统设置栏目"><a href="#volunteer-policy">志愿时长设置</a><a href="#training-defaults">训练默认信息设置</a><a href="#semester-archives">学期档案</a></nav>
    <VolunteerPolicySettings @saved="refreshSemesters" />
    <TrainingDefaultsSettings />
    <section id="semester-archives" class="panel semester-panel">
      <div class="panel-heading"><div><p class="eyebrow">学期档案</p><h3>学期档案</h3></div><span class="muted">{{ semesters.length }} 个学期</span></div>
      <EmptyState v-if="!semesters.length" title="还没有学期" description="创建学期后才能登记请假、考勤与计分。" />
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
    </section>

    <section class="settings-lower">
      <article class="panel data-protection-card">
        <p class="eyebrow">业务快照</p><h3>下载业务数据快照</h3><p>导出账号资料（不含密码摘要）、学期、请假、考勤、计分和物资流水，适合日常留档检查。</p>
        <button v-if="!isObserver" class="primary-button" type="button" :disabled="downloading" @click="downloadSnapshot">{{ downloading ? '正在生成…' : '下载 JSON 快照' }}</button>
      </article>
      <article class="panel docker-storage-card">
        <p class="eyebrow">完整数据库备份</p><h3>完整数据库备份</h3><p>完整备份包含登录凭据摘要，只应保存在受保护的本机磁盘。项目已经提供安全备份脚本：</p>
        <code>powershell -ExecutionPolicy Bypass -File .\scripts\backup-database.ps1</code>
        <small>备份默认保存在项目的 backups 文件夹，不会被 Git 提交。</small>
      </article>
    </section>
  </template>

  <div v-if="showCreate" class="modal-backdrop" @click.self="showCreate = false">
    <form class="modal-card" @submit.prevent="createSemester">
      <div class="modal-heading"><div><p class="eyebrow">新学期</p><h3>创建新学期档案</h3></div><button type="button" @click="showCreate = false">×</button></div>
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
.settings-section-links { display:flex;flex-wrap:wrap;gap:10px;margin:0 0 20px; }.settings-section-links a { padding:10px 14px;border:1px solid var(--line);background:var(--surface);border-radius:8px;font-size:13px;white-space:nowrap; }
@media(max-width:680px) {
  .settings-lower { grid-template-columns:minmax(0,1fr); }
  .settings-lower > article { min-width:0; }
}
</style>
