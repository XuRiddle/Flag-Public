<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import EmptyState from '../components/EmptyState.vue';

interface VisitorMember {
  displayName: string;
  memberType: string;
  dutyGroup: string | null;
  positions: string[];
  squadronName: string | null;
  squadNames: string[];
}
interface VisitorTraining {
  id: string;
  name: string;
  sessionDate: string;
  scheduledTime: string | null;
  location: string | null;
  trainingPeriod: string;
  sessionType: string;
  status: string;
  targetSquadronName: string | null;
  targetGroupName?: string | null;
}
interface VisitorData {
  semester: { id: string; name: string; startsOn: string; endsOn: string; status: string } | null;
  members: VisitorMember[];
  trainings: VisitorTraining[];
  squadrons: { id: string; name: string; memberCount: number }[];
  squads: { id: string; name: string; memberCount: number }[];
  recordedAttendanceCount: number;
  volunteer: { kind: 'ESTIMATED' | 'FINAL'; totalHours: number; memberCount: number } | null;
  assets: { name: string; totalQuantity: number; availableQuantity: number; variantCount: number }[];
  history: { id: string; name: string; startsOn: string; endsOn: string; memberCount: number | null; trainingCount: number; taskCount: number; finalHours: number | null }[];
}

const route = useRoute();
const data = ref<VisitorData | null>(null);
const loading = ref(true);
const error = ref('');
const search = ref('');
const titles: Record<string, string> = {
  '/': '队伍建设总览', '/members': '队员名录', '/attendance': '训练与任务',
  '/organization': '架构设置', '/squads': '分队概况',
  '/visiting-assets': '物资概况', '/visiting-history': '学期回顾',
};
const title = computed(() => titles[route.path] || '队伍概况');
const memberTypes: Record<string, string> = { reserve: '预备役', formal: '正式役', retained: '留队', retired: '退役' };
const groups: Record<string, string> = { TRAINING: '训练组', LOGISTICS: '后勤组', PUBLICITY: '活动宣教组', PRESIDIUM: '主席团' };
const periods: Record<string, string> = { WEEKDAY: '小训练', WEEKEND: '大训练', SPECIAL: '特殊训练' };
const members = computed(() => (data.value?.members || []).filter((member) =>
  `${member.displayName} ${groups[member.dutyGroup || ''] || ''} ${member.positions.join(' ')} ${member.squadronName || ''} ${member.squadNames.join(' ')}`
    .toLowerCase().includes(search.value.trim().toLowerCase())));
const trainingCount = computed(() => data.value?.trainings.filter((item) => item.sessionType === 'TRAINING').length ?? 0);
const completedTrainingCount = computed(() => data.value?.trainings.filter((item) => item.sessionType === 'TRAINING' && item.status === 'CLOSED').length ?? 0);
const taskCount = computed(() => data.value?.trainings.filter((item) => item.sessionType === 'TASK').length ?? 0);
const displayedTrainings = computed(() => route.path === '/' ? data.value?.trainings.slice(0, 5) ?? [] : data.value?.trainings ?? []);
const memberComposition = computed(() => Object.entries(memberTypes).map(([code, label]) => ({
  code, label, count: data.value?.members.filter((member) => member.memberType === code).length ?? 0,
})).filter((item) => item.count));
const assetTotals = computed(() => (data.value?.assets ?? []).reduce((total, item) => ({
  quantity: total.quantity + item.totalQuantity,
  available: total.available + item.availableQuantity,
}), { quantity: 0, available: 0 }));

function trainingStatus(status: string) {
  return status === 'CLOSED' ? '已关闭' : status === 'OPEN' ? '登记中' : '已安排';
}
function formatHours(value: number) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
async function load() {
  loading.value = true; error.value = '';
  try { data.value = await api<VisitorData>('/visiting'); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '队伍概况加载失败'; }
  finally { loading.value = false; }
}
onMounted(load);
</script>

<template>
  <section class="page-heading-row" data-tutorial="dashboard-overview"><div><p class="eyebrow">参观者 · {{ data?.semester?.name || '国旗护卫队' }}</p><h2>{{ title }}</h2><p>回顾队伍建设、训练与任务、组织和物资保障情况。</p></div></section>
  <div v-if="loading" class="loading-panel">正在整理队伍近况…</div>
  <div v-else-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="load">重试</button></div>
  <template v-else-if="data">
    <template v-if="route.path === '/'">
      <section class="metric-grid visitor-metric-grid">
        <article class="metric-card"><span>在队成员</span><strong>{{ data.members.length }}<em>人</em></strong><RouterLink to="/members">浏览队员名录</RouterLink></article>
        <article class="metric-card"><span>本学期训练</span><strong>{{ completedTrainingCount }}<em> / {{ trainingCount }} 场已关闭</em></strong><RouterLink to="/attendance">查看训练与任务</RouterLink></article>
        <article class="metric-card"><span>中队 / 分队</span><strong>{{ data.squadrons.length }}<em> / {{ data.squads.length }} 个</em></strong><RouterLink to="/organization">查看组织架构</RouterLink></article>
        <article class="metric-card"><span>{{ data.volunteer?.kind === 'FINAL' ? '封账志愿时长' : '预计志愿时长' }}</span><strong>{{ data.volunteer ? formatHours(data.volunteer.totalHours) : '—' }}<em>小时合计</em></strong><p>仅展示全队汇总；人数少于 5 人时隐藏。未封账结果会随记录变化。</p></article>
        <article class="metric-card"><span>物资类别</span><strong>{{ data.assets.length }}<em>类</em></strong><RouterLink to="/visiting-assets">查看物资概况</RouterLink></article>
        <article class="metric-card"><span>已封账学期</span><strong>{{ data.history.length }}<em>个</em></strong><RouterLink to="/visiting-history">查看学期回顾</RouterLink></article>
      </section>
      <section class="panel visitor-section"><div class="panel-heading"><div><h3>本学期队伍构成</h3><p>{{ data.semester ? `${formatChineseDate(data.semester.startsOn)} 至 ${formatChineseDate(data.semester.endsOn)}` : '当前没有启用的学期' }}</p></div></div><div class="visitor-grid"><article v-for="item in memberComposition" :key="item.code"><h4>{{ item.label }}</h4><strong>{{ item.count }} 人</strong></article><p v-if="!memberComposition.length" class="muted">暂无在队成员记录。</p></div></section>
    </template>

    <section v-if="route.path === '/attendance'" class="metric-grid visitor-metric-grid">
      <article class="metric-card"><span>训练场次</span><strong>{{ trainingCount }}<em>场</em></strong><p>其中 {{ completedTrainingCount }} 场已关闭</p></article>
      <article class="metric-card"><span>任务场次</span><strong>{{ taskCount }}<em>场</em></strong></article>
      <article class="metric-card"><span>已登记考勤</span><strong>{{ data.recordedAttendanceCount }}<em>人次</em></strong><p>包括出勤、请假和异常，仅显示全队总数。</p></article>
    </section>
    <section v-if="['/', '/attendance'].includes(route.path)" class="panel visitor-section">
      <div class="panel-heading"><div><h3>{{ route.path === '/' ? '近期训练与任务' : '本学期训练与任务' }}</h3><p>训练安排与场次状态，不展示个人考勤。</p></div><RouterLink v-if="route.path === '/'" class="text-button" to="/attendance">查看全部</RouterLink></div>
      <EmptyState v-if="!displayedTrainings.length" title="暂无训练安排" description="发布新场次后会显示在这里。" />
      <div v-else class="data-table-wrap"><table class="data-table"><thead><tr><th>日期与时间</th><th>场次</th><th>范围</th><th>地点</th><th>状态</th></tr></thead><tbody><tr v-for="training in displayedTrainings" :key="training.id"><td>{{ formatChineseDate(training.sessionDate) }}<small>{{ training.scheduledTime || '时间待定' }}</small></td><td>{{ training.name }}<small>{{ training.sessionType === 'TASK' ? '任务' : periods[training.trainingPeriod] || '训练' }}</small></td><td>{{ training.targetGroupName || training.targetSquadronName || '全队' }}</td><td>{{ training.location || '待安排' }}</td><td>{{ trainingStatus(training.status) }}</td></tr></tbody></table></div>
    </section>

    <section v-if="route.path === '/members'" class="panel visitor-section">
      <div class="panel-heading"><h3>本学期在队成员</h3><label class="field-label"><span>查找成员</span><input v-model="search" type="search" placeholder="姓名、组别、职务或中队" /></label></div>
      <EmptyState v-if="!members.length" title="暂无匹配成员" description="可尝试其他姓名、组别、职务或中队。" />
      <div v-else class="data-table-wrap"><table class="data-table"><thead><tr><th>姓名</th><th>在队身份</th><th>所属组别</th><th>职务</th><th>中队</th><th>分队</th></tr></thead><tbody><tr v-for="(member, index) in members" :key="index"><td>{{ member.displayName }}</td><td>{{ memberTypes[member.memberType] || '队员' }}</td><td>{{ groups[member.dutyGroup || ''] || '未分组' }}</td><td>{{ member.positions.join('、') || '队员' }}</td><td>{{ member.squadronName || '—' }}</td><td>{{ member.squadNames.join('、') || '—' }}</td></tr></tbody></table></div>
    </section>

    <template v-if="route.path === '/organization'">
      <section class="panel visitor-section"><div class="panel-heading"><h3>组别与职务</h3></div><div class="visitor-grid"><article v-for="(group, code) in groups" :key="code"><h4>{{ group }}</h4><p v-for="(member, index) in data.members.filter((item) => item.dutyGroup === code && item.positions.length)" :key="index">{{ member.displayName }} · {{ member.positions.join('、') }}</p><span class="muted">{{ data.members.filter((item) => item.dutyGroup === code).length }} 名成员</span></article></div></section>
      <section class="panel visitor-section"><div class="panel-heading"><h3>中队概况</h3></div><div class="visitor-grid"><article v-for="squadron in data.squadrons" :key="squadron.id"><h4>{{ squadron.name }}</h4><strong>{{ squadron.memberCount }} 名成员</strong><p class="visitor-member-list">{{ data.members.filter((member) => member.squadronName === squadron.name).map((member) => member.displayName).join('、') || '暂无成员' }}</p></article></div></section>
    </template>

    <section v-if="route.path === '/squads'" class="panel visitor-section"><div class="panel-heading"><h3>本学期分队</h3></div><EmptyState v-if="!data.squads.length" title="暂无分队" description="建立分队后会显示在这里。" /><div v-else class="visitor-grid"><article v-for="squad in data.squads" :key="squad.id"><h4>{{ squad.name }}</h4><strong>{{ squad.memberCount }} 名成员</strong><p class="visitor-member-list">{{ data.members.filter((member) => member.squadNames.includes(squad.name)).map((member) => member.displayName).join('、') || '暂无成员' }}</p></article></div></section>

    <template v-if="route.path === '/visiting-assets'">
      <section class="metric-grid visitor-metric-grid"><article class="metric-card"><span>物资类别</span><strong>{{ data.assets.length }}<em>类</em></strong></article><article class="metric-card"><span>账面总量</span><strong>{{ assetTotals.quantity }}<em>件</em></strong></article><article class="metric-card"><span>当前可用</span><strong>{{ assetTotals.available }}<em>件</em></strong></article></section>
      <section class="panel visitor-section"><div class="panel-heading"><div><h3>分类保障概况</h3><p>仅显示类别汇总，不含逐件编号、借用人和处理记录。</p></div></div><EmptyState v-if="!data.assets.length" title="暂无物资类别" description="建立类别后会在此显示汇总。" /><div v-else class="data-table-wrap"><table class="data-table"><thead><tr><th>物资类别</th><th>规格数</th><th>账面总量</th><th>当前可用</th></tr></thead><tbody><tr v-for="item in data.assets" :key="item.name"><td>{{ item.name }}</td><td>{{ item.variantCount }}</td><td>{{ item.totalQuantity }}</td><td>{{ item.availableQuantity }}</td></tr></tbody></table></div></section>
    </template>

    <section v-if="route.path === '/visiting-history'" class="panel visitor-section"><div class="panel-heading"><div><h3>已封账学期</h3><p>仅展示学期层面的留档汇总；未留存或少于 5 人的志愿时长不展示。</p></div></div><EmptyState v-if="!data.history.length" title="暂无已封账学期" description="学期封账后会显示回顾数据。" /><div v-else class="visitor-grid"><article v-for="semester in data.history" :key="semester.id"><h4>{{ semester.name }}</h4><small>{{ formatChineseDate(semester.startsOn) }} 至 {{ formatChineseDate(semester.endsOn) }}</small><dl><div><dt>留档队员</dt><dd>{{ semester.memberCount ?? '未留存' }}</dd></div><div><dt>训练 / 任务</dt><dd>{{ semester.trainingCount }} / {{ semester.taskCount }} 场</dd></div><div><dt>封账志愿时长</dt><dd>{{ semester.finalHours === null ? '—' : `${formatHours(semester.finalHours)} 小时` }}</dd></div></dl></article></div></section>
  </template>
</template>

<style scoped>
.visitor-metric-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 175px), 1fr)); }
.visitor-section { margin-top: 20px; }
.visitor-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 16px; }
.visitor-grid article { min-width: 0; padding: 18px; border: 1px solid var(--line); border-radius: 10px; }
.visitor-grid h4 { margin: 0 0 12px; }
.visitor-grid article > strong { display: block; margin-bottom: 8px; color: var(--navy-900); }
.visitor-grid article > small { display: block; margin-bottom: 14px; color: var(--muted); }
.visitor-grid article > p { line-height: 1.6; }
.visitor-member-list { overflow-wrap: anywhere; color: var(--muted); }
.visitor-grid dl { display: grid; gap: 10px; margin: 0; }
.visitor-grid dl > div { display: flex; justify-content: space-between; gap: 12px; }
.visitor-grid dt { color: var(--muted); }
.visitor-grid dd { margin: 0; font-weight: 700; text-align: right; }
</style>
