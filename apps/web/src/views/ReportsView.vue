<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { achievementLabels, manualScoreLabels, penaltyLabels, type VolunteerPolicy } from '../volunteer-policy';
import { displayAccountId } from '../account-display';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, apiBlob, session } from '../api';
import { isSystemDeveloper } from '../view-access';
import LeaveHistoryCleanup from '../components/LeaveHistoryCleanup.vue';
import SemesterRecalculation from '../components/SemesterRecalculation.vue';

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
  isActive: boolean;
  missingStudentNo?: boolean;
  memberType: string;
  gradeLabel: string | null;
  orgUnit: string | null;
  score: number;
  addition: number;
  deduction: number;
  pendingAddition: number;
  pendingDeduction: number;
  coefficient: number;
  college: string | null; baseHours: number;
  volunteerHours: number;
  policyVersion: string;
}

interface SemesterResults {
  semester: { id: string; name: string; status: Semester['status']; closedAt: string | null };
  finalized: boolean;
  members: FinalResult[];
  revisions?: { id: string; number: number; createdAt: string; policyVersion: string; changedMembers: number }[];
  revisionId?: string;
  config?: VolunteerPolicy;
}

const policy = ref<VolunteerPolicy | null>(null);
const taskSizes = { LARGE: '大任务', SMALL: '小任务' } as const;
function signedPoints(points: number | null | undefined) {
  return points == null ? '未设置' : points > 0 ? `+${points}` : String(points);
}
function scoreClass(points: number | null | undefined) {
  return !points ? '' : points > 0 ? 'positive' : 'negative';
}

interface RuleGroup {
  name: string;
  labels: string[];
  rows: { name: string; values: Array<number | null> }[];
  factors?: Record<string, number>;
}
const ruleGroups = computed<RuleGroup[]>(() => {
  const config = policy.value;
  if (!config) return [];
  const tasks = (Object.keys(taskSizes) as Array<keyof typeof taskSizes>).map(size => {
    const normal = config.taskRewards?.[size];
    return { name: taskSizes[size], values: [normal, config.taskExceptions?.[size] ?? (normal == null ? null : -normal)] };
  });
  // Existing policy records store deductions with the opposite sign.
  const byIdentity = ['预备役', '其他身份'];
  const presets = Object.entries(penaltyLabels).map(([key, name]) => {
    const pair = config.penalties?.[key];
    return { name, values: pair ? [-pair.reserve, -pair.other] : [null, null] };
  });
  const special = config.trainingDefaults?.specialLeavePenalty;
  if (special) presets.push({ name: '特殊训练请假（非病假）', values: [-special.reserve, -special.other] });
  const groups: RuleGroup[] = [
    { name: '训练出勤', labels: ['正常出勤'], rows: [
      { name: '小训练', values: [config.normalTrainingScores?.WEEKDAY ?? 0] },
      { name: '大训练', values: [config.normalTrainingScores?.WEEKEND ?? 0] },
      { name: '特殊训练', values: [config.specialTrainingReward ?? null] },
    ] },
    { name: '任务计分', labels: ['正常出任务', '迟到、早退或缺勤'], rows: tasks },
    { name: '请假、训练异常与旧任务', labels: byIdentity, rows: presets },
  ];
  const manual = config.manualScores;
  if (manual) groups.push({
    name: '手动计分事项', labels: byIdentity, factors: config.achievementFactors,
    rows: Object.entries(manualScoreLabels).map(([key, name]) => ({ name, values: [manual[key]?.reserve, manual[key]?.other] })),
  });
  return groups;
});
const downloading = ref('');
const loading = ref(false);
const error = ref('');
const notice = ref('');
const route = useRoute();
const router = useRouter();
const semesters = ref<Semester[]>([]);
const selectedSemesterId = ref('');
const selectedCollege = ref('');
const results = ref<SemesterResults | null>(null);
let resultsRequest: AbortController | undefined;
let requestedRevision: string | undefined;
const canExport = computed(() => {
  const user = session.user;
  if (!user || user.role === 'observer') return false;
  return (user.globalCapabilities ?? user.capabilities)?.includes('report.export') ?? user.role === 'admin';
});
const selectedSemester = computed(() => semesters.value.find((item) => item.id === selectedSemesterId.value) ?? null);
const selectedRevision = computed(() => results.value?.revisions?.find(item => item.id === results.value?.revisionId));
const revisionLabel = computed(() => !results.value?.finalized ? '未结算估算'
  : selectedRevision.value ? `重算第 ${selectedRevision.value.number} 版` : '原始结算');
const colleges = computed(() => Array.from(new Set(results.value?.members?.map(m => m.college || '未填写')))
  .sort((a, b) => a.localeCompare(b, 'zh-CN')));
const visibleMembers = computed(() => (results.value?.members ?? [])
  .filter(m => !selectedCollege.value || (m.college || '未填写') === selectedCollege.value));
const reviewGroups = computed(() => {
  const members = visibleMembers.value;
  return [
    { label: '学号未填写', members: members.filter(m => m.missingStudentNo) },
    { label: '书院未填写', members: members.filter(m => !m.college) },
    { label: '已计入的退役或停用队员', members: members.filter(m => m.memberType === 'retired' || m.isActive === false) },
  ].filter(group => group.members.length);
});
const totals = computed(() => {
  const sum = (key: 'volunteerHours' | 'pendingAddition' | 'pendingDeduction') =>
    visibleMembers.value.reduce((total, m) => total + Math.round((m[key] ?? 0) * 100), 0) / 100;
  return { hours: sum('volunteerHours'), addition: sum('pendingAddition'), deduction: sum('pendingDeduction') };
});
const latestRevisionId = computed(() => results.value?.revisions?.[0]?.id ?? 'original');
const canRecalculate = computed(() => canExport.value && session.user?.role === 'admin'
  && (session.user.globalCapabilities ?? session.user.capabilities ?? []).includes('score.manage')
  && results.value?.semester.status === 'CLOSED' && results.value.finalized && !loading.value
  && results.value.revisionId === latestRevisionId.value);
const memberTypeLabels: Record<string, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役',
};
const statusLabels: Record<Semester['status'], string> = {
  DRAFT: '待启用', ACTIVE: '进行中', REVIEW: '结算复核', CLOSED: '已结算',
};

function readSemesterQuery() {
  if (!semesters.value.length) return;
  const requested = route.query.semesterId;
  if (requested !== undefined && !semesters.value.some(item => item.id === requested)) {
    selectedSemesterId.value = '';
    error.value = '该学期不存在或无权访问，请重新选择学期。';
    return;
  }
  selectedSemesterId.value = typeof requested === 'string' ? requested
    : semesters.value.find(item => item.isActive)?.id ?? semesters.value[0].id;
}

function selectSemester(id: string) {
  void router.replace({ query: { ...route.query, semesterId: id } });
}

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
    readSemesterQuery();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '学期档案加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadResults(revisionId?: string) {
  resultsRequest?.abort();
  requestedRevision = revisionId;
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
    const version = revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : '';
    const nextResults = await api<SemesterResults>(`/semesters/${id}/results${version}`, { signal });
    if (signal.aborted || selectedSemesterId.value !== id || !canExport.value) return;
    if (nextResults.semester.id !== id || (revisionId && nextResults.revisionId !== revisionId)) {
      throw new Error('结算版本已变化，请重新读取');
    }
    const config = nextResults.config ?? (session.user?.role === 'admin'
      ? (await api<{config:VolunteerPolicy}>(`/scoring/config/${id}`, { signal })).config : null);
    if (request.signal.aborted || selectedSemesterId.value !== id || !canExport.value) return;
    results.value = nextResults;
    if (selectedSemester.value) selectedSemester.value.status = nextResults.semester.status;
    if (!colleges.value.includes(selectedCollege.value)) selectedCollege.value = '';
    policy.value = config;
  } catch (reason) {
    if (!request.signal.aborted) error.value = reason instanceof Error ? reason.message : '学期结果加载失败';
  } finally {
    if (resultsRequest === request) {
      resultsRequest = undefined;
      loading.value = false;
    }
  }
}

function changeVersion(id: string) {
  if (loading.value || downloading.value || id === results.value?.revisionId) return;
  notice.value = '';
  void loadResults(id);
}

function recalculated(semesterId: string, revisionId: string, message: string) {
  if (semesterId !== selectedSemesterId.value || !canExport.value) return;
  notice.value = message;
  void loadResults(revisionId);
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
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '导出失败';
  } finally {
    downloading.value = '';
  }
}

function exportPath(kind: 'semester' | 'leaves' | 'volunteer-hours') {
  const revision = kind !== 'leaves' && results.value?.finalized ? results.value.revisionId : undefined;
  const college = kind === 'volunteer-hours' ? selectedCollege.value : '';
  return `/reports/${kind}.xlsx?semesterId=${encodeURIComponent(selectedSemesterId.value)}`
    + (revision ? '&revisionId=' + encodeURIComponent(revision) : '')
    + (college ? '&college=' + encodeURIComponent(college) : '');
}

watch(() => route.query.semesterId, readSemesterQuery);
watch(selectedSemesterId, () => { notice.value = ''; selectedCollege.value = ''; void loadResults(); });
onMounted(loadSemesters);
onBeforeUnmount(() => resultsRequest?.abort());
</script>

<template>
  <PageHeading eyebrow="学期数据" :title="canExport ? '统计导出' : '计分说明'" />

  <div v-if="notice" class="alert success" role="status">{{ notice }}</div>
  <div v-if="error" class="alert error" role="alert">
    {{ error }}
    <button v-if="!results && canExport" type="button" class="text-button" :disabled="loading" @click="selectedSemesterId ? loadResults(requestedRevision) : loadSemesters()">重新读取</button>
  </div>

  <section class="reports-grid" :class="{ 'rules-only': !canExport || !policy }">
    <article v-if="canExport" class="panel export-card" data-tutorial="report-export">
      <h3>学期与结算版本</h3>
      <label class="field-label report-semester-select"><span>选择学期</span>
        <select :value="selectedSemesterId" :disabled="loading || !!downloading" @change="selectSemester(($event.target as HTMLSelectElement).value)">
          <option v-if="!selectedSemesterId" value="" disabled>请选择学期</option>
          <option v-for="semester in semesters" :key="semester.id" :value="semester.id">{{ semester.name }} · {{ statusLabels[semester.status] }}</option>
        </select>
      </label>
      <div v-if="selectedSemester" class="selected-semester-note"><span class="status-pill" :class="selectedSemester.status === 'CLOSED' ? 'cancelled' : selectedSemester.status === 'REVIEW' ? 'pending' : 'approved'">{{ statusLabels[selectedSemester.status] }}</span><small>{{ formatChineseDate(selectedSemester.startsOn) }} 至 {{ formatChineseDate(selectedSemester.endsOn) }}</small></div>
      <label v-if="results?.finalized && results.revisionId" class="field-label report-semester-select">
        <span>结算版本</span>
        <select :value="results.revisionId" :disabled="loading || !!downloading" @change="changeVersion(($event.target as HTMLSelectElement).value)">
          <option v-for="item in results.revisions" :key="item.id" :value="item.id">
            重算第 {{ item.number }} 版{{ item.id === latestRevisionId ? '（最新）' : '' }} · {{ formatChineseDateTime(item.createdAt, { seconds: false }) }}
          </option>
          <option value="original">原始结算{{ results.semester.closedAt ? ' · ' + formatChineseDateTime(results.semester.closedAt, { seconds: false }) : '' }}</option>
        </select>
      </label>
      <div class="export-actions">
        <button class="secondary-button" type="button" :disabled="!!downloading || loading || !results || !selectedSemester" @click="download(exportPath('semester'), `${selectedSemester?.name}综合统计-${revisionLabel}.xlsx`)">{{ downloading === exportPath('semester') ? '正在生成…' : '导出全队综合表' }}</button>
        <button class="secondary-button" type="button" :disabled="!!downloading || loading || !selectedSemester" @click="download(exportPath('leaves'), `${selectedSemester?.name}请假记录.xlsx`)">{{ downloading === exportPath('leaves') ? '正在生成…' : '导出全队请假记录' }}</button>
      </div>
      <small class="muted export-note">综合表含联系方式、考勤、计分、请假和物资明细<template v-if="isSystemDeveloper(session.user)">及操作日志</template>。仅报送时长时，请用下方的志愿时长表。</small>
    </article>

    <article v-if="policy" class="panel policy-card">
      <div class="panel-heading"><div><h3>{{ results?.finalized ? revisionLabel + '规则' : '志愿时长配置' }}</h3></div><RouterLink v-if="session.user?.role === 'admin'" class="text-button" :to="{ name: 'settings-volunteer-policy' }">配置当前学期制度</RouterLink></div>
      <div class="formula-box"><span>志愿时长计算</span><strong>书院满时长 × 得分比例 × 身份系数 × 书院系数</strong><small v-if="policy">得分比例＝得分 ÷ 基础满分 {{ policy.baseScore }}。四舍五入保留 {{ policy.decimals }} 位小数{{ policy.capAtFullHours ? '，不超过书院满时长' : '，不设满时长上限' }}。固定发放身份不使用得分比例。</small></div>
      <div v-if="policy" class="coefficient-row"><div><span>预备役第一学期</span><strong>{{ policy.coefficients.reserve_first }}</strong></div><div><span>预备役第二学期</span><strong>{{ policy.coefficients.reserve_second }}</strong></div><div><span>正式役队员</span><strong>{{ policy.coefficients.formal }}</strong></div></div>
    </article>
  </section>

  <section v-if="canExport" class="panel semester-result-panel">
    <div class="panel-heading">
      <div class="result-title">
        <h3>志愿时长</h3>
        <span v-if="results" class="muted">{{ results.semester.name }}</span>
        <span v-if="results" class="status-pill" :class="results.finalized ? 'approved' : 'pending'">{{ revisionLabel }}</span>
        <span v-if="selectedRevision" class="muted">{{ selectedRevision.changedMembers }} 人有变动</span>
      </div>
      <SemesterRecalculation v-if="canRecalculate && results" :key="results.semester.id" :semester="results.semester"
        :disabled="!!downloading" :baseline="revisionLabel" @created="recalculated" />
      <button v-else-if="results?.finalized && results.revisionId !== latestRevisionId && results.revisions?.length"
        type="button" class="text-button" :disabled="!!downloading" @click="changeVersion(latestRevisionId)">查看最新版本</button>
    </div>
    <div v-if="loading" class="loading-panel">正在读取学期结果…</div>
    <template v-else-if="results?.members.length">
      <div class="hours-bar">
        <select v-model="selectedCollege" class="table-select" aria-label="志愿时长书院筛选" :disabled="!!downloading">
          <option value="">全部书院</option>
          <option v-for="college in colleges" :key="college" :value="college">{{ college === '未填写' ? '书院未填写' : college }}</option>
        </select>
        <span>{{ visibleMembers.length }} 人 · {{ results.finalized ? '合计' : '预计合计' }} <strong>{{ totals.hours }} 小时</strong></span>
        <button class="primary-button" type="button" :disabled="!!downloading || !visibleMembers.length || results.semester.status === 'DRAFT'"
          @click="download(exportPath('volunteer-hours'), `${results?.semester.name}-${selectedCollege || '全队'}-志愿时长-${revisionLabel}.xlsx`)">
          {{ downloading === exportPath('volunteer-hours') ? '正在生成…' : results.finalized ? '导出志愿时长' : '导出预计志愿时长' }}
        </button>
      </div>
      <details v-if="reviewGroups.length" class="hours-review">
        <summary>报送前核对<span v-for="group in reviewGroups" :key="group.label">{{ group.label }} {{ group.members.length }} 人</span></summary>
        <p v-for="group in reviewGroups" :key="group.label"><strong>{{ group.label }}</strong>　{{ group.members.map(m => m.displayName).join('、') }}</p>
      </details>
      <p v-if="totals.addition || totals.deduction" class="pending-scores">
        待入账 <strong v-if="totals.addition">{{ signedPoints(totals.addition) }}</strong>
        <strong v-if="totals.deduction">{{ signedPoints(-totals.deduction) }}</strong> 分，尚未计入预计时长。
      </p>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead><tr><th>队员</th><th>身份 / 组织</th><th>加分</th><th>扣分</th><th>{{ results.finalized ? '最终得分' : '已入账得分' }}</th><th>系数</th><th>{{ results.finalized ? '志愿时长' : '预计时长' }}</th></tr></thead>
          <tbody>
            <tr v-for="member in visibleMembers" :key="member.id">
              <td><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }}</small></td>
              <td>{{ memberTypeLabels[member.memberType] ?? member.memberType }}<small>{{ member.orgUnit || '未分组' }} · {{ member.college || '书院未填写' }}</small></td>
              <td :class="scoreClass(member.addition)">{{ signedPoints(member.addition) }}<small v-if="member.pendingAddition">待入账 {{ signedPoints(member.pendingAddition) }}</small></td>
              <td :class="scoreClass(member.deduction)">{{ signedPoints(member.deduction) }}<small v-if="member.pendingDeduction">待入账 {{ signedPoints(-member.pendingDeduction) }}</small></td>
              <td><strong>{{ member.score }}</strong></td><td>{{ member.coefficient }}</td>
              <td><strong>{{ member.volunteerHours }} 小时</strong><small>满时长 {{ member.baseHours }} 小时</small></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <p v-else class="muted">该学期暂无可显示的队员结果。</p>
  </section>

  <section v-if="policy" class="panel rules-panel">
    <div class="panel-heading"><h3>{{ results ? '所选学期计分规则' : '本学期计分规则' }}</h3><span class="muted">基础满分 {{ policy.baseScore }} 分</span></div>
    <details v-for="(group, index) in ruleGroups" :key="group.name" :open="index < 2">
      <summary>{{ group.name }}</summary>
      <table class="data-table rule-table" :aria-label="group.name">
        <thead><tr><th>事项</th><th v-for="label in group.labels" :key="label">{{ label }}</th></tr></thead>
        <tbody>
          <tr v-for="row in group.rows" :key="row.name">
            <td>{{ row.name }}</td>
            <td v-for="(value, column) in row.values" :key="column" :class="scoreClass(value)">{{ signedPoints(value) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="group.factors" class="award-factors">
        <strong>竞赛系数</strong>
        <span v-for="(label, key) in achievementLabels" :key="key">{{ label }} × {{ group.factors[key] }}</span>
      </div>
    </details>
  </section>

  <LeaveHistoryCleanup v-if="session.user?.role === 'admin'" :semesters="semesters" :selected-semester-id="selectedSemesterId" />
</template>

<style scoped>
.reports-grid.rules-only { grid-template-columns: 1fr; }
.export-card::after { display: none; }
.export-card .report-semester-select { max-width: none; }
.export-actions, .hours-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px; }
.export-actions { margin-top: 16px; }
.export-note { display: block; margin-top: 10px; }
.hours-bar { margin-bottom: 16px; }
.hours-bar select { width: auto; max-width: 100%; }
.hours-bar button { margin-left: auto; }
.hours-review { margin-bottom: 14px; padding: 10px 14px; background: var(--action-tint); border-radius: var(--control-radius); }
.hours-review summary { cursor: pointer; font-weight: 700; }
.hours-review span { display: inline-block; margin-inline-start: 14px; font-size: var(--text-small); color: var(--muted); }
.hours-review p { margin: 8px 0 0; line-height: 1.6; overflow-wrap: anywhere; }
.hours-bar strong, .pending-scores strong { font-variant-numeric: tabular-nums; }
.pending-scores { font-size: var(--text-small); margin: 0 0 14px; }
.pending-scores strong + strong { margin-left: 8px; }
.result-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.result-title .muted { font-size: var(--text-small); }
.rules-panel details { border-top: 1px solid var(--line); }
.rules-panel summary { cursor: pointer; padding: 14px 0; font-weight: 600; }
.rules-panel .rule-table { min-width: 0; margin-bottom: 12px; table-layout: fixed; }
.rules-panel .rule-table th { white-space: normal; }
.rule-table :is(th, td):not(:first-child) { text-align: right; font-variant-numeric: tabular-nums; }
.award-factors { display: flex; flex-wrap: wrap; gap: 8px 20px; font-size: var(--text-small); }
@media (max-width: 540px) {
  .hours-bar button, .export-actions button { width: 100%; }
  .rules-panel .rule-table :is(th, td) { padding-inline: 5px; }
}
</style>
