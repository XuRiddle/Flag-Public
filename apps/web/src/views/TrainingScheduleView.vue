<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate } from '../date-display';
import { sessionTimeLabel } from '../training-schedule';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { IconCalendarCheck, IconCalendarX, IconClock, IconMapPin, IconUsers } from '@tabler/icons-vue';
import { api } from '../api';
import EmptyState from '../components/EmptyState.vue';
import ModuleSnowman from '../components/ModuleSnowman.vue';
import ScheduleLeaveDialog from '../components/ScheduleLeaveDialog.vue';
import { filterSchedule, scheduleType, type ScheduleDetail, type ScheduledSession } from '../training-schedule';
import { selectSnowmanSlots } from '../winter-snowmen';
const route = useRoute();
const snowmen = selectSnowmanSlots(['filters', 'list']);
const sessions = ref<ScheduledSession[]>([]), semesterName = ref(''), detail = ref<ScheduleDetail | null>(null);
const selectedId = ref(''), loading = ref(true), detailLoading = ref(false), error = ref(''), detailError = ref(''), notice = ref('');
const leaveTarget = ref<ScheduledSession | null>(null), memberSearch = ref('');
const filters = reactive({ from: '', to: '', type: '', mine: false, search: '' });
const filtered = computed(() => filterSchedule(sessions.value, filters));
const mineCount = computed(() => sessions.value.filter((item) => item.isParticipant).length);
const participants = computed(() => detail.value?.participants.filter((member) => member.displayName.includes(memberSearch.value.trim())) ?? []);
const invalidRange = computed(() => Boolean(filters.from && filters.to && filters.to < filters.from));
const memberTypes: Record<string, string> = { reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役' };
const leaveStatuses: Record<string, string> = { PENDING: '请假待审批', APPROVED: '本场请假已批准', REJECTED: '本场请假已驳回' };
let disposed = false, listRevision = 0, detailRevision = 0;
async function select(id: string) {
  const revision = ++detailRevision;
  selectedId.value = id; detail.value = null; detailError.value = ''; memberSearch.value = '';
  detailLoading.value = Boolean(id);
  if (!id) return;
  try {
    const result = await api<ScheduleDetail>(`/training-schedule/${encodeURIComponent(id)}`);
    if (!disposed && revision === detailRevision) detail.value = result;
  } catch (failure) { if (!disposed && revision === detailRevision) detailError.value = failure instanceof Error ? failure.message : '场次详情读取失败'; }
  finally { if (!disposed && revision === detailRevision) detailLoading.value = false; }
}
async function load() {
  const revision = ++listRevision; loading.value = true; error.value = '';
  try {
    const result = await api<{ semester: { name: string } | null; sessions: ScheduledSession[] }>('/training-schedule');
    if (disposed || revision !== listRevision) return;
    sessions.value = result.sessions; semesterName.value = result.semester?.name ?? '';
    const preferred = selectedId.value || (typeof route.query.sessionId === 'string' ? route.query.sessionId : '');
    await select(filtered.value.find((item) => item.id === preferred)?.id ?? filtered.value[0]?.id ?? '');
  } catch (failure) { if (!disposed && revision === listRevision) error.value = failure instanceof Error ? failure.message : '排期读取失败'; }
  finally { if (!disposed && revision === listRevision) loading.value = false; }
}
function resetFilters() { Object.assign(filters, { from: '', to: '', type: '', mine: false, search: '' }); }
async function submitted(message: string) { leaveTarget.value = null; notice.value = message; await load(); }
watch([() => filters.from, () => filters.to, () => filters.type, () => filters.mine, () => filters.search], () => {
  if (!filtered.value.some((item) => item.id === selectedId.value)) void select(filtered.value[0]?.id ?? '');
});
onMounted(load);
onBeforeUnmount(() => { disposed = true; listRevision++; detailRevision++; });
</script>
<template>
  <section class="page-heading-row"><div><p class="eyebrow">{{ semesterName || '全队排期' }}</p><h2>训练与任务排期</h2><p>纵览未来已发布的训练与任务，查看参训名单，并直接申请本人场次的训练请假。</p></div><div class="page-heading-actions"><RouterLink class="secondary-button" to="/leaves">我的请假与进度</RouterLink><button class="secondary-button" :disabled="loading" @click="load">{{ loading ? '正在刷新…' : '刷新排期' }}</button></div></section>
  <p v-if="notice" class="alert success" role="status">{{ notice }}<button aria-label="关闭提示" @click="notice = ''">×</button></p>
  <p v-if="error" class="alert error" role="alert">{{ error }}</p>
  <section class="panel schedule-filters snowman-perch" aria-label="排期筛选">
    <ModuleSnowman :variant="snowmen.filters" />
    <div class="schedule-scope" role="group" aria-label="排期范围"><button type="button" :aria-pressed="!filters.mine" @click="filters.mine = false">全队排期 {{ sessions.length }}</button><button type="button" :aria-pressed="filters.mine" @click="filters.mine = true">我需参加 {{ mineCount }}</button></div>
    <div class="schedule-filter-grid"><label class="field-label"><span>起始日期</span><ChineseDateInput v-model="filters.from" type="date" :aria-invalid="invalidRange || undefined" /></label><label class="field-label"><span>截止日期</span><ChineseDateInput v-model="filters.to" type="date" :aria-invalid="invalidRange || undefined" /></label><label class="field-label"><span>场次类型</span><select v-model="filters.type"><option value="">全部类型</option><option value="TRAINING">训练</option><option value="TASK">任务</option></select></label><label class="field-label"><span>搜索排期</span><input v-model="filters.search" type="search" placeholder="训练、任务、地点或组织名称" /></label><button class="secondary-button" @click="resetFilters">清除筛选</button></div>
    <p v-if="invalidRange" class="schedule-range-error" role="alert">截止日期不能早于起始日期。</p>
  </section>
  <div v-if="loading && !sessions.length" class="loading-panel" role="status">正在读取未来排期…</div>
  <section v-else-if="!filtered.length && !error" class="panel schedule-empty snowman-perch">
    <ModuleSnowman :variant="snowmen.list" />
    <EmptyState :title="sessions.length ? '当前筛选下没有场次' : '暂无未来训练或任务'" :description="sessions.length ? '可调整日期、类型或查看全队排期。' : '训练和任务发布后会显示在这里，已取消、已结束和已封账场次不列入排期。'" />
  </section>
  <section v-else-if="filtered.length" class="schedule-layout snowman-row" aria-label="训练与任务场次">
    <aside class="panel schedule-list-panel snowman-perch"><ModuleSnowman :variant="snowmen.list" /><div class="panel-heading"><h3>未来场次</h3><span class="muted">{{ filtered.length }} 场</span></div><div class="schedule-list" aria-label="场次列表"><button v-for="item in filtered" :key="item.id" type="button" class="schedule-item" :class="{ selected: item.id === selectedId }" :aria-pressed="item.id === selectedId" @click="select(item.id)"><span class="schedule-item-date"><strong>{{ item.sessionDate.slice(8) }}</strong><small>{{ item.sessionDate.slice(5,7) }}月</small></span><span class="schedule-item-copy"><strong>{{ item.name }}</strong><small>{{ formatChineseDate(item.sessionDate) }} · {{ sessionTimeLabel(item) }}</small><small>{{ scheduleType(item) }} · {{ item.location || '地点待定' }}</small><span v-if="item.isParticipant" class="schedule-mine-label">我需参加</span></span></button></div></aside>
    <article class="panel schedule-detail" aria-label="所选场次详情" :aria-busy="detailLoading">
      <p v-if="detailLoading" class="muted" role="status">正在读取场次和参训名单…</p>
      <div v-else-if="detailError"><p class="alert error" role="alert">{{ detailError }}</p><button class="secondary-button" @click="select(selectedId)">重试读取</button></div>
      <template v-else-if="detail">
        <div class="schedule-detail-heading"><div><p class="eyebrow">{{ detail.sessionType === 'TASK' ? '任务安排' : '训练安排' }}</p><h3>{{ detail.name }}</h3></div><span class="status-pill">{{ detail.isParticipant ? '我需参加' : '全队公开排期' }}</span></div>
        <dl class="schedule-meta"><div><dt><IconClock aria-hidden="true" />日期与时间</dt><dd>{{ formatChineseDate(detail.sessionDate) }} · {{ sessionTimeLabel(detail) }}</dd></div><div><dt><IconCalendarCheck aria-hidden="true" />类型与范围</dt><dd>{{ scheduleType(detail) }} · {{ detail.targetGroupName || detail.targetSquadronName || '全队' }}</dd></div><div><dt><IconMapPin aria-hidden="true" />集合地点</dt><dd>{{ detail.location || '集合地点待定' }}</dd></div><div><dt><IconUsers aria-hidden="true" />名单人数</dt><dd>{{ detail.participantCount }} 人</dd></div></dl>
        <div class="schedule-leave-entry"><div><strong>{{ detail.myLeaveStatus ? leaveStatuses[detail.myLeaveStatus] || '已有请假记录' : detail.canApplyForLeave ? '本场无法参训？' : '场次请假' }}</strong><p>{{ detail.canApplyForLeave ? '直接申请本场请假，审批关系和处理进度与训练请假页同步。' : detail.leaveUnavailableReason }}</p></div><button v-if="detail.canApplyForLeave" class="primary-button" @click="leaveTarget = detail"><IconCalendarX aria-hidden="true" />申请本场请假</button><RouterLink v-else-if="detail.myLeaveId" class="secondary-button" to="/leaves">查看请假进度</RouterLink></div>
        <section class="schedule-roster" aria-labelledby="schedule-roster-title"><div class="schedule-roster-heading"><h4 id="schedule-roster-title">{{ detail.sessionType === 'TASK' ? '共同执行任务的成员' : '共同参训的成员' }}</h4><span class="muted">{{ participants.length }} / {{ detail.participants.length }} 人</span></div><label class="field-label"><span>查找名单成员</span><input v-model="memberSearch" type="search" placeholder="按队员姓名查找" /></label><ul v-if="participants.length" class="schedule-members"><li v-for="member in participants" :key="member.id"><span class="schedule-avatar" aria-hidden="true">{{ member.displayName.slice(-2) }}</span><div><strong>{{ member.displayName }}<span v-if="member.isMe" class="schedule-me">我</span></strong><small>{{ memberTypes[member.memberType] || '队员' }}</small></div></li></ul><p v-else class="muted">{{ detail.participants.length ? '没有找到匹配的队员。' : '本场暂无参训成员，请等待负责人核对名单。' }}</p></section>
      </template>
    </article>
  </section>
  <ScheduleLeaveDialog v-if="leaveTarget" :training="leaveTarget" @close="leaveTarget = null" @submitted="submitted" />
</template>
<style scoped>
.schedule-filters.snowman-perch, .schedule-empty.snowman-perch { --snowman-extra-margin: var(--snowman-height); }
.schedule-filters { margin-bottom: 20px; }.schedule-scope { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }.schedule-scope button { min-height: 42px; padding: 9px 16px; color: var(--ink); background: var(--surface); border: 1px solid var(--control-border); border-radius: 8px; font-size: 14px; }.schedule-scope button[aria-pressed='true'] { color: #fff; background: var(--action-accent); border-color: var(--action-accent); }
:global(html[data-color-mode='dark']) .schedule-filter-grid :deep(input[type='date']) { color-scheme: dark; }
.schedule-filter-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1.4fr auto; align-items: end; gap: 14px; }.schedule-filter-grid .field-label { min-width: 0; margin: 0; }.schedule-filter-grid input,.schedule-filter-grid select { min-width: 0; }.schedule-range-error { color: var(--danger-copy, var(--red-700)); font-size: 13px; margin-bottom: 0; }
.schedule-layout { display: grid; grid-template-columns: minmax(260px,330px) minmax(0,1fr); gap: 20px; align-items: start; }.schedule-list-panel { padding: 20px 14px; min-width: 0; }.schedule-list-panel .panel-heading { padding: 0 6px; }.schedule-list { display: grid; gap: 10px; max-height: 700px; overflow-y: auto; padding: 2px; }.schedule-item { display: flex; align-items: flex-start; gap: 12px; width: 100%; min-width: 0; padding: 16px 12px; border: 1px solid var(--line); border-radius: 9px; color: var(--ink); background: var(--surface-raised, #f8fafb); text-align: left; }.schedule-item:hover { border-color: var(--control-border); }.schedule-item.selected { color: var(--ink); background: var(--action-tint); border-color: var(--navy-900); }
.schedule-item-date { flex: 0 0 38px; display: grid; gap: 6px; text-align: center; }.schedule-item-date strong { font-size: 22px; font-weight: 500; }.schedule-item-date small { color: var(--muted); font-size: 12px; }.schedule-item-copy { display: grid; min-width: 0; gap: 7px; overflow-wrap: anywhere; }.schedule-item-copy > strong { font-size: 14px; line-height: 1.5; }.schedule-item-copy small { font-size: 12px; color: var(--muted); line-height: 1.6; }.schedule-mine-label { justify-self: start; font-size: 12px; color: var(--ink); }
.schedule-detail { min-width: 0; }.schedule-detail-heading { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; }.schedule-detail-heading > div { min-width: 0; }.schedule-detail-heading h3 { font-size: 23px; overflow-wrap: anywhere; margin: 8px 0 0; color: var(--ink); }.schedule-meta { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 20px; margin: 26px 0; }.schedule-meta > div { min-width: 0; }.schedule-meta dt { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px; }.schedule-meta svg { width: 17px; height: 17px; }.schedule-meta dd { margin: 8px 0 0; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; color: var(--ink); }
.schedule-leave-entry { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; padding: 18px; margin-bottom: 26px; border: 1px solid var(--line); border-radius: 10px; color: var(--ink); background: var(--surface-raised, #f8fafb); }.schedule-leave-entry > div { flex: 1 1 200px; min-width: 0; }.schedule-leave-entry strong { font-size: 14px; }.schedule-leave-entry p { color: var(--muted); line-height: 1.7; font-size: 13px; margin: 7px 0 0; }
.schedule-roster-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; }.schedule-roster h4 { font-size: 16px; margin: 0; color: var(--ink); }.schedule-roster-heading > span { font-size: 12px; }.schedule-roster > .field-label { max-width: 360px; }.schedule-members { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 10px; list-style: none; margin: 20px 0 0; padding: 0; }.schedule-members li { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: 8px; color: var(--ink); }.schedule-avatar { display: grid; place-items: center; flex: 0 0 34px; width: 34px; height: 34px; border-radius: 50%; background: var(--action-tint); color: var(--ink); font-size: 12px; }.schedule-members li > div { min-width: 0; }.schedule-members strong { font-size: 13px; overflow-wrap: anywhere; }.schedule-members small { display: block; font-size: 12px; color: var(--muted); margin-top: 6px; }.schedule-me { margin-left: 7px; font-size: 11px; color: var(--muted); }
@media(max-width:1100px) { .schedule-filter-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }.schedule-members { grid-template-columns: repeat(2,minmax(0,1fr)); } }
@media(max-width:800px) { .schedule-layout { grid-template-columns: minmax(0,1fr); }.schedule-list { max-height: 330px; }.schedule-meta { gap: 18px 12px; } }
@media(max-width:450px) { .schedule-members { grid-template-columns: minmax(0,1fr); }.schedule-meta { grid-template-columns: minmax(0,1fr); }.schedule-leave-entry :is(button,a) { width: 100%; }.schedule-filter-grid input,.schedule-filter-grid select { font-size: 16px; } }
</style>
