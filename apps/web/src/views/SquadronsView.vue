<script setup lang="ts">
import { loadOrganizationDirectory } from '../organization-directory';
import { registrationDepartmentName } from '../registration';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { IconSearch } from '@tabler/icons-vue';
import { api, hasCapability, isObserver } from '../api';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import { memberLabels as memberTypeLabels } from '../member-profile';
import { registrationPositionLabels } from '../registration';
import { organizationSummary, organizationSemesterMutable, membersForSquadron, type OrganizationData, type Squadron } from '../organization-types';
const data = ref<OrganizationData | null>(null);
const loading = ref(true), saving = ref(false), error = ref(''), notice = ref('');
const search = ref(''), statusFilter = ref('ALL');
const showSquadronForm = ref(false), editingSquadron = ref<Squadron | null>(null);
const viewingSquadronId = ref<string | null>(null);
const squadronMemberSearch = ref('');
const selectedSquadronMemberIds = ref<string[]>([]);
const entryYear = new Date().getFullYear();
const squadronForm = reactive({ code: String(entryYear).slice(-2), name: '', notes: '', entryYear });
const canManage = computed(() => !isObserver.value && hasCapability('organization.squadron.manage'));
const canConfigureRoster = computed(() => canManage.value && organizationSemesterMutable(data.value) && editingSquadron.value?.status === 'ACTIVE');
const summary = computed(() => organizationSummary(data.value));
const roster = (id: string) => membersForSquadron(data.value, id);
const viewingSquadron = computed(() => data.value?.squadrons.find((item) => item.id === viewingSquadronId.value));
const filteredSquadrons = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return (data.value?.squadrons ?? []).filter((item) => (statusFilter.value === 'ALL' || item.status === statusFilter.value)
    && (!keyword || [item.code, item.name, item.notes, String(item.entryYear)].some((value) => value?.toLowerCase().includes(keyword))));
});
const configurationMembers = computed(() => {
  const keyword = squadronMemberSearch.value.trim().toLowerCase();
  return (data.value?.members ?? []).filter((member) => !keyword || [member.displayName, member.username, member.squadronName].some((value) => value?.toLowerCase().includes(keyword)));
});
let requestVersion = 0;
async function load() {
  const request = ++requestVersion;
  loading.value = true; error.value = '';
  try {
    const result = await api<OrganizationData>('/organization');
    if (request === requestVersion) data.value = result;
  } catch (reason) {
    if (request === requestVersion) error.value = reason instanceof Error ? reason.message : '组织信息加载失败，请重试';
  } finally { if (request === requestVersion) loading.value = false; }
}
onBeforeUnmount(() => { requestVersion++; });
function openCreateSquadron() {
  if (!canManage.value || saving.value) return;
  editingSquadron.value = null;
  squadronForm.code = String(entryYear).slice(-2);
  squadronForm.name = '';
  squadronForm.notes = '';
  squadronForm.entryYear = entryYear;
  selectedSquadronMemberIds.value = [];
  squadronMemberSearch.value = '';
  showSquadronForm.value = true;
}
function openEditSquadron(squadron: Squadron) {
  if (!canManage.value || saving.value) return;
  editingSquadron.value = squadron;
  squadronForm.code = squadron.code;
  squadronForm.name = squadron.name;
  squadronForm.notes = squadron.notes ?? '';
  squadronForm.entryYear = squadron.entryYear;
  selectedSquadronMemberIds.value = (data.value?.members ?? [])
    .filter((member) => member.squadronId === squadron.id)
    .map((member) => member.id);
  squadronMemberSearch.value = '';
  showSquadronForm.value = true;
}
function toggleSquadronMember(memberId: string, checked: boolean) {
  if (!canConfigureRoster.value || saving.value) return;
  if (checked) {
    if (!selectedSquadronMemberIds.value.includes(memberId)) selectedSquadronMemberIds.value.push(memberId);
  } else {
    selectedSquadronMemberIds.value = selectedSquadronMemberIds.value.filter((id) => id !== memberId);
  }
}
async function saveSquadron() {
  if (!canManage.value || saving.value) return;
  saving.value = true; error.value = '';
  try {
    const target = editingSquadron.value;
    const result = target ? await api<{ message: string }>('/organization/squadrons/' + target.id + (canConfigureRoster.value ? '/configuration' : ''), {
      method: 'PATCH', body: JSON.stringify({ name: squadronForm.name, notes: squadronForm.notes || null, ...(canConfigureRoster.value ? { memberIds: [...selectedSquadronMemberIds.value] } : {}) }),
    }) : await api<{ message: string }>('/organization/squadrons', {
      method: 'POST', body: JSON.stringify({ code: squadronForm.code, name: squadronForm.name || undefined, notes: squadronForm.notes || undefined, entryYear: squadronForm.entryYear }),
    });
    notice.value = result.message; showSquadronForm.value = false; await load();
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '中队信息保存失败'; }
  finally { saving.value = false; }
}
async function toggleSquadronStatus(squadron: Squadron) {
  if (!canManage.value || saving.value) return;
  const nextStatus = squadron.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE';
  const action = nextStatus === 'ARCHIVED' ? '归档' : '恢复';
  if (!window.confirm(`确认${action}“${squadron.name}”吗？已有队员归属和历史记录不会被删除。`)) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/organization/squadrons/${squadron.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '中队状态更新失败';
  } finally {
    saving.value = false;
  }
}
function closeSquadronForm() { if (!saving.value) showSquadronForm.value = false; }
onMounted(() => { void loadOrganizationDirectory(); void load(); });
</script>

<template>
  <section class="page-heading-row"><div><p class="eyebrow">组织管理</p><h2>中队管理</h2><p>查看中队概况、人员构成与成员名册，维护中队档案及当前队员归属。</p></div><div class="heading-actions"><RouterLink class="secondary-button" to="/organization">查看架构设置</RouterLink><button v-if="canManage" class="primary-button" type="button" :disabled="loading || saving" data-tutorial="squadron-create" @click="openCreateSquadron">＋ 创建中队</button></div></section>
  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" :disabled="loading || saving" @click="load">重新加载</button></div>
  <div v-if="loading && !data" class="loading-panel">正在读取中队档案…</div>
  <template v-if="data">
    <section class="directory-stats organization-stats" data-tutorial="squadron-overview">
      <article><span>当前学期</span><strong class="organization-semester-name">{{ data.semester?.name || '未启用' }}</strong><small>组别与职务按学期留档</small></article>
      <article><span>现役中队</span><strong>{{ summary.activeSquadronCount }}</strong><small>共 {{ data.squadrons.length }} 个中队档案</small></article>
      <article><span>当前架构人数</span><strong>{{ summary.memberCount }}</strong><small>本学期有效队员</small></article>
      <article><span>已有兼任职务</span><strong>{{ summary.appointedCount }}</strong><small>按人数统计，多项职务不重复计人</small></article>
    </section>
    <div v-if="!data.semester" class="form-note">当前没有启用的学期。可维护中队档案；启用学期后再配置成员。</div>
    <section class="panel squadron-panel">
      <div class="panel-heading"><div><p class="eyebrow">中队档案</p><h3>中队目录</h3><p>中队按届别长期保留；归档保留已有成员归属和历史记录。</p></div><div class="squadron-filters"><label class="search-box"><IconSearch :size="17" aria-hidden="true" /><input v-model="search" aria-label="搜索中队" placeholder="中队名称、编号或备注" /></label><select v-model="statusFilter" aria-label="筛选中队状态"><option value="ALL">全部状态</option><option value="ACTIVE">使用中</option><option value="ARCHIVED">已归档</option></select></div></div>
      <EmptyState v-if="!filteredSquadrons.length" :title="data.squadrons.length ? '没有符合条件的中队' : '还没有中队档案'" description="可调整筛选条件，或创建中队后配置成员。" />
      <div v-else class="squadron-grid">
        <article v-for="squadron in filteredSquadrons" :key="squadron.id" class="squadron-card" :class="{ archived: squadron.status === 'ARCHIVED' }">
          <div class="squadron-mark">{{ squadron.code }}</div>
          <div class="squadron-main"><span class="status-pill" :class="squadron.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ squadron.status === 'ACTIVE' ? '使用中' : '已归档' }}</span><h3>{{ squadron.name }}</h3><p>{{ squadron.entryYear }} 年入学届别 · 本学期 {{ roster(squadron.id).length }} 人</p><small class="squadron-note">{{ squadron.notes || '暂无中队备注' }}</small><div class="squadron-composition"><span>预备役 {{ roster(squadron.id).filter((item) => item.memberType.startsWith('reserve')).length }}</span><span>正式役 {{ roster(squadron.id).filter((item) => item.memberType === 'formal').length }}</span><span>留队 {{ roster(squadron.id).filter((item) => item.memberType === 'retained').length }}</span></div></div>
          <div class="squadron-actions"><button class="text-button" type="button" @click="viewingSquadronId = squadron.id">查看成员</button><button v-if="canManage" class="text-button" type="button" :disabled="saving || loading" @click="openEditSquadron(squadron)">队伍配置</button><button v-if="canManage" class="text-button" type="button" :disabled="saving || loading" @click="toggleSquadronStatus(squadron)">{{ squadron.status === 'ACTIVE' ? '归档' : '恢复' }}</button></div>
        </article>
      </div>
    </section>
  </template>
  <div v-if="showSquadronForm" class="modal-backdrop" @click.self="closeSquadronForm" @keydown.esc.prevent="closeSquadronForm">
    <form class="modal-card" :class="{ wide: editingSquadron, 'squadron-config-modal': editingSquadron }" role="dialog" aria-modal="true" aria-labelledby="squadron-form-title" @submit.prevent="saveSquadron">
      <div class="modal-heading"><div><p class="eyebrow">中队资料</p><h3 id="squadron-form-title">{{ editingSquadron ? `配置${editingSquadron.name}` : '创建中队' }}</h3><p v-if="editingSquadron" class="modal-subtitle">可统一维护名称、备注和当前学期队员归属。</p></div><button type="button" :disabled="saving" @click="closeSquadronForm">×</button></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <fieldset class="observer-fieldset" :disabled="saving">
      <div v-if="!editingSquadron" class="form-columns">
        <label class="field-label"><span>中队编号</span><input v-model="squadronForm.code" maxlength="20" placeholder="例如：26" required /></label>
        <label class="field-label"><span>入学年份</span><input v-model.number="squadronForm.entryYear" type="number" min="2000" max="2100" required /></label>
      </div>
      <label class="field-label"><span>中队名称</span><input v-model="squadronForm.name" minlength="2" maxlength="80" :placeholder="editingSquadron ? '' : '留空则自动使用“编号＋中队”'" :required="Boolean(editingSquadron)" /></label>
      <label class="field-label"><span>中队备注</span><textarea v-model="squadronForm.notes" rows="3" maxlength="500" placeholder="例如：2026级队员；训练安排或届别说明"></textarea></label>
      <section v-if="editingSquadron" class="squadron-roster-config">
        <div class="squadron-roster-heading">
          <div><strong>批量配置中队队员</strong><small>已选择 {{ selectedSquadronMemberIds.length }} 人</small></div>
          <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="squadronMemberSearch" placeholder="搜索姓名、账号或当前中队" /></label>
        </div>
        <div class="squadron-roster-list">
          <label v-for="member in configurationMembers" :key="member.id" class="squadron-roster-option">
            <input
              type="checkbox"
              :checked="selectedSquadronMemberIds.includes(member.id)"
              :disabled="!canConfigureRoster"
              @change="toggleSquadronMember(member.id, ($event.target as HTMLInputElement).checked)"
            />
            <span><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }} · {{ memberTypeLabels[member.memberType] }}</small></span>
            <em>{{ member.squadronName || '当前未加入中队' }}</em>
          </label>
          <EmptyState v-if="!configurationMembers.length" title="没有匹配的队员" description="请更换姓名、账号或中队关键词。" />
        </div>
      </section>
      <div v-if="editingSquadron" class="form-note">保存后，未勾选的本中队现役队员会退出该中队；勾选其他中队队员会将其转入本中队。所有变更都会保留历史和审计记录。归档中队或未开放的学期只能修改名称和备注，不能调整队员。</div>
      <div v-else class="form-note">中队是长期届别档案，不随预备役晋升为正式役而改变；创建后可进入“队伍配置”批量加入队员。</div>
      </fieldset>
      <div class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="closeSquadronForm">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '保存中……' : '保存中队' }}</button></div>
    </form>
  </div>
  <div v-if="viewingSquadron" class="modal-backdrop" @click.self="viewingSquadronId = null" @keydown.esc.prevent="viewingSquadronId = null">
    <section class="modal-card wide" role="dialog" aria-modal="true" aria-labelledby="squadron-members-title"><div class="modal-heading"><div><p class="eyebrow">中队成员</p><h3 id="squadron-members-title">{{ viewingSquadron.name }}</h3><p class="modal-subtitle">本学期 {{ roster(viewingSquadron.id).length }} 人</p></div><button type="button" aria-label="关闭中队成员" @click="viewingSquadronId = null">×</button></div><EmptyState v-if="!roster(viewingSquadron.id).length" title="本学期暂无有效成员" description="可通过队伍配置或队员管理设置中队归属。" /><ul v-else class="squadron-member-list"><li v-for="member in roster(viewingSquadron.id)" :key="member.id"><strong>{{ member.displayName }}</strong><span>{{ memberTypeLabels[member.memberType] }} · {{ registrationDepartmentName(member.primaryDepartmentId, member.dutyGroup) }}</span><small>{{ member.positionCodes.map((code) => registrationPositionLabels[code]).join('、') || '无兼任职务' }}</small></li></ul><div class="modal-actions"><RouterLink class="secondary-button" to="/members">前往队员管理</RouterLink><button class="primary-button" type="button" @click="viewingSquadronId = null">关闭</button></div></section>
  </div>
</template>
<style scoped>
.squadron-card { display: grid; grid-template-columns: 48px minmax(0, 1fr); align-items: start; gap: 12px; padding: 18px; }
.squadron-main h3 { font-size: 17px; margin: 7px 0; }
.squadron-main p, .squadron-note { font-size: 12px; line-height: 1.7; }
.squadron-actions { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; border-left: 0; border-top: 1px solid var(--line); padding: 12px 0 0; }
.squadron-actions .text-button { min-height: 40px; padding: 0 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--navy-900); font-size: 12px; }
.squadron-filters { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.squadron-filters select { min-height: 40px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.squadron-composition { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; color: var(--muted); font-size: 12px; }
.squadron-member-list { list-style: none; padding: 0; margin: 16px 0; display: grid; gap: 10px; }
.squadron-member-list li { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px; border: 1px solid var(--line); border-radius: 6px; }
.squadron-member-list span, .squadron-member-list small { color: var(--muted); font-size: 12px; }
</style>
