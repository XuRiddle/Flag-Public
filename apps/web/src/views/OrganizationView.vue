<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '../api';
import EmptyState from '../components/EmptyState.vue';
import { memberLabels } from '../member-profile';
import { presidiumPositions, registrationPositionLabels, type RegistrationPosition, type RegistrationDutyGroup } from '../registration';
import { organizationSummary, membersForSquadron, type OrganizationData, type OrganizationSquad } from '../organization-types';

const data = ref<OrganizationData | null>(null);
const squads = ref<OrganizationSquad[]>([]);
const loading = ref(true);
const error = ref('');
let requestVersion = 0;
const summary = computed(() => organizationSummary(data.value));
const activeSquads = computed(() => squads.value.filter((item) => item.status === 'ACTIVE'));
const roster = (id: string) => membersForSquadron(data.value, id);
const holders = (code: RegistrationPosition) => data.value?.members.filter((member) => member.positionCodes.includes(code)) ?? [];
const groupLeaderPositions: Partial<Record<RegistrationDutyGroup, RegistrationPosition[]>> = {
  TRAINING: ['SABER_BEARER'], LOGISTICS: ['LOGISTICS_LEAD'], PUBLICITY: ['PUBLICITY_LEAD'],
};
const visibleSquadrons = computed(() => data.value?.squadrons.filter((item) => item.status === 'ACTIVE'
  || roster(item.id).length || activeSquads.value.some((squad) => squad.traineeSquadronId === item.id)) ?? []);
const dutyGroups = computed(() => (data.value?.dutyGroups ?? []).filter((group) => group.code !== 'PRESIDIUM').map((group) => ({
  ...group, members: data.value?.members.filter((member) => member.dutyGroup === group.code) ?? [],
})));
const identities = computed(() => {
  const members = data.value?.members ?? [];
  const rows = [
    { name: '预备役', count: members.filter((member) => member.memberType.startsWith('reserve')).length, color: '#183f57' },
    { name: '正式役', count: members.filter((member) => member.memberType === 'formal').length, color: '#a53040' },
    { name: '留队', count: members.filter((member) => member.memberType === 'retained').length, color: '#ad8543' },
  ];
  const retired = members.filter((member) => member.memberType === 'retired').length;
  if (retired) rows.push({ name: '已退队', count: retired, color: '#75818c' });
  return rows;
});
const extraPresidium = computed(() => data.value?.members.filter((member) => member.dutyGroup === 'PRESIDIUM'
  && !member.positionCodes.some((code) => presidiumPositions.includes(code))) ?? []);
const positionName = (code: RegistrationPosition) => data.value?.positionOptions.find((item) => item.code === code)?.name ?? registrationPositionLabels[code];

async function load() {
  const request = ++requestVersion;
  loading.value = true; error.value = '';
  try {
    const [organization, squadData] = await Promise.all([
      api<OrganizationData>('/organization'),
      api<{ semester: OrganizationData['semester']; squads: OrganizationSquad[] }>('/squads'),
    ]);
    if (request !== requestVersion) return;
    if (organization.semester?.id !== squadData.semester?.id) throw new Error('当前学期已变化，请重新加载队伍架构');
    data.value = organization; squads.value = squadData.squads;
  } catch (reason) {
    if (request === requestVersion) error.value = reason instanceof Error ? reason.message : '队伍架构加载失败，请重试';
  } finally { if (request === requestVersion) loading.value = false; }
}
onMounted(load);
onBeforeUnmount(() => { requestVersion++; });
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">全队概览</p><h2>队伍架构</h2><p>纵览当前学期的人员组成、主席团职务、职能组与中队分队结构。</p></div>
    <div class="heading-actions"><button class="secondary-button" type="button" :disabled="loading" @click="load">{{ loading ? '加载中…' : '刷新看板' }}</button><RouterLink class="secondary-button" to="/squadrons">中队管理</RouterLink><RouterLink class="primary-button" to="/members">队员管理</RouterLink></div>
  </section>
  <p v-if="error" class="alert error" role="alert">{{ error }}<button type="button" :disabled="loading" @click="load">重新加载</button></p>
  <div v-if="loading && !data" class="loading-panel">正在整理全队组成与管理结构…</div>
  <template v-if="data">
    <section class="directory-stats organization-stats" data-tutorial="organization-overview">
      <article><span>当前学期</span><strong class="organization-semester-name">{{ data.semester?.name || '未启用' }}</strong><small>以当前学期有效组织关系为准</small></article>
      <article><span>当前架构人数</span><strong>{{ summary.memberCount }}</strong><small>兼任多个职务只计一人</small></article>
      <article><span>现役中队</span><strong>{{ summary.activeSquadronCount }}</strong><small>按届别建立的中队档案</small></article>
      <article><span>现役分队</span><strong>{{ activeSquads.length }}</strong><small>当前学期使用中的训练分队</small></article>
    </section>
    <div v-if="!data.semester" class="form-note">当前没有启用的学期。中队档案仍保留；启用学期后显示本学期的队员、职务与分队。</div>
    <section class="panel composition-panel">
      <div class="panel-heading"><div><p class="eyebrow">人员组成</p><h3>全队 {{ summary.memberCount }} 人</h3></div><span class="muted">已有兼任职务 {{ summary.appointedCount }} 人</span></div>
      <div class="composition-bar" role="img" :aria-label="identities.map((item) => item.name + ' ' + item.count + ' 人').join('，')"><span v-for="item in identities" :key="item.name" :style="{ width: summary.memberCount ? item.count / summary.memberCount * 100 + '%' : '0%', background: item.color }"></span></div>
      <div class="composition-legend"><span v-for="item in identities" :key="item.name"><i :style="{ background: item.color }"></i>{{ item.name }} <strong>{{ item.count }}</strong> 人</span></div>
      <p v-if="summary.unassignedSquadronCount || summary.unassignedGroupCount" class="composition-unassigned">未分配中队 {{ summary.unassignedSquadronCount }} 人 · 未分组 {{ summary.unassignedGroupCount }} 人，可在队员管理中核对归属。</p>
    </section>
    <section class="panel command-panel" data-tutorial="organization-command">
      <div class="panel-heading"><div><p class="eyebrow">管理结构</p><h3>主席团</h3><p>显示当前学期已任命人员及兼任职务。</p></div></div>
      <div class="presidium-grid"><article v-for="code in presidiumPositions" :key="code" class="command-card"><span>{{ positionName(code) }}</span><strong v-if="!holders(code).length" class="unfilled-position">暂未任命</strong><div v-else class="command-holders"><strong v-for="member in holders(code)" :key="member.id">{{ member.displayName }}</strong></div></article></div>
      <p v-if="extraPresidium.length" class="composition-unassigned">其他主席团成员：{{ extraPresidium.map((member) => member.displayName).join('、') }}（尚未设置主席团职务）</p>
      <div class="group-branches"><article v-for="group in dutyGroups" :key="group.code" class="duty-group-card">
        <div class="group-title"><h4>{{ group.name }}</h4><span>{{ group.members.length }} 人</span></div>
        <p class="group-position-holders">负责人：{{ group.members.filter((member) => member.positionCodes.some((code) => groupLeaderPositions[group.code]?.includes(code))).map((member) => member.displayName).join('、') || '暂未任命' }}</p>
        <details v-if="group.members.length"><summary>查看组内成员</summary><ul class="board-member-list"><li v-for="member in group.members" :key="member.id"><strong>{{ member.displayName }}</strong><span>{{ member.squadronName || '未分配中队' }} · {{ memberLabels[member.memberType] }}</span></li></ul></details>
      </article></div>
    </section>
    <section class="panel organization-cohorts" data-tutorial="organization-cohorts">
      <div class="panel-heading"><div><p class="eyebrow">中队与分队</p><h3>届别编制与训练分队</h3><p>中队按届别组织，职能组按职责划分；队员可同时属于中队与职能组。</p></div><RouterLink class="text-button" to="/squadrons">查看中队档案 →</RouterLink></div>
      <EmptyState v-if="!visibleSquadrons.length" title="暂无当前中队编制" description="可在中队管理中创建中队，并在队员管理中配置人员归属。" />
      <div v-else class="cohort-grid"><article v-for="squadron in visibleSquadrons" :key="squadron.id" class="cohort-card">
        <div class="cohort-heading"><span class="cohort-code">{{ squadron.code }}</span><div><h4>{{ squadron.name }}</h4><small>{{ squadron.entryYear }} 年入学届别<template v-if="squadron.status === 'ARCHIVED'"> · 已归档</template></small></div><strong>{{ roster(squadron.id).length }} 人</strong></div>
        <div class="cohort-composition"><span>预备役 {{ roster(squadron.id).filter((member) => member.memberType.startsWith('reserve')).length }}</span><span>正式役 {{ roster(squadron.id).filter((member) => member.memberType === 'formal').length }}</span><span>留队 {{ roster(squadron.id).filter((member) => member.memberType === 'retained').length }}</span></div>
        <div v-if="activeSquads.some((squad) => squad.traineeSquadronId === squadron.id)" class="cohort-squads"><div v-for="squad in activeSquads.filter((item) => item.traineeSquadronId === squadron.id)" :key="squad.id" class="cohort-squad"><div><strong>{{ squad.name }}</strong><span>{{ squad.memberCount }} 名队员</span></div><p>分队长：{{ squad.captains.map((captain) => captain.displayName).join('、') || '暂未任命' }}</p></div></div>
        <p v-else class="muted cohort-no-squads">本学期未设置使用中的训练分队</p>
        <details v-if="roster(squadron.id).length"><summary>查看中队成员</summary><ul class="board-member-list"><li v-for="member in roster(squadron.id)" :key="member.id"><strong>{{ member.displayName }}</strong><span>{{ member.orgUnit || '未分组' }}</span></li></ul></details>
      </article></div>
      <div class="board-footnote"><span>训练分队按学期归属于目标中队，由已任命分队长带领。</span><RouterLink to="/squads">前往分队管理 →</RouterLink></div>
    </section>
  </template>
</template>

<style scoped>
.composition-panel, .command-panel, .organization-cohorts { margin-bottom: 18px; }
.composition-bar { display: flex; overflow: hidden; height: 12px; border-radius: 6px; background: var(--line); }
.composition-legend { display: flex; align-items: center; gap: 24px; flex-wrap: wrap; margin-top: 18px; color: var(--muted); font-size: 13px; }
.composition-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.composition-legend i { width: 8px; height: 8px; border-radius: 50%; }
.composition-legend strong { color: var(--ink); }
.composition-unassigned { color: var(--muted); font-size: 12px; margin: 14px 0 0; line-height: 1.7; }
.presidium-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.command-card { padding: 18px; border: 1px solid var(--line); border-top: 3px solid var(--red-700); border-radius: 7px; background: var(--surface); }
.command-card > span { display: block; color: var(--muted); margin-bottom: 12px; font-size: 12px; }
.command-holders { display: flex; flex-wrap: wrap; gap: 8px 16px; font-size: 18px; }
.unfilled-position { color: var(--muted); font-size: 14px; font-weight: 400; }
.group-branches { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--line); position: relative; }
.duty-group-card { padding: 18px; border: 1px solid var(--line); border-radius: 7px; min-width: 0; }
.group-title { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.group-title h4 { margin: 0; font-size: 16px; }
.group-title > span { color: var(--muted); font-size: 13px; white-space: nowrap; }
.group-position-holders { color: var(--muted); margin: 14px 0; font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }
details { border-top: 1px solid var(--line); padding-top: 12px; margin-top: 14px; }
summary { cursor: pointer; color: var(--navy-900); font-size: 12px; }
.board-member-list { list-style: none; padding: 0; margin: 10px 0 0; display: grid; gap: 9px; }
.board-member-list li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; }
.board-member-list span { color: var(--muted); }
.cohort-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.cohort-card { min-width: 0; padding: 18px; border: 1px solid var(--line); border-radius: 7px; }
.cohort-heading { display: flex; align-items: center; gap: 12px; }
.cohort-code { width: 40px; height: 40px; flex: 0 0 auto; display: grid; place-items: center; background: var(--navy-900); color: white; border-radius: 6px; font-size: 19px; }
.cohort-heading h4 { margin: 0 0 4px; font-size: 15px; }
.cohort-heading small { color: var(--muted); font-size: 11px; }
.cohort-heading > strong { margin-left: auto; white-space: nowrap; font-size: 14px; }
.cohort-composition { display: flex; flex-wrap: wrap; gap: 9px; margin: 16px 0; color: var(--muted); font-size: 12px; }
.cohort-squads { display: grid; gap: 10px; }
.cohort-squad { padding: 12px; border-left: 3px solid var(--navy-900); border-radius: 4px; background: var(--page-background, #f5f6f6); }
.cohort-squad > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 13px; }
.cohort-squad span, .cohort-squad p { color: var(--muted); font-size: 11px; }
.cohort-squad p { margin: 8px 0 0; line-height: 1.7; }
.cohort-no-squads { font-size: 12px; }
.board-footnote { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; margin-top: 18px; padding-top: 15px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; line-height: 1.7; }
.board-footnote a { color: var(--navy-900); }
@media (max-width: 1100px) { .cohort-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 700px) { .presidium-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .group-branches, .cohort-grid { grid-template-columns: minmax(0, 1fr); } .composition-legend { gap: 12px; } }
</style>
