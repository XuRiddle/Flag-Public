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
const profile = ref<Profile | null>(null);
const selectedTab = ref('profile');
const selectedTheme = computed<UiTheme>(currentUiTheme);
const savingTheme = computed(() => appearance.saving);
const busy = ref(false);
const loading = ref(true);
const notice = ref('');
const error = ref('');
const contacts = reactive({ phone: '', email: '' });
const measurements = reactive(measurementsForm());
const collegeForm = reactive({ college: '' });
const tabs = [{ id: 'profile', label: '个人资料', icon: IconUser }, { id: 'appearance', label: '外观偏好', icon: IconPalette }, { id: 'security', label: '账号安全', icon: IconKey }];
const themes: Array<{ id: UiTheme; name: string; description: string }> = [
  { id: 'crimson-documentary', name: '赤旗纪实', description: '赤红与暖铜' },
  { id: 'dawn-formation', name: '晨曦方阵', description: '藏蓝与雾青' },
  { id: 'minimal', name: '极简', description: '中性灰与青绿 · 专注内容' },
];
async function load() {
  try {
    profile.value = await api<Profile>('/profile');
    Object.assign(contacts, { phone: profile.value.phone ?? '', email: profile.value.email ?? '' });
    Object.assign(measurements, measurementsForm(profile.value));
    collegeForm.college = profile.value.college ?? '';
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '个人资料读取失败'; }
  finally { loading.value = false; }
}
async function saveContacts() {
  if (!profile.value) return;
  const body: Record<string, string | null> = {};
  for (const key of ['phone', 'email'] as const) if (contacts[key].trim() !== (profile.value[key] ?? '')) body[key] = contacts[key].trim() || null;
  if (!Object.keys(body).length) { notice.value = '联系方式没有变化'; return; }
  await perform('/profile', 'PATCH', body);
}
async function saveMeasurements() {
  if (!profile.value) return;
  const body = Object.fromEntries(Object.entries(measurementsPayload(measurements))
    .filter(([key, value]) => value !== (profile.value?.[key as keyof Measurements] ?? null)));
  if (!Object.keys(body).length) { notice.value = '基础信息没有变化'; return; }
  await perform('/profile', 'PATCH', body);
}
async function perform(path: string, method: string, body?: unknown) {
  if (busy.value) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string }>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    notice.value = result.message; await load();
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '保存失败'; }
  finally { busy.value = false; }
}
async function changeCollege() {
  if (profile.value) await perform('/profile', 'PATCH', { ...collegeForm, expectedRevision: profile.value.collegeRevision });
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
  <nav class="personal-tabs" aria-label="个人设置栏目"><button v-for="tab in tabs" :key="tab.id" type="button" :aria-current="selectedTab === tab.id ? 'page' : undefined" :class="{ active: selectedTab === tab.id }" @click="selectedTab = tab.id"><component :is="tab.icon" :size="18" />{{ tab.label }}</button></nav>
  <div v-if="loading" class="loading-panel">正在读取个人资料…</div>
  <section v-else-if="selectedTab === 'profile' && profile" class="personal-content">
    <article class="panel personal-panel">
      <div class="panel-heading"><div><p class="eyebrow">个人资料</p><h3>{{ profile.displayName }}</h3></div><span class="muted">{{ profile.orgUnit || '尚未分组' }}</span></div>
      <dl class="identity-summary"><div><dt>登录账号</dt><dd>{{ profile.username }}</dd></div><div><dt>学号</dt><dd>{{ profile.studentNo || '未填写' }}</dd></div><div><dt>年级</dt><dd>{{ profile.gradeLabel || '未填写' }}</dd></div><div><dt>当前书院</dt><dd>{{ profile.college || '未填写' }}</dd></div></dl>
      <p class="muted profile-note">姓名、学号、年级、在队身份和职务等信息，请联系主席团核验修改。</p>
      <form @submit.prevent="saveContacts"><fieldset :disabled="busy" class="observer-fieldset"><h4>联系方式</h4><div class="form-columns"><label class="field-label"><span>手机号 <small>选填</small></span><input v-model="contacts.phone" type="tel" autocomplete="tel" maxlength="30" placeholder="填写常用手机号" /></label><label class="field-label"><span>邮箱 <small>选填</small></span><input v-model="contacts.email" type="email" autocomplete="email" maxlength="120" placeholder="填写常用邮箱" /></label></div><button class="primary-button" type="submit" :disabled="busy">保存联系方式</button></fieldset></form>
    </article>
    <article class="panel personal-panel" data-tutorial="personal-measurements">
      <div class="panel-heading"><div><p class="eyebrow">个人信息统计</p><h3>基础信息（选填）</h3></div></div>
      <p class="muted profile-note">全部选填，可随时补充、修改或清空。保存后立即生效，无需审批，供主席团统计与服装准备使用。鞋码统一使用欧码。</p>
      <form @submit.prevent="saveMeasurements"><fieldset :disabled="busy" class="observer-fieldset"><MeasurementsFields :values="measurements" /><button class="primary-button" type="submit" :disabled="busy">{{ busy ? '保存中…' : '保存基础信息' }}</button></fieldset></form>
    </article>
    <article class="panel personal-panel">
      <div class="panel-heading"><div><p class="eyebrow">书院归属</p><h3>修改书院</h3></div></div>
      <p class="muted profile-note">本人保存后立即生效，无需审批。未封账学期按新书院的满志愿时长与系数计算，已封账结果保留。</p>
      <form @submit.prevent="changeCollege"><fieldset :disabled="busy" class="observer-fieldset"><div class="form-columns"><label class="field-label"><span>书院</span><select v-model="collegeForm.college" required><option value="" disabled>请选择书院</option><option v-for="college in colleges" :key="college">{{ college }}</option></select></label></div><button class="primary-button" :disabled="busy || collegeForm.college === profile.college">保存书院</button></fieldset></form>
      <details v-if="profile.requests.length" class="request-history"><summary>历史申请记录（只读）</summary><div v-for="request in profile.requests" :key="request.id"><strong>{{ request.requestedCollege }} · {{ collegeRequestLabels[request.status] }}</strong><p>{{ request.reviewNote || formatChineseDateTime(request.createdAt) }}</p></div></details>
    </article>
  </section>
  <section v-else-if="selectedTab === 'appearance'" class="panel personal-panel">
    <div class="panel-heading"><div><p class="eyebrow">个人偏好</p><h3>外观</h3></div></div>
    <div class="appearance-row"><div><strong>日夜模式</strong><p class="muted">太阳为白昼，月亮为暗夜；三种皮肤均支持，随账号保存。</p></div><ColorModeSwitch /></div>
    <div class="appearance-row theme-settings-row"><div><strong>界面皮肤</strong><p class="muted">切换皮肤保留当前日夜模式，登录其他设备后仍会使用。</p></div>
      <div class="compact-themes"><button v-for="theme in themes" :key="theme.id" type="button" :aria-pressed="selectedTheme === theme.id" :disabled="savingTheme" @click="chooseTheme(theme.id)">
        <span class="theme-palette" :class="`theme-palette-${theme.id}`" aria-hidden="true"><i></i><i></i><i></i></span><span><strong>{{ theme.name }}</strong><small>{{ theme.description }}</small></span><IconCheck v-if="selectedTheme === theme.id" :size="17" aria-label="当前使用" />
      </button></div>
    </div>
  </section>
  <section v-else-if="selectedTab === 'security'" class="panel personal-panel"><div class="panel-heading"><div><p class="eyebrow">账号</p><h3>安全设置</h3></div></div><div class="appearance-row"><div><strong>登录密码</strong><p class="muted">使用独立密码，保护你的账号。</p></div><RouterLink class="secondary-button" to="/change-password">修改密码</RouterLink></div></section>
</template>

<style scoped>
.personal-tabs { display:flex;flex-wrap:wrap;gap:8px;margin-bottom:20px;border-bottom:1px solid var(--line);padding-bottom:12px; }
.personal-tabs button { display:flex;align-items:center;gap:8px;padding:11px 18px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--muted);cursor:pointer; }
.personal-tabs button.active { background:var(--paper);color:var(--red-700);border-color:var(--line);font-weight:700; }
.personal-content { display:grid;gap:20px; }.personal-panel { padding:26px;max-width:1120px; }
.identity-summary { display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px; }.identity-summary dt { font-size:12px;color:var(--muted); }.identity-summary dd { margin:7px 0 0;font-size:15px;overflow-wrap:anywhere; }
.profile-note { font-size:13px;line-height:1.8;margin-bottom:22px; }.personal-panel h4 { margin-bottom:18px; }
.personal-panel .measurements-fields + button { margin-top: 20px; }
.appearance-row { display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap; }.appearance-row p { font-size:13px;margin-bottom:0; }
.compact-themes { display:flex;flex-wrap:wrap;gap:10px; }.compact-themes button { display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:7px;background:var(--paper);color:inherit;cursor:pointer;font-size:13px;min-height:54px; }.compact-themes button[aria-pressed=true] { border-color:var(--red-700);color:var(--red-700); }.compact-themes img { width:48px;height:30px;object-fit:cover;border-radius:3px; }
.request-history { margin-top:24px;font-size:13px; }.request-history summary { cursor:pointer; }.request-history > div { padding:12px 0;border-bottom:1px solid var(--line); }.request-history p { color:var(--muted);margin-bottom:0; }small { color:var(--muted);font-weight:400; }
@media(max-width:600px) { .identity-summary { grid-template-columns:repeat(2,minmax(0,1fr)); }.personal-panel { padding:20px; }.compact-themes { width:100%; }.compact-themes button { flex:1;white-space:nowrap; } }
</style>
