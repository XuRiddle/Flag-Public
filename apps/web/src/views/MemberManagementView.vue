<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, isObserver, hasCapability, session } from '../api';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { registrationPositionDisabled, groupPositions, presidiumPositions, type RegistrationDutyGroup as DutyGroup, type RegistrationPosition as PositionCode } from '../registration';
import { organizationSemesterMutable, type OrganizationData, type OrganizationMember } from '../organization-types';
import type { MemberType, UserRole } from '../types';
import MemberTypeSelect from '../components/MemberTypeSelect.vue';
import MembersView from './MembersView.vue';
const data = ref<OrganizationData | null>(null);
const route = useRoute();
const router = useRouter();
const loading = ref(true), saving = ref(false), error = ref(''), notice = ref('');
const memberDirectory = ref<InstanceType<typeof MembersView> | null>(null);
const editingMember = ref<OrganizationMember | null>(null);
const canManageOrganization = computed(() => !isObserver.value && hasCapability('organization.structure.manage') && organizationSemesterMutable(data.value));
const confirmation = '确认离队';
const departureOpen = ref(false), departureText = ref(''), departurePending = ref(false), departureProgress = ref(0), departureSaving = ref(false);
const departureSeconds = computed(() => Math.max(1, Math.ceil(3 * (1 - departureProgress.value))));
const canDepart = computed(() => canManageOrganization.value && editingMember.value && editingMember.value.id !== session.user?.id
  && editingMember.value.memberType !== 'retired' && data.value?.semester && editingMember.value.updatedAt);
let departureTimer: ReturnType<typeof setTimeout> | undefined;
let departureClock: ReturnType<typeof setInterval> | undefined;
let importRequestConsumed = false;
const stopImportRequest = watch([() => route.query.action, memberDirectory, loading, canManageOrganization], ([action]) => {
  if (action !== 'import') { importRequestConsumed = false; return; }
  if (importRequestConsumed || loading.value || !canManageOrganization.value || !memberDirectory.value) return;
  importRequestConsumed = true;
  memberDirectory.value.openImport();
  const { action: _action, ...query } = route.query;
  void router.replace({ name: 'members', query, hash: route.hash });
}, { flush: 'post', immediate: true });
onBeforeUnmount(stopImportRequest);
const profileForm = reactive<{ memberType: MemberType; dutyGroup: DutyGroup | null; squadronId: string; positionCodes: PositionCode[] }>({ memberType: 'reserve_first', dutyGroup: null, squadronId: '', positionCodes: [] });
const roleLabels: Record<UserRole, string> = { observer: '参观者', member: '队员账号', leader: '历史角色（已停用）', admin: '系统管理员' };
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
onBeforeUnmount(() => { requestVersion++; clearDepartureCountdown(); window.removeEventListener('pagehide', clearDepartureCountdown); });
function openMember(memberId: string) {
  const member = data.value?.members.find((item) => item.id === memberId);
  if (!member || saving.value || departureSaving.value || !canManageOrganization.value) return;
  resetDeparture();
  editingMember.value = member;
  profileForm.memberType = member.memberType;
  profileForm.dutyGroup = member.dutyGroup;
  profileForm.squadronId = member.squadronId ?? '';
  profileForm.positionCodes = [...member.positionCodes];
}
function profileMemberTypeChanged() { profileGroupChanged(); }
function profileGroupChanged() {
  profileForm.positionCodes=profileForm.positionCodes.filter((code)=>!positionDisabled(code));
}
function positionDisabled(code:PositionCode) {
  return registrationPositionDisabled(code,profileForm) || (presidiumPositions.includes(code) && editingMember.value?.role!=='admin');
}
function togglePosition(code: PositionCode, checked: boolean) {
  if (checked) {
    if (!profileForm.positionCodes.includes(code)) profileForm.positionCodes.push(code);
  } else {
    profileForm.positionCodes = profileForm.positionCodes.filter((item) => item !== code);
  }
}
async function saveMemberProfile() {
  if (!editingMember.value || saving.value || departureOpen.value || !canManageOrganization.value) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/organization/members/${editingMember.value.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        memberType: profileForm.memberType,
        dutyGroup: profileForm.dutyGroup,
        squadronId: profileForm.squadronId || null,
        positionCodes: profileForm.positionCodes,
      }),
    });
    notice.value = result.message;
    editingMember.value = null;
    await load();
    await memberDirectory.value?.refresh();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '队员组织信息保存失败';
  } finally {
    saving.value = false;
  }
}
function openCreateMember() { memberDirectory.value?.openCreate(); }
function openImportMembers() { memberDirectory.value?.openImport(); }
function clearDepartureCountdown() {
  clearTimeout(departureTimer);
  clearInterval(departureClock);
  departureTimer = undefined;
  departureClock = undefined;
  departurePending.value = false;
  departureProgress.value = 0;
}
function resetDeparture() {
  clearDepartureCountdown();
  departureOpen.value = false;
  departureText.value = '';
}
function closeMember() {
  if (saving.value || departureSaving.value) return;
  resetDeparture();
  editingMember.value = null;
}
function startDeparture() {
  const member = editingMember.value;
  const semesterId = data.value?.semester?.id;
  if (!canDepart.value || !member?.updatedAt || !semesterId || !departureOpen.value || departurePending.value
    || departureSaving.value || saving.value || departureText.value !== confirmation) return;
  const id = member.id, updatedAt = member.updatedAt;
  const start = Date.now();
  departurePending.value = true;
  error.value = '';
  departureClock = setInterval(() => { departureProgress.value = Math.min(1, (Date.now() - start) / 3000); }, 30);
  // Nothing is sent before the undo window expires.
  departureTimer = setTimeout(async () => {
    clearDepartureCountdown();
    if (!canDepart.value || editingMember.value?.id !== id || editingMember.value.updatedAt !== updatedAt
      || data.value?.semester?.id !== semesterId || departureText.value !== confirmation) return;
    departureSaving.value = true;
    try {
      const result = await api<{ message: string }>(`/members/${id}/depart`, {
        method: 'POST', body: JSON.stringify({ confirmation, semesterId, expectedUpdatedAt: updatedAt }),
      });
      notice.value = result.message;
      editingMember.value = null;
      resetDeparture();
      await load();
      await memberDirectory.value?.refresh();
    } catch (reason) {
      departureText.value = '';
      error.value = reason instanceof Error ? reason.message : '队员退队失败，请重新确认';
    } finally { departureSaving.value = false; }
  }, 3000);
}
onMounted(() => { window.addEventListener('pagehide', clearDepartureCountdown); void load(); });
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">组织管理</p><h2>队员管理</h2><p>查看队员统计与名录，维护资料、账号和当前学期的身份、组别及兼任职务。</p></div>
    <div v-if="!loading && data" class="heading-actions" data-tutorial="member-actions">
      <RouterLink class="secondary-button" to="/organization">查看队伍架构</RouterLink>
      <button class="secondary-button" type="button" :disabled="!canManageOrganization" @click="openImportMembers">导入 Excel</button>
      <button class="primary-button" type="button" :disabled="!canManageOrganization" @click="openCreateMember">＋ 新增队员</button>
    </div>
  </section>
  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" :disabled="loading || saving" @click="load">重新加载组织信息</button></div>
  <div v-if="loading && !data" class="loading-panel">正在读取队员组织信息…</div>
  <template v-if="data">
    <div v-if="!canManageOrganization" class="form-note">当前学期未开放组织调整。队员资料仍可维护；新增、导入和职务设置需在进行中或结算复核学期办理。</div>
    <MembersView ref="memberDirectory" embedded :organization-members="data.members" :position-options="data.positionOptions" :semester-active="canManageOrganization && !loading" @edit-organization="openMember" @changed="load" />
  </template>
  <div v-if="editingMember" class="modal-backdrop" @click.self="closeMember" @keydown.esc.prevent="closeMember">
    <form class="modal-card wide organization-member-modal" role="dialog" aria-modal="true" aria-labelledby="organization-member-title" @submit.prevent="saveMemberProfile">
      <div class="modal-heading"><div><p class="eyebrow">队员归属</p><h3 id="organization-member-title">设置 {{ editingMember.displayName }} 的归属与职务</h3><p class="modal-subtitle">{{ roleLabels[editingMember.role] }}</p></div><button type="button" aria-label="关闭归属与职务设置" :disabled="saving || departureSaving" @click="closeMember">×</button></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <fieldset class="observer-fieldset" :disabled="saving || departureOpen">
      <div class="form-columns">
        <label class="field-label"><span>当前身份</span><MemberTypeSelect v-model="profileForm.memberType" @change="profileMemberTypeChanged" /></label>
        <label class="field-label"><span>所属中队</span><select v-model="profileForm.squadronId"><option value="">暂未分配</option><option v-for="squadron in data?.squadrons.filter((item) => item.status === 'ACTIVE' || item.id === editingMember?.squadronId)" :key="squadron.id" :value="squadron.id">{{ squadron.name }}{{ squadron.status === 'ARCHIVED' ? '（已归档）' : '' }}</option></select></label>
      </div>
      <label class="field-label"><span>所属组别</span><select v-model="profileForm.dutyGroup"  @change="profileGroupChanged"><option :value="null">请选择</option><option v-for="group in data?.dutyGroups" :key="group.code" :value="group.code">{{ group.name }}</option></select></label>
      <div class="position-selector">
        <span>兼任职务</span>
        <label v-for="position in data?.positionOptions.filter((item)=>profileForm.dutyGroup && groupPositions[profileForm.dutyGroup].includes(item.code))" :key="position.code" :class="{ disabled: positionDisabled(position.code) }">
          <input :checked="profileForm.positionCodes.includes(position.code)" type="checkbox" :disabled="positionDisabled(position.code)" @change="togglePosition(position.code, ($event.target as HTMLInputElement).checked)" />
          <span><strong>{{ position.name }}</strong><small>{{ position.description }}</small></span>
        </label>
      </div>
      <div class="form-note">刀手必须是正式役；后勤组组长必须属于后勤组；大队长和教练员须先在同页的“编辑资料”中设置为系统管理员级账号。本次调整只更新当前学期，旧记录会保留。</div>
      </fieldset>
      <section v-if="canDepart" class="member-departure" aria-labelledby="member-departure-title">
        <h4 id="member-departure-title">退队与账号归档</h4>
        <p>退队会停用账号、暂停考勤登记，并撤销本学期待处理的请假和销假。已登记记录和账号资料保留，可从「已退队」筛选重新启用。</p>
        <button v-if="!departureOpen" type="button" class="danger-button" :disabled="saving" @click="departureOpen = true">设置退队</button>
        <template v-else>
          <label class="field-label"><span>请输入「确认离队」</span><input v-model="departureText" autocomplete="off" :disabled="departurePending || departureSaving" /></label>
          <div class="member-departure-actions">
            <button type="button" class="secondary-button" :disabled="departureSaving" @click="resetDeparture">返回职务设置</button>
            <button v-if="departurePending" type="button" class="member-departure-countdown" @click="clearDepartureCountdown" :aria-label="`${departureSeconds} 秒后退队，点击撤销`">
              <span class="member-departure-progress" :style="{ transform: `scaleX(${departureProgress})` }" aria-hidden="true"></span>
              <span class="member-departure-label" aria-live="polite">{{ departureSeconds }} 秒后退队 · 撤销</span>
            </button>
            <button v-else type="button" class="danger-button" :disabled="departureText !== confirmation || departureSaving" @click="startDeparture">{{ departureSaving ? '正在归档…' : '确认退队' }}</button>
          </div>
        </template>
      </section>
      <div v-if="!departureOpen" class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="closeMember">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '保存中……' : '保存归属与职务' }}</button></div>
    </form>
  </div>
</template>

<style scoped>
.member-departure { margin-top: 20px; padding: 16px; border: 1px solid var(--line); border-radius: 10px; }
.member-departure h4 { margin: 0 0 8px; color: var(--danger-copy, var(--red-700)); }
.member-departure p { color: var(--muted); font-size: 13px; line-height: 1.7; }
.member-departure-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.member-departure-countdown { position: relative; overflow: hidden; padding: 10px 16px; border: 1px solid var(--control-border); border-radius: 8px; color: var(--ink); background: var(--surface-raised, #edf0f3); font-weight: 600; }
.member-departure-progress { position: absolute; inset: 0; transform-origin: left; background: color-mix(in srgb, var(--muted) 24%, transparent); }
.member-departure-label { position: relative; }
</style>
