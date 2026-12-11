<script setup lang="ts">
import { formatChineseDateTime } from '../date-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconCheck, IconKey, IconPalette, IconUser } from '@tabler/icons-vue';
import { api, appearance, currentUiTheme, updateUiThemePreference } from '../api';
import { colleges, collegeRequestLabels, type CollegeRequest } from '../colleges';
import type { UiTheme } from '../types';
import ColorModeSwitch from '../components/ColorModeSwitch.vue';
import MeasurementsFields from '../components/MeasurementsFields.vue';
import { measurementsForm, measurementsPayload, type Measurements } from '../personal-info';
interface Profile extends Measurements {
  username: string; displayName: string; studentNo: string | null; gradeLabel: string | null; orgUnit: string | null;
  college: string | null; collegeRevision: number; phone: string | null; email: string | null; requests: CollegeRequest[];
}
type ContactField = 'phone' | 'email';
type ProfileSection = ContactField | 'measurements' | 'college';

const profile = ref<Profile | null>(null);
const selectedTab = ref('profile');
const selectedTheme = computed<UiTheme>(currentUiTheme);
const savingTheme = computed(() => appearance.saving);
const saving = ref<ProfileSection | null>(null);
const busy = computed(() => saving.value !== null);
const loading = ref(true);
const notice = ref('');
const error = ref('');
const contacts = reactive({ phone: '', email: '' });
const contactFields = [
  { key: 'phone', label: '手机号', type: 'tel', maxlength: 30, placeholder: '填写常用手机号' },
  { key: 'email', label: '邮箱', type: 'email', maxlength: 120, placeholder: '填写常用邮箱' },
] as const;
const fieldFeedback = reactive({
  phone: { saved: false, error: '' },
  email: { saved: false, error: '' },
  college: { saved: false, error: '' },
});
const measurements = reactive(measurementsForm());
const selectedCollege = ref('');
const tabs = [{ id: 'profile', label: '个人资料', icon: IconUser }, { id: 'appearance', label: '外观偏好', icon: IconPalette }, { id: 'security', label: '账号安全', icon: IconKey }];
const themes: Array<{ id: UiTheme; name: string; description: string }> = [
  { id: 'crimson-documentary', name: '赤旗纪实', description: '赤红与暖铜' },
  { id: 'dawn-formation', name: '晨曦方阵', description: '藏蓝与雾青' },
  { id: 'minimal', name: '极简', description: '中性灰与青绿 · 专注内容' },
];
async function refreshProfile(section?: ProfileSection) {
  const current = await api<Profile>('/profile');
  const previous = profile.value;
  for (const { key } of contactFields) {
    if (section === key || !previous || !contactChanged(key)) contacts[key] = current[key] ?? '';
  }
  const previousMeasurements = measurementsForm(previous ?? undefined);
  const currentMeasurements = measurementsForm(current);
  for (const key of Object.keys(currentMeasurements) as Array<keyof typeof measurements>) {
    if (section === 'measurements' || measurements[key] === previousMeasurements[key]) {
      Object.assign(measurements, { [key]: currentMeasurements[key] });
    }
  }
  profile.value = current;
  selectedCollege.value = current.college ?? '';
}

async function load() {
  try { await refreshProfile(); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '个人资料读取失败'; }
  finally { loading.value = false; }
}

function contactChanged(field: ContactField) {
  return contacts[field].trim() !== (profile.value?.[field] ?? '');
}

function contactStatus(field: ContactField) {
  if (saving.value === field) return '正在保存…';
  if (fieldFeedback[field].error) return fieldFeedback[field].error;
  if (contactChanged(field)) return '修改未保存';
  return fieldFeedback[field].saved ? '已保存' : '';
}

async function saveContact(field: ContactField) {
  if (!contactChanged(field)) return;
  await perform(field, { [field]: contacts[field].trim() || null });
}

async function saveMeasurements() {
  if (!profile.value) return;
  const body = Object.fromEntries(Object.entries(measurementsPayload(measurements))
    .filter(([key, value]) => value !== (profile.value?.[key as keyof Measurements] ?? null)));
  if (!Object.keys(body).length) { notice.value = '基础信息没有变化'; return; }
  await perform('measurements', body);
}

async function perform(section: ProfileSection, body: Record<string, unknown>) {
  if (busy.value || !profile.value) return;
  saving.value = section;
  error.value = ''; notice.value = '';
  const feedback = section === 'measurements' ? null : fieldFeedback[section];
  if (feedback) {
    feedback.error = '';
    feedback.saved = false;
  }
  let persisted = false;
  try {
    const result = await api<{ message: string }>('/profile', { method: 'PATCH', body: JSON.stringify(body) });
    persisted = true;
    await refreshProfile(section);
    if (feedback) feedback.saved = true;
    else notice.value = result.message;
  } catch (reason) {
    if (section === 'college') {
      selectedCollege.value = profile.value.college ?? '';
      if (reason instanceof Error && 'status' in reason && reason.status === 409) {
        // The next selection needs the current revision after a concurrent update.
        await refreshProfile('college').catch(() => {});
      }
    }
    const message = persisted ? '资料已保存，读取最新值失败。请刷新页面后核对。'
      : reason instanceof Error ? reason.message : '保存失败，请重试';
    if (feedback) feedback.error = message;
    else error.value = message;
  } finally { saving.value = null; }
}

async function changeCollege(college: string) {
  if (!profile.value || busy.value || college === profile.value.college || !colleges.includes(college)) return;
  selectedCollege.value = college;
  await perform('college', { college, expectedRevision: profile.value.collegeRevision });
}

async function chooseTheme(theme: UiTheme) {
  if (savingTheme.value || selectedTheme.value === theme) return;
  error.value = ''; notice.value = '';
  try { notice.value = (await updateUiThemePreference(theme)).message; }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '外观保存失败'; }
}
onMounted(load);
</script>

<template>
  <section class="page-heading-row"><div><p class="eyebrow">个人设置</p><h2>管理你的资料与偏好</h2><p>完善联系方式、身份与尺寸资料，自行修改书院，或调整外观和账号安全设置。</p></div></section>
  <div v-if="notice" class="alert success" role="status">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button @click="error = ''">×</button></div>
  <nav class="section-tabs section-tabs-three-columns" aria-label="个人设置栏目">
    <button v-for="tab in tabs" :key="tab.id" type="button" :aria-current="selectedTab === tab.id ? 'page' : undefined" @click="selectedTab = tab.id">
      <component :is="tab.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />{{ tab.label }}
    </button>
  </nav>
  <div v-if="loading" class="loading-panel">正在读取个人资料…</div>
  <section v-else-if="selectedTab === 'profile' && profile" class="personal-content">
    <article class="panel personal-panel">
      <div class="panel-heading"><div><p class="eyebrow">个人资料</p><h3>{{ profile.displayName }}</h3></div><span class="muted">{{ profile.orgUnit || '尚未分组' }}</span></div>
      <dl class="identity-summary"><div><dt>登录账号</dt><dd>{{ profile.username }}</dd></div><div><dt>学号</dt><dd>{{ profile.studentNo || '未填写' }}</dd></div><div><dt>年级</dt><dd>{{ profile.gradeLabel || '未填写' }}</dd></div><div><dt>当前书院</dt><dd>{{ profile.college || '未填写' }}</dd></div></dl>
      <p class="muted profile-note">姓名、学号、年级、在队身份和职务等信息，请联系主席团核验修改。</p>
      <h4>联系方式</h4>
      <div class="form-columns">
        <form v-for="field in contactFields" :key="field.key" class="field-label contact-field" @submit.prevent="saveContact(field.key)">
          <label :for="`account-${field.key}`">{{ field.label }} <small>选填</small></label>
          <div class="contact-input">
            <input
              :id="`account-${field.key}`"
              v-model="contacts[field.key]"
              :type="field.type"
              :autocomplete="field.type"
              :maxlength="field.maxlength"
              :placeholder="field.placeholder"
              :disabled="saving === field.key"
              :aria-describedby="`account-${field.key}-status`"
              @input="fieldFeedback[field.key] = { saved: false, error: '' }"
            />
            <button class="primary-button" type="submit" :aria-label="`保存${field.label}`" :disabled="busy || !contactChanged(field.key)">保存</button>
          </div>
          <p :id="`account-${field.key}-status`" class="field-save-note"
            :class="{ 'save-error': fieldFeedback[field.key].error, 'save-pending': contactChanged(field.key), 'save-done': fieldFeedback[field.key].saved }"
            :role="fieldFeedback[field.key].error ? 'alert' : 'status'">
            {{ contactStatus(field.key) }}
          </p>
        </form>
      </div>
    </article>
    <article class="panel personal-panel" data-tutorial="personal-measurements">
      <div class="panel-heading"><div><p class="eyebrow">个人信息统计</p><h3>基础信息（选填）</h3></div></div>
      <p class="muted profile-note">全部选填，可随时补充、修改或清空。保存后立即生效，无需审批，供主席团统计与服装准备使用。鞋码统一使用欧码。</p>
      <form @submit.prevent="saveMeasurements"><fieldset :disabled="busy" class="observer-fieldset"><MeasurementsFields :values="measurements" /><button class="primary-button" type="submit" :disabled="busy">{{ busy ? '保存中…' : '保存基础信息' }}</button></fieldset></form>
    </article>
    <article class="panel personal-panel">
      <div class="panel-heading"><div><p class="eyebrow">书院归属</p><h3>修改书院</h3></div></div>
      <p class="muted profile-note">选中书院后自动保存并立即生效，无需审批。未封账学期按新书院的满志愿时长与系数计算，已封账结果保留。</p>
      <div class="form-columns">
        <div class="field-label">
          <label for="account-college">书院</label>
          <select id="account-college" :value="selectedCollege" :disabled="busy"
            aria-describedby="account-college-status" @change="changeCollege(($event.target as HTMLSelectElement).value)">
            <option value="" disabled>请选择书院</option>
            <option v-if="profile.college && !colleges.includes(profile.college)" :value="profile.college" disabled>{{ profile.college }}</option>
            <option v-for="college in colleges" :key="college" :value="college">{{ college }}</option>
          </select>
          <p id="account-college-status" class="field-save-note"
            :class="{ 'save-error': fieldFeedback.college.error, 'save-done': fieldFeedback.college.saved }"
            :role="fieldFeedback.college.error ? 'alert' : 'status'">
            {{ saving === 'college' ? '正在保存…' : fieldFeedback.college.error || (fieldFeedback.college.saved ? '书院已保存' : '') }}
          </p>
        </div>
      </div>
      <details v-if="profile.requests.length" class="request-history"><summary>历史申请记录（只读）</summary><div v-for="request in profile.requests" :key="request.id"><strong>{{ request.requestedCollege }} · {{ collegeRequestLabels[request.status] }}</strong><p>{{ request.reviewNote || formatChineseDateTime(request.createdAt) }}</p></div></details>
    </article>
  </section>
  <section v-else-if="selectedTab === 'appearance'" class="panel personal-panel">
    <div class="panel-heading"><div><p class="eyebrow">个人偏好</p><h3>外观</h3></div></div>
    <div class="appearance-row"><div><strong>日夜模式</strong><p class="muted">自动按日出日落切换，跟随系统响应设备外观。所选模式随账号保存。</p></div><ColorModeSwitch show-details /></div>
    <div class="appearance-row theme-settings-row"><div><strong>界面皮肤</strong><p class="muted">切换皮肤保留当前日夜模式，登录其他设备后仍会使用。</p></div>
      <div class="compact-themes"><button v-for="theme in themes" :key="theme.id" type="button" :aria-pressed="selectedTheme === theme.id" :disabled="savingTheme" @click="chooseTheme(theme.id)">
        <span class="theme-palette" :class="`theme-palette-${theme.id}`" aria-hidden="true"><i></i><i></i><i></i></span><span><strong>{{ theme.name }}</strong><small>{{ theme.description }}</small></span><IconCheck v-if="selectedTheme === theme.id" :size="17" aria-label="当前使用" />
      </button></div>
    </div>
  </section>
  <section v-else-if="selectedTab === 'security'" class="panel personal-panel"><div class="panel-heading"><div><p class="eyebrow">账号</p><h3>安全设置</h3></div></div><div class="appearance-row"><div><strong>登录密码</strong><p class="muted">使用独立密码，保护你的账号。</p></div><RouterLink class="secondary-button" to="/change-password">修改密码</RouterLink></div></section>
</template>

<style scoped>
.personal-content { display:grid;gap:20px; }.personal-panel { padding:26px;max-width:1120px; }
.identity-summary { display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px; }.identity-summary dt { font-size:12px;color:var(--muted); }.identity-summary dd { margin:7px 0 0;font-size:15px;overflow-wrap:anywhere; }
.profile-note { font-size:13px;line-height:1.8;margin-bottom:22px; }.personal-panel h4 { margin-bottom:18px; }
.personal-panel .field-label > label { color: var(--muted); }
.contact-field { min-width: 0; align-content: start; }
.contact-input { position: relative; min-width: 0; }
.contact-input input { min-height: 46px; padding-inline-end: 78px; }
.contact-input .primary-button {
  position: absolute;
  inset-block: 5px;
  inset-inline-end: 5px;
  width: 64px;
  min-height: 0;
  padding: 0 6px;
  box-shadow: none;
}
.contact-input .primary-button:hover { transform: none; }
.contact-input .primary-button:disabled {
  background: var(--line);
  color: var(--muted);
  opacity: 1;
  filter: grayscale(1);
  cursor: default;
}
.field-save-note { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.field-save-note:empty { display: none; }
.field-save-note.save-pending { color: var(--warning-copy, #8c6325); }
.field-save-note.save-done { color: var(--success-copy, #216f52); }
.field-save-note.save-error { color: var(--danger-copy, #a52332); }
.personal-panel .measurements-fields + button { margin-top: 20px; }
.appearance-row { display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap; }.appearance-row p { font-size:13px;margin-bottom:0; }
.compact-themes { display:flex;flex-wrap:wrap;gap:10px; }.compact-themes button { display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:7px;background:var(--paper);color:inherit;cursor:pointer;font-size:13px;min-height:54px; }.compact-themes button[aria-pressed=true] { border-color:var(--red-700);color:var(--red-700); }.compact-themes img { width:48px;height:30px;object-fit:cover;border-radius:3px; }
.request-history { margin-top:24px;font-size:13px; }.request-history summary { cursor:pointer; }.request-history > div { padding:12px 0;border-bottom:1px solid var(--line); }.request-history p { color:var(--muted);margin-bottom:0; }small { color:var(--muted);font-weight:400; }
@media(max-width:600px) { .identity-summary { grid-template-columns:repeat(2,minmax(0,1fr)); }.personal-panel { padding:20px; }.compact-themes { width:100%; }.compact-themes button { flex:1;white-space:nowrap; } }
</style>
