<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { formatChineseDateTime } from '../date-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconCheck, IconKey, IconPalette, IconUser } from '@tabler/icons-vue';
import { api, appearance, currentUiTheme, fontSizeOptions, updateAppearancePreference } from '../api';
import { colleges, collegeRequestLabels, type CollegeRequest } from '../colleges';
import type { UiFontSize, UiTheme } from '../types';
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
const themes: Array<{ id: UiTheme; name: string }> = [
  { id: 'crimson-documentary', name: '赤旗纪实' },
  { id: 'dawn-formation', name: '晨曦方阵' },
  { id: 'minimal', name: '极简' },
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

async function chooseAppearance(preference: { uiTheme: UiTheme } | { uiFontSize: UiFontSize }) {
  if (appearance.saving || ('uiTheme' in preference && selectedTheme.value === preference.uiTheme)) return;
  error.value = ''; notice.value = '';
  try { await updateAppearancePreference(preference); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '外观保存失败'; }
}
onMounted(load);
</script>

<template>
  <PageHeading eyebrow="我的账号" title="个人设置" />
  <nav class="section-tabs section-tabs-three-columns" aria-label="个人设置栏目">
    <button v-for="tab in tabs" :key="tab.id" type="button" :aria-current="selectedTab === tab.id ? 'page' : undefined" @click="selectedTab = tab.id">
      <component :is="tab.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />{{ tab.label }}
    </button>
  </nav>
  <div v-if="notice" class="alert success" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" aria-label="关闭错误提示" @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在读取个人资料…</div>
  <section v-else-if="selectedTab === 'profile' && profile" class="personal-content">
    <article class="panel personal-panel">
      <div class="panel-heading"><h3>{{ profile.displayName }}</h3><span class="muted">身份信息有误请联系主席团</span></div>
      <dl class="identity-summary">
        <div><dt>登录账号</dt><dd>{{ profile.username }}</dd></div>
        <div><dt>学号</dt><dd>{{ profile.studentNo || '未填写' }}</dd></div>
        <div><dt>年级</dt><dd>{{ profile.gradeLabel || '未填写' }}</dd></div>
        <div><dt>组别</dt><dd>{{ profile.orgUnit || '尚未分组' }}</dd></div>
      </dl>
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
      <div class="form-columns college-row">
        <div class="field-label">
          <label for="account-college">书院 <small>自动保存</small></label>
          <select id="account-college" :value="selectedCollege" :disabled="busy"
            aria-describedby="account-college-hint account-college-status" @change="changeCollege(($event.target as HTMLSelectElement).value)">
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
        <p id="account-college-hint" class="muted">未封账学期按新书院的满志愿时长和系数计算，已封账结果保留。</p>
      </div>
      <details v-if="profile.requests.length" class="request-history"><summary>历史申请记录（只读）</summary><div v-for="request in profile.requests" :key="request.id"><strong>{{ request.requestedCollege }} · {{ collegeRequestLabels[request.status] }}</strong><p>{{ request.reviewNote || formatChineseDateTime(request.createdAt) }}</p></div></details>
    </article>
    <article class="panel personal-panel" data-tutorial="personal-measurements">
      <div class="panel-heading"><h3>基础信息（选填）</h3><span class="muted">供主席团统计与服装准备使用</span></div>
      <form @submit.prevent="saveMeasurements">
        <fieldset :disabled="busy" class="observer-fieldset">
          <MeasurementsFields :values="measurements" />
          <button class="primary-button" type="submit" :disabled="busy">{{ busy ? '保存中…' : '保存基础信息' }}</button>
        </fieldset>
      </form>
    </article>
  </section>
  <section v-else-if="selectedTab === 'appearance'" class="panel personal-panel">
    <div class="appearance-row">
      <div><h3>日夜模式</h3><p class="muted">自动模式按日出、日落切换</p></div>
      <ColorModeSwitch show-details />
    </div>
    <div class="theme-settings-row appearance-row">
      <h3 id="font-size-title">字体大小</h3>
      <div class="font-size-picker" role="radiogroup" aria-labelledby="font-size-title" :aria-busy="appearance.saving">
        <label v-for="(option, index) in fontSizeOptions" :key="option.value">
          <input type="radio" name="ui-font-size" :value="option.value"
            :checked="appearance.fontSize === option.value"
            :disabled="appearance.saving && appearance.fontSize !== option.value"
            @change="chooseAppearance({ uiFontSize: option.value })" />
          <span :style="{ '--size-index': index }">{{ option.label }}</span>
        </label>
      </div>
    </div>
    <div class="theme-settings-row">
      <h3>界面皮肤</h3>
      <div class="compact-themes">
        <button v-for="theme in themes" :key="theme.id" type="button" :aria-pressed="selectedTheme === theme.id" :disabled="appearance.saving" @click="chooseAppearance({ uiTheme: theme.id })">
          <span class="theme-palette" :class="`theme-palette-${theme.id}`" aria-hidden="true"><i></i><i></i><i></i></span>
          <span><strong>{{ theme.name }}</strong></span>
          <IconCheck v-if="selectedTheme === theme.id" :size="18" aria-label="当前使用" />
        </button>
      </div>
    </div>
  </section>
  <section v-else-if="selectedTab === 'security'" class="panel personal-panel appearance-row">
    <h3>登录密码</h3>
    <RouterLink class="secondary-button" to="/change-password">修改密码</RouterLink>
  </section>
</template>

<style scoped>
.personal-content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.personal-panel { min-width: 0; }
.personal-panel h3 { margin: 0; }
.personal-panel .muted { font-size: 13px; line-height: 1.6; }
.identity-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  margin: 0 0 20px;
  padding: 14px 16px;
  border-radius: var(--control-radius);
  background: var(--surface-raised, var(--navy-100));
}
.identity-summary dt { font-size: 13px; color: var(--muted); }
.identity-summary dd { margin: 5px 0 0; font-size: 15px; color: var(--ink); overflow-wrap: anywhere; }
.personal-panel .field-label { min-width: 0; align-content: start; }
.personal-panel .field-label > label small { margin-left: 4px; color: var(--muted); font-size: 12px; font-weight: 400; }
.personal-panel :deep(.measurements-fields .field-label small) { display: none; }
.personal-panel :deep(.measurements-group) { font-size: 15px; color: var(--ink); }
.contact-input { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.contact-input input { min-width: 0; }
.college-row { align-items: center; }
.college-row .field-label, #account-college-hint { margin: 0; }
.field-save-note { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.field-save-note:empty { display: none; }
.field-save-note.save-pending { color: var(--warning-copy, #8c6325); }
.field-save-note.save-done { color: var(--success-copy, #216f52); }
.field-save-note.save-error { color: var(--danger-copy, #a52332); }
.personal-panel .measurements-fields + button { margin-top: 20px; }
.appearance-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.appearance-row p { margin: 6px 0 0; }
.theme-settings-row { margin-top: 20px; padding-top: 20px; }
.font-size-picker {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  width: min(100%, 400px);
  padding: 3px;
  border: 1px solid var(--control-border);
  border-radius: 999px;
  background: var(--navy-100);
}
.font-size-picker label { position: relative; display: grid; cursor: pointer; }
.font-size-picker input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: inherit; }
.font-size-picker span {
  display: grid;
  place-items: center;
  min-height: 36px;
  border-radius: 999px;
  color: var(--muted);
  font-size: calc(12px + var(--size-index) * 1.5px);
}
.font-size-picker label:hover span { color: var(--ink); }
.font-size-picker input:checked + span {
  color: var(--accent-text);
  background: var(--surface);
  font-weight: 600;
  box-shadow: 0 1px 4px rgb(0 0 0 / .15);
}
.font-size-picker input:focus-visible + span { outline: 2px solid var(--accent-text); outline-offset: -2px; }
.compact-themes { gap: 12px; }
.compact-themes button {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
}
.compact-themes button:hover:not(:disabled) { border-color: var(--control-border); }
.compact-themes button[aria-pressed='true'] { background: var(--action-tint); border-color: var(--navy-900); color: var(--navy-900); }
.request-history { margin-top: 16px; font-size: 13px; }
.request-history summary { cursor: pointer; }
.request-history > div { padding: 12px 0; border-bottom: 1px solid var(--line); }
.request-history p { color: var(--muted); margin-bottom: 0; }
@media (max-width: 680px) {
  .font-size-picker { width: 100%; }
  .font-size-picker span { min-height: 44px; }
  .identity-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .college-row { row-gap: 8px; }
}
</style>
