<script setup lang="ts">
import { loadOrganizationDirectory } from '../organization-directory';
import { registrationDepartmentName } from '../registration';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconSearch, IconUserPlus } from '@tabler/icons-vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import RegistrationProfileFields from '../components/RegistrationProfileFields.vue';
import { registrationCategory, registrationGroupLabels, registrationMemberLabels, registrationPositionLabels, registrationProfile, registrationStatusLabels, type RegistrationApplication, type RegistrationOptions } from '../registration';
import { IconFlag } from '@tabler/icons-vue';

const route = useRoute();
const mode = ref<'apply' | 'lookup'>(route.query.mode === 'status' ? 'lookup' : 'apply');
const options = ref<RegistrationOptions | null>(null);
const profile = ref(registrationProfile());
const credentials = reactive({ studentNo: '', password: '' });
const confirmPassword = ref('');
const newPassword = ref('');
const confirmNewPassword = ref('');
const application = ref<RegistrationApplication | null>(null);
const editing = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const canSubmitProfile = computed(() => Boolean(options.value?.accepting && options.value.allowedCategories.includes(registrationCategory(profile.value))));

async function loadOptions() {
  try { options.value = await api<RegistrationOptions>('/registration/options'); }
  catch (reason) { options.value = null; error.value = reason instanceof Error ? reason.message : '注册信息加载失败，请稍后刷新'; }
}

function changeMode(next: 'apply' | 'lookup') {
  mode.value = next; application.value = null; editing.value = false;
  credentials.password = ''; confirmPassword.value = ''; error.value = ''; notice.value = '';
  void loadOptions();
}

async function submit() {
  if (busy.value || !canSubmitProfile.value) return;
  if (credentials.password !== confirmPassword.value) { error.value = '两次输入的密码不一致'; return; }
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ application: RegistrationApplication; message: string }>('/registration', {
      method: 'POST', body: JSON.stringify({ ...profile.value, studentNo: credentials.studentNo.trim(), password: credentials.password }),
    });
    application.value = result.application; mode.value = 'lookup'; notice.value = result.message; confirmPassword.value = '';
  } catch (reason) { await loadOptions(); error.value = reason instanceof Error ? reason.message : '申请提交失败'; }
  finally { busy.value = false; }
}

async function lookup() {
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ application: RegistrationApplication }>('/registration/status', { method: 'POST', body: JSON.stringify(credentials) });
    application.value = result.application; editing.value = false;
    await loadOptions();
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '申请查询失败'; }
  finally { busy.value = false; }
}

function edit() {
  profile.value = registrationProfile(application.value); newPassword.value = ''; confirmNewPassword.value = ''; editing.value = true;
}

async function revise() {
  if (!application.value || busy.value || !canSubmitProfile.value) return;
  if (newPassword.value !== confirmNewPassword.value) { error.value = '两次输入的新密码不一致'; return; }
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ application: RegistrationApplication; message: string }>('/registration/revise', {
      method: 'POST', body: JSON.stringify({ ...credentials, expectedRevision: application.value.revision, profile: profile.value, newPassword: newPassword.value || undefined }),
    });
    if (newPassword.value) credentials.password = newPassword.value;
    application.value = result.application; editing.value = false; notice.value = result.message;
    newPassword.value = ''; confirmNewPassword.value = '';
  } catch (reason) { await loadOptions(); error.value = reason instanceof Error ? reason.message : '申请修改失败'; }
  finally { busy.value = false; }
}

onMounted(() => { void loadOrganizationDirectory(true); void loadOptions(); });
</script>

<template>
  <main class="registration-public">
    <header class="registration-top"><RouterLink to="/login" class="registration-brand"><IconFlag aria-hidden="true" /><span><strong>队务平台</strong><small>国旗护卫队管理平台</small></span></RouterLink><RouterLink class="secondary-button" to="/login">返回登录</RouterLink></header>
    <div class="registration-layout">
      <aside class="registration-intro">
        <p class="eyebrow">欢迎归队</p><h1>从一份申请，<br />加入共同的记录。</h1>
        <p>自行填写资料，申报目前的身份与职务。管理员核验通过后，你的队务账号就会生效。</p>
        <ol><li><strong>填写资料</strong><span>使用真实姓名和学号，设置自己的密码。</span></li><li><strong>核验身份</strong><span>管理员确认组别、职务与分队归属。</span></li><li><strong>登录使用</strong><span>审核通过后，使用学号登录平台。</span></li></ol>
        <p class="registration-help">已有导入或管理员创建的账号？请直接登录；忘记密码时联系管理员核验后重置。</p>
      </aside>
      <section class="panel registration-card" aria-label="队员注册">
        <nav class="section-tabs" aria-label="注册栏目">
          <button type="button" :aria-pressed="mode === 'apply'" :disabled="busy" @click="changeMode('apply')"><IconUserPlus :size="18" :stroke-width="1.7" aria-hidden="true" />申请注册</button>
          <button type="button" :aria-pressed="mode === 'lookup'" :disabled="busy" @click="changeMode('lookup')"><IconSearch :size="18" :stroke-width="1.7" aria-hidden="true" />查询／修改申请</button>
        </nav>
        <div v-if="error" class="alert error" role="alert">{{ error }}</div><div v-if="notice" class="alert success" role="status">{{ notice }}</div>
        <template v-if="mode === 'apply'">
          <h2>申请队员账号</h2><p class="registration-description">{{ options?.message || '正在获取注册信息…' }}</p>
          <p v-if="options?.semester" class="registration-semester">申请学期：{{ options.semester.name }}</p>
          <form @submit.prevent="submit">
            <fieldset class="registration-form-body" :disabled="busy || !options?.accepting">
              <label class="field-label"><span>学号（登录账号）</span><input v-model="credentials.studentNo" autocomplete="username" inputmode="numeric" pattern="[0-9]{6,30}" minlength="6" maxlength="30" required placeholder="6–30 位数字" /></label>
              <RegistrationProfileFields v-model="profile" :allowed-categories="options?.allowedCategories ?? []" />
              <div class="registration-passwords"><label class="field-label"><span>设置密码</span><input v-model="credentials.password" type="password" autocomplete="new-password" minlength="8" maxlength="72" required /></label><label class="field-label"><span>确认密码</span><input v-model="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="72" required /></label></div>
              <p class="registration-description">密码至少 8 位，包含字母和数字，不使用常见密码或完整学号。申报职务经审核后才会生效。</p>
              <button class="primary-button registration-submit" type="submit" :disabled="!canSubmitProfile">{{ busy ? '正在提交…' : '提交注册申请' }}</button>
            </fieldset>
          </form>
        </template>
        <form v-else-if="!application" @submit.prevent="lookup">
          <h2>查询注册进度</h2><p class="registration-description">输入申请时使用的学号和密码。审核退回后，可在这里修改资料并重新提交。</p>
          <fieldset class="registration-form-body" :disabled="busy">
            <label class="field-label"><span>申请学号</span><input v-model="credentials.studentNo" autocomplete="username" inputmode="numeric" pattern="[0-9]{6,30}" required /></label>
            <label class="field-label"><span>申请密码</span><input v-model="credentials.password" type="password" autocomplete="current-password" required maxlength="100" /></label>
            <p class="registration-description">忘记申请密码，请联系管理员核验后重置。查询凭据仅在当前页面临时使用。</p>
            <button class="primary-button registration-submit" type="submit">{{ busy ? '正在查询…' : '查询申请' }}</button>
          </fieldset>
        </form>
        <template v-else>
          <div class="registration-status-heading"><div><p class="eyebrow">申请进度</p><h2>{{ application.displayName }}</h2><p>学号 {{ application.studentNo }}</p></div><span class="registration-state" :class="application.status">{{ registrationStatusLabels[application.status] }}</span></div>
          <p v-if="application.status === 'PENDING'" class="registration-description">管理员正在核验资料。审核通过前，你可以在这里查询、补充资料。</p>
          <div v-if="application.reviewNote" class="registration-review-note"><strong>审核意见</strong><p>{{ application.reviewNote }}</p></div>
          <p v-if="application.mustChangePassword" class="registration-description">管理员已重置申请密码。可在修改申请时设置新密码；否则首次正式登录时必须改密。</p>
          <dl v-if="!editing" class="registration-details"><div><dt>{{ application.status === 'APPROVED' ? '确认身份' : '申报身份' }}</dt><dd>{{ registrationMemberLabels[(application.approvedProfile ?? application).memberType] }}</dd></div><div><dt>组别</dt><dd>{{ registrationDepartmentName((application.approvedProfile ?? application).primaryDepartmentId, (application.approvedProfile ?? application).dutyGroup) }}</dd></div><div><dt>职务</dt><dd>{{ (application.approvedProfile ?? application).positionCodes.map((code) => registrationPositionLabels[code]).join('、') || '普通队员' }}</dd></div><div v-if="application.approvedProfile?.squadronName"><dt>中队</dt><dd>{{ application.approvedProfile.squadronName }}</dd></div><div v-if="application.approvedProfile?.squadName"><dt>分队</dt><dd>{{ application.approvedProfile.squadName }}</dd></div><div v-if="application.approvedProfile?.captainSquadNames?.length"><dt>管理分队</dt><dd>{{ application.approvedProfile.captainSquadNames.join('、') }}</dd></div></dl>
          <form v-if="editing" @submit.prevent="revise"><fieldset class="registration-form-body" :disabled="busy || !options?.accepting"><RegistrationProfileFields v-model="profile" :allowed-categories="options?.allowedCategories ?? []" /><div class="registration-passwords"><label class="field-label"><span>新密码（不修改可留空）</span><input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" maxlength="72" /></label><label class="field-label"><span>确认新密码</span><input v-model="confirmNewPassword" type="password" autocomplete="new-password" maxlength="72" /></label></div><div class="registration-actions"><button class="secondary-button" type="button" @click="editing = false">取消修改</button><button class="primary-button" type="submit" :disabled="!canSubmitProfile">{{ busy ? '正在提交…' : '保存并提交审核' }}</button></div></fieldset></form>
          <div v-else class="registration-actions"><button class="secondary-button" type="button" :disabled="busy" @click="lookup">刷新进度</button><RouterLink v-if="application.status === 'APPROVED'" class="primary-button" to="/login">审核已通过，前往登录</RouterLink><button v-else class="primary-button" type="button" :disabled="busy || !options?.accepting" @click="edit">修改申请</button></div>
          <p v-if="!options?.accepting && application.status !== 'APPROVED'" class="registration-description">{{ options?.message }}</p>
        </template>
      </section>
    </div>
  </main>
</template>

<style scoped>
.registration-public { min-height: 100vh; padding: 30px clamp(18px, 5vw, 80px) 56px; background: var(--surface-muted, #f5f3ef); }
.registration-top { max-width: 1260px; margin: 0 auto 52px; display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.registration-brand { display: flex; align-items: center; gap: 12px; }
.registration-brand svg { width: 45px; height: 45px; object-fit: contain; }
.registration-brand span { display: grid; gap: 5px; }.registration-brand strong { font-size: 23px; }.registration-brand small { color: var(--muted); font-size: 11px; }
.registration-layout { max-width: 1260px; margin: auto; display: grid; grid-template-columns: .7fr 1.3fr; align-items: start; gap: clamp(28px, 5vw, 76px); }
.registration-intro { padding: 24px 0; }.registration-intro h1 { font-size: clamp(27px, 3vw, 42px); line-height: 1.5; letter-spacing: .02em; }.registration-intro > p { color: var(--muted); line-height: 1.9; font-size: 14px; }
.registration-intro ol { padding: 22px 0 12px 24px; }.registration-intro li { padding: 0 0 28px 10px; color: var(--red-700); }.registration-intro li strong { color: var(--ink); display: block; margin-bottom: 8px; }.registration-intro li span { color: var(--muted); line-height: 1.7; font-size: 13px; }
.registration-help { border-top: 1px solid var(--line); padding-top: 22px; }
.registration-card { padding: clamp(20px, 3vw, 36px); min-width: 0; }.registration-card h2 { font-size: 23px; margin-bottom: 12px; }
.registration-description { color: var(--muted); font-size: 13px; line-height: 1.9; }.registration-semester { display: inline-block; padding: 8px 12px; background: var(--navy-100); border-radius: 7px; font-size: 12px; }
.registration-form-body { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; gap: 20px; }.registration-form-body:disabled { opacity: .65; }.registration-form-body .field-label { margin: 0; }
.registration-passwords { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }.registration-submit { width: 100%; min-height: 46px; }
.registration-status-heading { display: flex; align-items: start; justify-content: space-between; gap: 12px; }.registration-status-heading p { font-size: 13px; color: var(--muted); }
.registration-state { border-radius: 30px; background: #fff1d8; color: #805419; padding: 7px 13px; white-space: nowrap; font-size: 13px; }.registration-state.APPROVED { color: #286b4e; background: #eaf6ee; }.registration-state.REJECTED { color: var(--red-700); background: var(--red-100); }
.registration-review-note { border-left: 3px solid var(--red-700); background: var(--red-100); padding: 15px; margin: 20px 0; font-size: 14px; }.registration-review-note p { margin: 8px 0 0; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.registration-details { margin: 24px 0; }.registration-details > div { display: flex; gap: 22px; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 14px; }.registration-details dt { color: var(--muted); min-width: 58px; }.registration-details dd { margin: 0; overflow-wrap: anywhere; }
.registration-actions { display: flex; justify-content: end; gap: 12px; flex-wrap: wrap; margin-top: 18px; }
@media (max-width: 850px) { .registration-layout { grid-template-columns: 1fr; max-width: 680px; }.registration-intro { padding: 0; }.registration-intro h1 { font-size: 29px; }.registration-intro ol, .registration-help { display: none; }.registration-top { margin-bottom: 30px; } }
@media (max-width: 560px) { .registration-passwords { grid-template-columns: 1fr; }.registration-top .secondary-button { min-height: 36px; padding: 0 12px; }.registration-brand small { font-size: 10px; }.registration-public { padding-top: 20px; } }
</style>
