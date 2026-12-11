<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { penaltyLabels, type VolunteerPolicy } from '../volunteer-policy';
import { displayAccountId } from '../account-display';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, apiBlob, session } from '../api';
import { isSystemDeveloper } from '../view-access';
import LeaveHistoryCleanup from '../components/LeaveHistoryCleanup.vue';

interface Semester {
  id: string;
  name: string;
  status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';
  isActive: boolean;
  startsOn: string;
  endsOn: string;
  finalizedMemberCount: number;
}

interface FinalResult {
  id: string;
  username: string;
  displayName: string;
  memberType: string;
  gradeLabel: string | null;
  orgUnit: string | null;
  score: number;
  addition: number;
  deduction: number;
  coefficient: number;
  college: string | null; baseHours: number;
  volunteerHours: number;
  policyVersion: string;
}

interface SemesterResults {
  semester: { id: string; name: string; status: Semester['status']; closedAt: string | null };
  finalized: boolean;
  members: FinalResult[];
}

const policy = ref<VolunteerPolicy | null>(null);
const downloading = ref('');
const loading = ref(false);
const error = ref('');
const semesters = ref<Semester[]>([]);
const selectedSemesterId = ref('');
const results = ref<SemesterResults | null>(null);
let resultsRequest: AbortController | undefined;
const canExport = computed(() => {
  const user = session.user;
  if (!user || user.role === 'observer') return false;
  return (user.globalCapabilities ?? user.capabilities)?.includes('report.export') ?? user.role === 'admin';
});
const selectedSemester = computed(() => semesters.value.find((item) => item.id === selectedSemesterId.value) ?? null);
const memberTypeLabels: Record<string, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役',
};
const statusLabels: Record<Semester['status'], string> = {
  DRAFT: '待启用', ACTIVE: '进行中', REVIEW: '结算复核', CLOSED: '已封账',
};

async function loadSemesters() {
  if (!canExport.value) {
    try { policy.value = (await api<{config:VolunteerPolicy}>('/scoring/rules')).config; }
    catch (reason) { error.value = reason instanceof Error ? reason.message : '当前制度读取失败'; }
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    semesters.value = await api<Semester[]>('/semesters');
    selectedSemesterId.value = semesters.value.find((item) => item.isActive)?.id ?? semesters.value[0]?.id ?? '';
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期档案加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadResults() {
  resultsRequest?.abort();
  resultsRequest = undefined;
  results.value = null;
  if (!canExport.value) return;
  policy.value = null;
  const id = selectedSemesterId.value;
  if (!id) {
    loading.value = false;
    return;
  }
  const request = new AbortController();
  resultsRequest = request;
  loading.value = true;
  error.value = '';
  try {
    const { signal } = request;
    const [nextResults, nextPolicy] = await Promise.all([
      api<SemesterResults>(`/semesters/${id}/results`, { signal }),
      api<{config:VolunteerPolicy}>(`/scoring/config/${id}`, { signal }),
    ]);
    if (request.signal.aborted || selectedSemesterId.value !== id || !canExport.value) return;
    results.value = nextResults;
    policy.value = nextPolicy.config;
  } catch (reason) {
    if (!request.signal.aborted) error.value = reason instanceof Error ? reason.message : '学期结果加载失败';
  } finally {
    if (resultsRequest === request) {
      resultsRequest = undefined;
      loading.value = false;
    }
  }
}

async function download(path: string, filename: string) {
  if (downloading.value) return;
  downloading.value = path;
  error.value = '';
  try {
    const blob = await apiBlob(path);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '导出失败';
  } finally {
    downloading.value = '';
  }
}

function exportPath(kind: 'semester' | 'leaves') {
  const endpoint = kind === 'semester' ? '/reports/semester.xlsx' : '/reports/leaves.xlsx';
  return `${endpoint}?semesterId=${encodeURIComponent(selectedSemesterId.value)}`;
}

watch(selectedSemesterId, loadResults);
onMounted(loadSemesters);
onBeforeUnmount(() => resultsRequest?.abort());
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">{{ canExport ? '规则与导出' : '当前学期制度' }}</p><h2>{{ canExport ? '统计导出与计分规则' : '志愿时长计分说明' }}</h2><p>{{ canExport ? '选择任意学期查看结果；已封账学期使用锁定快照，不会随之后的队员资料或业务调整发生变化。' : '查看当前生效的志愿时长规则；个人预计时长和计分流水可在“志愿计分”查看。' }}</p></div>
  </section>

  <div v-if="error" class="alert error">{{ error }}</div>

  <section class="reports-grid" :class="{ 'rules-only': !canExport }">
    <article v-if="canExport" class="panel export-card" data-tutorial="report-export">
      <div class="export-symbol">表</div>
      <p class="eyebrow">表格导出</p>
      <h3>学期综合工作簿</h3>
      <p>一次导出队员、志愿时长、考勤、计分、请假，以及物资借还、消耗、库存流水和类别申请九张工作表。<template v-if="isSystemDeveloper(session.user)">平台开发者还可随表导出操作日志。</template></p>
      <label class="field-label report-semester-select"><span>选择学期</span><select v-model="selectedSemesterId" :disabled="loading"><option v-for="semester in semesters" :key="semester.id" :value="semester.id">{{ semester.name }} · {{ statusLabels[semester.status] }}</option></select></label>
      <div v-if="selectedSemester" class="selected-semester-note"><span class="status-pill" :class="selectedSemester.status === 'CLOSED' ? 'cancelled' : selectedSemester.status === 'REVIEW' ? 'pending' : 'approved'">{{ statusLabels[selectedSemester.status] }}</span><small>{{ formatChineseDate(selectedSemester.startsOn) }} 至 {{ formatChineseDate(selectedSemester.endsOn) }}</small></div>
      <button class="primary-button" type="button" :disabled="Boolean(downloading) || !selectedSemester" @click="download(exportPath('semester'), `${selectedSemester?.name ?? '国旗队学期'}综合统计.xlsx`)">{{ downloading === exportPath('semester') ? '正在生成…' : '导出综合 Excel' }}</button>
      <button class="secondary-button export-secondary" type="button" :disabled="Boolean(downloading) || !selectedSemester" @click="download(exportPath('leaves'), `${selectedSemester?.name ?? '国旗队学期'}请假记录.xlsx`)">仅导出请假记录</button>
    </article>

    <article class="panel policy-card">
      <div class="panel-heading"><div><p class="eyebrow">{{ canExport ? '所选学期制度' : '当前学期制度' }}</p><h3>{{ results?.finalized ? '已封账规则' : '志愿时长配置' }}</h3></div><RouterLink v-if="session.user?.role === 'admin'" class="text-button" :to="{ name: 'settings-volunteer-policy' }">配置制度</RouterLink></div>
      <div class="formula-box"><span>预计志愿时长</span><strong>书院满时长 × 得分比例 × 身份系数 × 书院系数</strong><small v-if="policy">得分比例＝得分 ÷ 基础满分 {{ policy.baseScore }}；四舍五入保留 {{ policy.decimals }} 位小数{{ policy.capAtFullHours ? '，不超过书院满时长' : '，不设满时长上限' }}。固定发放身份不使用得分比例。</small></div>
      <div v-if="policy" class="coefficient-row"><div><span>预备役第一学期</span><strong>{{ policy.coefficients.reserve_first }}</strong></div><div><span>预备役第二学期</span><strong>{{ policy.coefficients.reserve_second }}</strong></div><div><span>正式役队员</span><strong>{{ policy.coefficients.formal }}</strong></div></div>
    </article>
  </section>

  <section v-if="canExport" class="panel semester-result-panel">
    <div class="panel-heading">
      <div><p class="eyebrow">学期结果</p><h3>{{ results?.semester.name ?? '学期结果预览' }}</h3></div>
      <span v-if="results" class="status-pill" :class="results.finalized ? 'cancelled' : 'pending'">{{ results.finalized ? '已锁定结果' : '实时估算' }}</span>
    </div>
    <div v-if="loading" class="loading-panel">正在读取学期结果…</div>
    <div v-else-if="results?.members.length" class="data-table-wrap">
      <table class="data-table">
        <thead><tr><th>队员</th><th>身份 / 组织</th><th>加分</th><th>扣分</th><th>最终得分</th><th>系数</th><th>志愿时长</th></tr></thead>
        <tbody><tr v-for="member in results.members" :key="member.id"><td><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }}</small></td><td>{{ memberTypeLabels[member.memberType] ?? member.memberType }}<small>{{ member.orgUnit || '未分组' }} · {{ member.college || '书院未填写' }}</small></td><td class="positive">+{{ member.addition }}</td><td class="negative">{{ member.deduction }}</td><td><strong>{{ member.score }}</strong></td><td>{{ member.coefficient }}</td><td><strong>{{ member.volunteerHours }} 小时</strong><small>满时长 {{ member.baseHours }} 小时</small></td></tr></tbody>
      </table>
    </div>
    <p v-else class="muted">该学期暂无可显示的队员结果。</p>
  </section>

  <section v-if="policy" class="panel rules-panel">
    <div v-if="policy.taskRewards">
      <div class="panel-heading"><div><p class="eyebrow">{{ canExport ? '所选学期制度' : '当前学期制度' }}</p><h3>大小任务计分</h3></div></div>
      <p class="muted">以下分值用于新发布的任务；已发布任务保留发布时的分值。异常不加分，改为扣同样分值，不区分身份和岗位，封账后正式入账。</p>
      <div class="data-table-wrap"><table class="data-table rule-table"><thead><tr><th>任务类别</th><th>正常出任务</th><th>迟到、早退或缺勤</th></tr></thead><tbody><tr><td>大任务</td><td class="positive">+{{ policy.taskRewards.LARGE }}</td><td class="negative">−{{ policy.taskRewards.LARGE }}</td></tr><tr><td>小任务</td><td class="positive">+{{ policy.taskRewards.SMALL }}</td><td class="negative">−{{ policy.taskRewards.SMALL }}</td></tr></tbody></table></div>
    </div>
    <div class="panel-heading"><div><p class="eyebrow">{{ canExport ? '所选学期制度' : '当前学期制度' }}</p><h3>训练与旧任务扣分对照</h3></div><span class="muted">基础满分 {{ policy.baseScore }} 分</span></div>
    <div class="data-table-wrap"><table class="data-table rule-table"><thead><tr><th>事项</th><th>预备役扣分</th><th>其他身份扣分</th></tr></thead><tbody><tr v-for="(label,key) in penaltyLabels" :key="key"><td>{{ label }}</td><td class="points">{{ -policy.penalties[key].reserve }}</td><td class="points">{{ -policy.penalties[key].other }}</td></tr><tr v-if="policy.trainingDefaults"><td>特殊训练请假（非病假）{{ policy.trainingDefaults.enabledPeriods.includes('SPECIAL') ? '' : ' · 发布未启用' }}</td><td class="points">{{ -policy.trainingDefaults.specialLeavePenalty.reserve }}</td><td class="points">{{ -policy.trainingDefaults.specialLeavePenalty.other }}</td></tr></tbody></table></div>
  </section>

  <LeaveHistoryCleanup v-if="session.user?.role === 'admin'" :semesters="semesters" :selected-semester-id="selectedSemesterId" />
</template>

<style scoped>
.reports-grid.rules-only { grid-template-columns: 1fr; }
</style>
