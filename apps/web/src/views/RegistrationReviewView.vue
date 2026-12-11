<script setup lang="ts">
import { loadOrganizationDirectory } from '../organization-directory';
import { registrationDepartmentName } from '../registration';
import { formatChineseDateTime } from '../date-display';
import { isObserver, session, hasCapability } from '../api';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import EmptyState from '../components/EmptyState.vue';
import RegistrationProfileFields from '../components/RegistrationProfileFields.vue';
import { registrationCategories, registrationCategoryLabels, registrationGroupLabels, registrationMemberLabels, registrationPositionLabels, registrationProfile, registrationStatusLabels, type RegistrationApplication, type RegistrationCategory, type RegistrationContext } from '../registration';

const route = useRoute();
const context = ref<RegistrationContext | null>(null);
const allowedCategories = ref<RegistrationCategory[]>([]);
const settingsStatus = ref<'idle' | 'saving' | 'saved' | 'error'>('idle');
let loadRevision = 0;
let settingsRevision = 0;
const items = ref<RegistrationApplication[]>([]);
const counts = ref<Record<string, number>>({});
const total = ref(0);
const filters = reactive({ status: route.query.search ? 'ALL' : 'PENDING', search: String(route.query.search ?? ''), page: 1 });
const selected = ref<RegistrationApplication | null>(null);
const profile = ref(registrationProfile());
const assignment = reactive({ role: 'member' as 'member' | 'admin', squadronId: '', squadId: '', captainSquadIds: [] as string[] });
const reviewNote = ref('');
const verified = ref(false);
const confirmAdmin = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const temporaryPassword = ref('');
const temporaryStudentNo = ref('');
const canManageMembers = computed(() => !isObserver.value && hasCapability('member.manage'));
const canApprove = computed(() => selected.value?.status === 'PENDING' && selected.value.semesterId === context.value?.semester?.id);
const reserveSquads = computed(() => context.value?.squads.filter((squad) => squad.squadronId === assignment.squadronId) ?? []);
const registrationState = computed(() => !context.value ? (loading.value ? '正在读取注册设置' : '注册设置未加载')
  : !context.value.semester ? '自主注册暂不可用'
  : context.value.isOpen && context.value.allowedCategories.length ? '自主注册已开放' : '自主注册已暂停');
const settingsMessage = computed(() => {
  if (settingsStatus.value === 'saving') return '正在自动保存注册许可…';
  if (settingsStatus.value === 'error') return '保存失败，开关已恢复为上次确认的状态，请重试或刷新核对。';
  if (!context.value) return '读取注册设置后可调整许可。';
  if (isObserver.value) return '当前为只读浏览，注册许可由管理员调整。';
  if (!context.value.semester) return '许可变更会自动保存；当前无进行中的学期，暂不能提交注册申请。';
  return allowedCategories.value.length
    ? `${settingsStatus.value === 'saved' ? '已自动保存。' : ''}已开启的类别允许注册，关闭全部类别后自动暂停注册。`
    : '所有类别已关闭，注册已暂停；开启任意类别后自动开放相应注册。';
});

function effectiveCategories(settings: Pick<RegistrationContext, 'isOpen' | 'allowedCategories'>) {
  // 旧设置可能在暂停时保留分类；读取页面不能把这些历史选择重新开放。
  return settings.isOpen ? [...settings.allowedCategories] : [];
}

function select(item: RegistrationApplication) {
  selected.value = item;
  profile.value = registrationProfile(item.approvedProfile ?? item);
  assignment.role = item.approvedProfile?.role ?? 'member';
  assignment.squadronId = item.approvedProfile?.squadronId ?? '';
  assignment.squadId = item.approvedProfile?.squadId ?? '';
  assignment.captainSquadIds = [...(item.approvedProfile?.captainSquadIds ?? [])];
  reviewNote.value = ''; verified.value = false; confirmAdmin.value = false;
}

watch(() => assignment.squadronId, () => { if (!reserveSquads.value.some((squad) => squad.id === assignment.squadId)) assignment.squadId = ''; });
watch(() => profile.value.memberType, (value) => { if (!value.startsWith('reserve')) assignment.squadId = ''; });
watch(() => profile.value.positionCodes.some((code)=>code==='SQUAD_CAPTAIN'||code==='SABER_BEARER'), (value) => { if (!value) assignment.captainSquadIds = []; });

async function load(reset = false) {
  if (reset) filters.page = 1;
  const revision = ++loadRevision;
  const settingsAtStart = settingsRevision;
  loading.value = true; error.value = '';
  try {
    const params = new URLSearchParams({ status: filters.status, search: filters.search, page: String(filters.page) });
    const [result, nextContext] = await Promise.all([
      api<{ items: RegistrationApplication[]; total: number; counts: Record<string, number> }>(`/registration/admin?${params}`),
      api<RegistrationContext>('/registration/admin/context'),
    ]);
    if (revision !== loadRevision) return;
    items.value = result.items; total.value = result.total; counts.value = result.counts;
    if (settingsAtStart === settingsRevision && settingsStatus.value !== 'saving') {
      context.value = nextContext;
      allowedCategories.value = effectiveCategories(nextContext);
      settingsStatus.value = 'idle';
    }
    const next = items.value.find((item) => item.id === selected.value?.id) ?? items.value[0];
    if (next) select(next); else selected.value = null;
  } catch (reason) { if (revision === loadRevision) error.value = reason instanceof Error ? reason.message : '注册申请加载失败'; }
  finally { if (revision === loadRevision) loading.value = false; }
}

async function toggleCategory(category: RegistrationCategory, event: Event) {
  const input = event.target as HTMLInputElement;
  if (!context.value || busy.value || loading.value || isObserver.value) {
    input.checked = allowedCategories.value.includes(category);
    return;
  }
  const nextCategories = registrationCategories.filter((value) => value === category ? input.checked : allowedCategories.value.includes(value));
  if (nextCategories.length === allowedCategories.value.length && nextCategories.every((value) => allowedCategories.value.includes(value))) return;
  allowedCategories.value = nextCategories;
  settingsRevision++;
  settingsStatus.value = 'saving'; busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string; isOpen: boolean; allowedCategories: RegistrationCategory[] }>('/registration/admin/settings', {
      method: 'PATCH', body: JSON.stringify({ isOpen: nextCategories.length > 0, allowedCategories: nextCategories }),
    });
    context.value = { ...context.value, isOpen: result.isOpen, allowedCategories: result.allowedCategories,
      accepting: result.isOpen && result.allowedCategories.length > 0 && Boolean(context.value.semester) };
    allowedCategories.value = effectiveCategories(result);
    settingsStatus.value = 'saved';
  } catch (reason) {
    allowedCategories.value = effectiveCategories(context.value);
    settingsStatus.value = 'error';
    error.value = reason instanceof Error ? reason.message : '注册设置保存失败';
  }
  finally { busy.value = false; }
}

async function review(decision: 'APPROVED' | 'REJECTED') {
  if (!selected.value) return;
  if (decision === 'REJECTED' && !reviewNote.value.trim()) { error.value = '请填写退回原因，便于队员修改'; return; }
  if (decision === 'APPROVED' && (!verified.value || (assignment.role === 'admin' && !confirmAdmin.value))) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string }>(`/registration/admin/${selected.value.id}/review`, {
      method: 'POST', body: JSON.stringify({ decision, expectedRevision: selected.value.revision, note: reviewNote.value,
        ...(decision === 'APPROVED' ? { profile: { ...profile.value, ...assignment, squadronId: assignment.squadronId || null, squadId: assignment.squadId || null } } : {}),
      }),
    });
    notice.value = result.message; await load();
    // 审核已成功，角标刷新失败不应被显示成审核失败。
    const summary = await api<{ unread: number }>('/inbox/summary').catch(() => null);
    if (summary) window.dispatchEvent(new CustomEvent('flag-inbox-updated', { detail: summary }));
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '审核提交失败'; }
  finally { busy.value = false; }
}

async function resetPassword() {
  if (!selected.value || !window.confirm(`已核验“${selected.value.displayName}（${selected.value.studentNo}）”本人身份？继续将生成临时申请密码，旧密码立即失效。`)) return;
  busy.value = true; error.value = ''; temporaryPassword.value = '';
  const studentNo = selected.value.studentNo;
  try {
    const result = await api<{ message: string; temporaryPassword: string }>(`/registration/admin/${selected.value.id}/reset-password`, {
      method: 'POST', body: JSON.stringify({ expectedRevision: selected.value.revision }),
    });
    temporaryPassword.value = result.temporaryPassword; temporaryStudentNo.value = studentNo; notice.value = result.message;
    await load();
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '重置失败'; }
  finally { busy.value = false; }
}

onMounted(() => { void loadOrganizationDirectory(); void load(); });
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">队员入队</p><h2>注册审核</h2><p>核验本人身份，确认组别与职务后创建账号。申报内容不会提前授予权限。</p></div>
    <div class="heading-actions">
      <RouterLink v-if="canManageMembers" class="primary-button" :to="{ name: 'members', query: { action: 'import' } }">批量注册队员账号</RouterLink>
      <button class="secondary-button" type="button" :disabled="busy || loading" @click="load()">刷新申请</button>
    </div>
  </section>
  <div v-if="notice" class="alert success" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''">×</button></div><div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" aria-label="关闭错误" @click="error = ''">×</button></div>
  <section v-if="temporaryPassword" class="panel registration-temporary"><div><strong>学号 {{ temporaryStudentNo }} 的临时申请密码</strong><p>仅在本次操作后显示，请私下交给已核验的申请人。</p><input :value="temporaryPassword" readonly aria-label="临时申请密码" autocomplete="off" /></div><button class="secondary-button" type="button" @click="temporaryPassword = ''">已记录，关闭显示</button></section>
  <section class="panel registration-settings" aria-label="自主注册设置">
    <div class="registration-switch"><div><strong>{{ registrationState }}</strong><p>{{ context?.semester ? `当前申请学期：${context.semester.name}` : '当前无进行中的学期，暂不能提交或批准申请。' }}</p></div><div class="registration-switch-actions"><RouterLink class="text-button" to="/organization">架构设置</RouterLink></div></div>
    <fieldset class="registration-category-options" :disabled="busy || loading || !context || isObserver">
      <legend>允许注册的账号类别 <small>修改后自动保存</small></legend>
      <div><label v-for="category in registrationCategories" :key="category" class="setting-toggle" :class="{ checked: allowedCategories.includes(category) }"><span class="setting-toggle-copy">{{ registrationCategoryLabels[category] }}账号<small>{{ allowedCategories.includes(category) ? '允许注册' : '未启用' }}</small></span><input class="setting-toggle-input" type="checkbox" role="switch" :aria-label="`${registrationCategoryLabels[category]}账号允许注册`" :checked="allowedCategories.includes(category)" :aria-checked="allowedCategories.includes(category)" @change="toggleCategory(category, $event)" /><span class="setting-toggle-track" aria-hidden="true"></span></label></div>
    </fieldset>
    <p class="registration-settings-hint">主席团包括大队长、教练员、政委和秘书长；其他留队身份随正式役开放。未开启的类别无法新申请或修改重提，已提交的申请仍可查询、审核。</p>
    <p class="registration-settings-status" role="status" aria-live="polite">{{ settingsMessage }}</p>
  </section>
  <form class="panel registration-filters" @submit.prevent="load(true)"><label class="field-label"><span>申请状态</span><select v-model="filters.status" :disabled="busy" @change="load(true)"><option value="PENDING">待审核（{{ counts.PENDING ?? 0 }}）</option><option value="REJECTED">待修改（{{ counts.REJECTED ?? 0 }}）</option><option value="APPROVED">已通过（{{ counts.APPROVED ?? 0 }}）</option><option value="ALL">全部申请</option></select></label><label class="field-label"><span>姓名或学号</span><input v-model="filters.search" maxlength="80" placeholder="搜索申请人" /></label><button class="secondary-button" type="submit" :disabled="busy || loading">搜索</button></form>
  <p v-if="loading" class="muted" role="status">正在加载注册申请…</p>
  <EmptyState v-else-if="!items.length" title="暂无符合条件的申请" description="队员从登录页提交注册申请后，会在这里出现。" />
  <div v-else class="registration-review-layout">
    <section class="registration-request-list" aria-label="申请列表"><button v-for="item in items" :key="item.id" type="button" :disabled="busy" :class="{ selected: selected?.id === item.id }" @click="select(item)"><div><strong>{{ item.displayName }}</strong><span class="registration-state" :class="item.status">{{ registrationStatusLabels[item.status] }}</span></div><p>{{ item.studentNo }} · {{ registrationMemberLabels[item.memberType] }}</p><small>{{ item.positionCodes.map((code) => registrationPositionLabels[code]).join('、') || '普通队员' }}</small><small>{{ formatChineseDateTime(item.updatedAt) }}</small></button></section>
    <section v-if="selected" class="panel registration-review-panel" aria-label="核验申请">
      <div class="registration-review-heading"><div><p class="eyebrow">{{ selected.status === 'PENDING' ? '核验申请' : '申请记录' }}</p><h3>{{ selected.displayName }}</h3><p>学号 {{ selected.studentNo }} · 第 {{ selected.revision }} 版</p></div><span class="registration-state" :class="selected.status">{{ registrationStatusLabels[selected.status] }}</span></div>
      <div class="registration-original"><strong>原始申报</strong><p>{{ registrationMemberLabels[selected.memberType] }} · {{ registrationDepartmentName(selected.primaryDepartmentId, selected.dutyGroup) }} · {{ selected.positionCodes.map((code) => registrationPositionLabels[code]).join('、') || '普通队员' }}</p><p v-if="selected.organizationNote">{{ selected.organizationNote }}</p><p v-if="selected.notes">{{ selected.notes }}</p></div>
      <div v-if="selected.reviewNote" class="registration-original"><strong>审核意见</strong><p>{{ selected.reviewNote }}</p></div>
      <template v-if="selected.status === 'PENDING' && !isObserver">
        <p v-if="!canApprove" class="alert error">申请所属学期已结束或切换。请退回申请，让队员重新提交到当前学期。</p>
        <form @submit.prevent="review('APPROVED')"><fieldset class="registration-review-form" :disabled="busy">
          <RegistrationProfileFields v-model="profile" reviewing />
          <div class="registration-assignment-grid">
            <label class="field-label"><span>确认长期管理职务</span><select v-model="assignment.role"><option value="member">普通账号（由职务赋权）</option><option value="admin">队务管理员（长期职务）</option></select></label>
            <label class="field-label"><span>确认中队归属</span><select v-model="assignment.squadronId"><option value="">暂不分配</option><option v-for="squadron in context?.squadrons" :key="squadron.id" :value="squadron.id">{{ squadron.name }}</option></select></label>
            <label v-if="profile.memberType.startsWith('reserve')" class="field-label"><span>加入训练分队</span><select v-model="assignment.squadId"><option value="">暂不分配</option><option v-for="squad in reserveSquads" :key="squad.id" :value="squad.id">{{ squad.name }}</option></select></label>
          </div>
          <fieldset v-if="profile.positionCodes.some((code)=>code==='SQUAD_CAPTAIN'||code==='SABER_BEARER')" class="registration-captain-squads"><legend>管理的分队（选填，可稍后任命）</legend><label v-for="squad in context?.squads" :key="squad.id"><input v-model="assignment.captainSquadIds" type="checkbox" :value="squad.id" />{{ squad.name }}</label><p v-if="!context?.squads.length" class="muted">当前尚无分队，可以直接审核通过，之后再创建分队并任命。</p></fieldset>
          <label class="field-label"><span>审核意见（退回时必填）</span><textarea v-model="reviewNote" rows="3" maxlength="500" placeholder="申请人可以看到此意见，请明确需要核实或修改的内容。"></textarea></label>
          <label class="registration-confirm"><input v-model="verified" type="checkbox" /><span>已核验本人身份、学号和确认后的职务归属。</span></label>
          <label v-if="assignment.role === 'admin'" class="registration-confirm registration-admin-confirm"><input v-model="confirmAdmin" type="checkbox" /><span>确认任命此人为队务管理员；权限以该长期职务的当前配置为准。</span></label>
          <div class="registration-review-actions"><button class="secondary-button danger" type="button" @click="review('REJECTED')">退回修改</button><button class="primary-button" type="submit" :disabled="!canApprove || !verified || (assignment.role === 'admin' && !confirmAdmin)">{{ busy ? '正在处理…' : '确认通过并创建账号' }}</button></div>
        </fieldset></form>
      </template>
      <template v-else-if="selected.status === 'APPROVED'"><p class="muted">账号已创建。后续身份或职位调整、资料编辑和密码恢复均可在“队员管理”办理。</p><p v-if="selected.approvedProfile">确认职务：{{ selected.approvedProfile.positionCodes.map((code) => registrationPositionLabels[code]).join('、') || '普通队员' }}；账号级别：{{ selected.approvedProfile.role === 'admin' ? '队务管理员（长期职务）' : '普通账号' }}</p><div class="registration-review-actions"><RouterLink class="secondary-button" to="/members">队员管理</RouterLink></div></template>
      <p v-else class="muted">{{ selected.status === 'PENDING' ? '此申请等待管理员审核。' : '等待申请人修改资料并重新提交，再进行审核。' }}</p>
      <div v-if="!isObserver && selected.status !== 'APPROVED'" class="registration-reset"><span>申请人忘记密码？核验本人身份后协助恢复。</span><button class="text-button" type="button" :disabled="busy" @click="resetPassword">重置申请密码</button></div>
    </section>
  </div>
  <div class="registration-pagination"><span>共 {{ total }} 条 · 第 {{ filters.page }} 页</span><button class="secondary-button" type="button" :disabled="busy || loading || filters.page <= 1" @click="filters.page--; load()">上一页</button><button class="secondary-button" type="button" :disabled="busy || loading || filters.page * 30 >= total" @click="filters.page++; load()">下一页</button></div>
</template>

<style scoped>
.registration-switch, .registration-temporary { display: flex; justify-content: space-between; align-items: center; gap: 20px; padding: 22px 26px; margin-bottom: 20px; }.registration-switch p, .registration-temporary p { color: var(--muted); margin: 8px 0 0; font-size: 13px; }.registration-switch-actions { display: flex; align-items: center; gap: 18px; }
.registration-settings { padding: 22px 26px; margin-bottom: 20px; }
.registration-settings .registration-switch { padding: 0; }
.registration-switch-actions .text-button { color: var(--ink); }
.registration-category-options { border: 0; margin: 0; padding: 0; min-width: 0; }
.registration-category-options legend { font-size: 14px; font-weight: 600; margin-bottom: 12px; }
.registration-category-options legend small { color: var(--muted); font-weight: 400; margin-left: 8px; }
.registration-category-options > div { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.registration-category-options label { display: flex; align-items: center; gap: 10px; border: 1px solid var(--line); border-radius: 8px; padding: 14px; font-size: 14px; cursor: pointer; }
.registration-category-options label.checked { border-color: var(--control-border); background: var(--navy-100); }
.registration-category-options label.checked .setting-toggle-copy small { color: var(--ink); }
.registration-category-options:disabled label { cursor: default; }
.registration-settings-hint, .registration-settings-status { color: var(--muted); font-size: 12px; line-height: 1.8; }
.registration-settings-status { margin-bottom: 0; }
@media (max-width: 620px) { .registration-settings { padding: 18px; }.registration-category-options > div { grid-template-columns: 1fr; } }
.registration-temporary { border: 1px solid var(--red-700); }.registration-temporary input { display: block; margin-top: 12px; padding: 10px; max-width: 100%; border: 1px solid var(--line); border-radius: 6px; font-family: monospace; }
.registration-filters { padding: 18px 22px; display: flex; align-items: end; gap: 16px; margin-bottom: 22px; }.registration-filters .field-label { margin: 0; flex: 1; }
.registration-review-layout { display: grid; grid-template-columns: minmax(230px, .7fr) minmax(0, 1.8fr); gap: 24px; align-items: start; }.registration-request-list { display: grid; gap: 12px; }.registration-request-list > button { min-width: 0; text-align: left; background: var(--surface); color: var(--ink); border: 1px solid var(--line); padding: 19px; border-radius: 12px; }.registration-request-list > button.selected { border-color: var(--red-700); box-shadow: inset 3px 0 var(--red-700); }.registration-request-list > button > div { display: flex; align-items: center; justify-content: space-between; gap: 10px; }.registration-request-list p { margin: 12px 0 7px; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }.registration-request-list small { display: block; margin-top: 9px; color: var(--muted); line-height: 1.6; }
.registration-state { padding: 5px 10px; border-radius: 24px; font-size: 12px; background: #fff1d8; color: #805419; white-space: nowrap; }.registration-state.APPROVED { color: #286b4e; background: #eaf6ee; }.registration-state.REJECTED { color: var(--red-700); background: var(--red-100); }
.registration-review-panel { padding: 26px; min-width: 0; }.registration-review-heading { display: flex; justify-content: space-between; align-items: start; gap: 15px; }.registration-review-heading h3 { font-size: 22px; margin-bottom: 9px; }.registration-review-heading p { color: var(--muted); font-size: 13px; }
.registration-original { background: var(--navy-100); padding: 16px; border-radius: 8px; margin: 14px 0 24px; font-size: 13px; }.registration-original p { margin: 9px 0 0; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.registration-review-form { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; gap: 20px; }.registration-review-form .field-label { margin: 0; }.registration-assignment-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.registration-captain-squads { border: 1px solid var(--line); border-radius: 8px; padding: 16px; }.registration-captain-squads legend { font-size: 13px; }.registration-captain-squads label { display: flex; gap: 9px; padding: 6px 0; font-size: 14px; }
.registration-confirm { display: flex; gap: 10px; font-size: 13px; line-height: 1.8; align-items: flex-start; }.registration-confirm input { width: 16px; height: 16px; margin-top: 4px; flex: 0 0 auto; accent-color: var(--red-700); }.registration-admin-confirm { padding: 13px; background: var(--red-100); color: var(--red-700); border-radius: 8px; }
.registration-review-actions { display: flex; justify-content: end; flex-wrap: wrap; gap: 12px; }.registration-reset { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 24px; padding-top: 18px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
.registration-pagination { display: flex; justify-content: end; align-items: center; gap: 12px; margin: 22px 0; color: var(--muted); font-size: 13px; }
@media (max-width: 1100px) { .registration-review-layout { grid-template-columns: 1fr; }.registration-request-list { grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 400px; overflow: auto; } }
@media (max-width: 620px) { .registration-switch, .registration-temporary { align-items: start; flex-direction: column; }.registration-filters { flex-wrap: wrap; }.registration-filters .field-label { min-width: 100%; }.registration-request-list, .registration-assignment-grid { grid-template-columns: 1fr; }.registration-review-panel { padding: 18px; }.registration-pagination { flex-wrap: wrap; } }
</style>
