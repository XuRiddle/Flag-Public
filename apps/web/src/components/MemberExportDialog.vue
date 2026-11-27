<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { api, authToken, downloadUrl } from '../api';

interface ExportField { key: string; label: string; group: string }
interface Scope { id: string; name: string; status: 'ACTIVE' | 'ARCHIVED' | 'SEALED' }
interface ExportOptions {
  fields: ExportField[];
  semester: { id: string; name: string } | null;
  squadrons: Scope[];
  squads: Scope[];
  groups: Scope[];
}
interface Preview { count: number; scopeName: string; completeness: Record<string, number>; sample: Record<string, string | number | null>[] }
const emit = defineEmits<{ (event: 'close'): void }>();
const options = ref<ExportOptions | null>(null);
const preview = ref<Preview | null>(null);
const loading = ref(true);
const previewing = ref(false);
const downloading = ref(false);
const error = ref('');
const closeButton = ref<HTMLButtonElement | null>(null);
const previousFocus = document.activeElement as HTMLElement | null;
const form = reactive({
  fields: ['displayName', 'studentNo', 'gender', 'phone', 'heightCm', 'weightKg', 'clothingSize', 'trouserSize', 'shoeSize', 'headCircumferenceCm'],
  scopeType: 'ALL', scopeId: '', accountStatus: 'ACTIVE',
});
const groups = computed(() => [...new Set(options.value?.fields.map((field) => field.group) ?? [])]);
const selectedFields = computed(() => form.fields.map((key) => options.value?.fields.find((field) => field.key === key)).filter((field): field is ExportField => Boolean(field)));
const scopes = computed(() => form.scopeType === 'SQUADRON' ? options.value?.squadrons ?? []
  : form.scopeType === 'SQUAD' ? options.value?.squads ?? [] : options.value?.groups ?? []);
const validSelection = computed(() => form.fields.length > 0 && (form.scopeType === 'ALL' || scopes.value.some((scope) => scope.id === form.scopeId)));
let timer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;
let disposed = false;
const payload = () => ({ fields: [...form.fields], scopeType: form.scopeType,
  ...(form.scopeType === 'ALL' ? {} : { scopeId: form.scopeId }), accountStatus: form.accountStatus });

async function load() {
  loading.value = true; error.value = '';
  try { options.value = await api<ExportOptions>('/reports/members/options'); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '导出选项读取失败'; }
  finally { loading.value = false; }
  if (options.value && !disposed) await loadPreview();
}
async function loadPreview() {
  const current = ++revision;
  preview.value = null;
  if (!validSelection.value || !options.value) { previewing.value = false; return; }
  previewing.value = true; error.value = '';
  try {
    const result = await api<Preview>('/reports/members/preview', { method: 'POST', body: JSON.stringify(payload()) });
    if (current === revision && !disposed) preview.value = result;
  } catch (reason) {
    if (current === revision && !disposed) error.value = reason instanceof Error ? reason.message : '人员范围读取失败';
  } finally { if (current === revision && !disposed) previewing.value = false; }
}
function setGroup(group: string, selected: boolean) {
  const keys = options.value?.fields.filter((field) => field.group === group).map((field) => field.key) ?? [];
  form.fields = selected ? [...new Set([...form.fields, ...keys])] : form.fields.filter((key) => !keys.includes(key));
}
function groupSelected(group: string) {
  return options.value?.fields.filter((field) => field.group === group).every((field) => form.fields.includes(field.key)) ?? false;
}
async function download() {
  if (!validSelection.value || !preview.value || downloading.value) return;
  downloading.value = true; error.value = '';
  try {
    const response = await fetch(downloadUrl('/reports/members/export'), {
      method: 'POST', headers: { Authorization: `Bearer ${authToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null) as { message?: string | string[] } | null;
      throw new Error(Array.isArray(failure?.message) ? failure.message.join('；') : failure?.message ?? 'Excel 导出失败，请重试');
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    anchor.href = url;
    anchor.download = `人员信息-${preview.value.scopeName}-${date}.xlsx`.replace(/[\\/:*?"<>|]/g, '-');
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : 'Excel 导出失败'; }
  finally { downloading.value = false; }
}
watch(() => form.scopeType, () => { form.scopeId = ''; });
watch(() => [form.scopeType, form.scopeId, form.accountStatus, form.fields.join(',')], () => {
  clearTimeout(timer); ++revision; preview.value = null;
  if (!options.value) return;
  previewing.value = validSelection.value;
  timer = setTimeout(loadPreview, 250);
});
function close() { if (!downloading.value) emit('close'); }
function trapFocus(event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  const dialog = event.currentTarget as HTMLElement;
  const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}
onMounted(async () => { await nextTick(); closeButton.value?.focus(); await load(); });
onUnmounted(() => { disposed = true; ++revision; clearTimeout(timer); previousFocus?.focus(); });
</script>

<template>
  <div class="modal-backdrop" @click.self="close" @keydown.esc.prevent="close">
    <section class="modal-card wide member-export-dialog" role="dialog" aria-modal="true" aria-labelledby="member-export-title" @keydown="trapFocus">
      <div class="modal-heading"><div><p class="eyebrow">人员信息统计</p><h3 id="member-export-title">导出人员信息 Excel</h3><p class="modal-subtitle">勾选所需列，并选择本次导出的人员范围。</p></div><button ref="closeButton" type="button" aria-label="关闭导出窗口" :disabled="downloading" @click="close">×</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="options ? loadPreview() : load()">重试</button></div>
      <div v-if="loading" class="loading-panel compact">正在读取导出选项…</div>
      <template v-else-if="options">
        <fieldset :disabled="downloading" class="export-settings">
          <div class="export-scope-grid">
            <label class="field-label"><span>导出范围</span><select v-model="form.scopeType"><option value="ALL">所有人员</option><option value="SQUADRON">指定中队</option><option value="SQUAD">指定分队（含分队长）</option><option value="COMPETITION_GROUP">指定备赛小组</option></select></label>
            <label v-if="form.scopeType !== 'ALL'" class="field-label"><span>选择{{ form.scopeType === 'SQUADRON' ? '中队' : form.scopeType === 'SQUAD' ? '分队' : '备赛小组' }}</span><select v-model="form.scopeId"><option value="">请选择</option><option v-for="scope in scopes" :key="scope.id" :value="scope.id">{{ scope.name }}{{ scope.status === 'ARCHIVED' ? '（已归档）' : scope.status === 'SEALED' ? '（已封存）' : '' }}</option></select></label>
            <label class="field-label"><span>账号状态</span><select v-model="form.accountStatus"><option value="ACTIVE">启用账号</option><option value="INACTIVE">已停用账号</option><option value="ALL">全部状态（含停用人员）</option></select></label>
          </div>
          <p class="export-note">组织归属按{{ options.semester?.name ?? '当前信息' }}统计，每人仅导出一行。此处的范围独立于页面名单筛选，空白资料在 Excel 中保留为空。</p>
          <p v-if="form.scopeType !== 'ALL' && !scopes.length" class="form-note" role="status">当前没有可选的{{ form.scopeType === 'SQUADRON' ? '中队' : form.scopeType === 'SQUAD' ? '分队' : '备赛小组' }}。</p>
          <div class="export-field-heading"><strong>勾选导出内容 · {{ form.fields.length }} 列</strong><div><button class="text-button" type="button" @click="form.fields = options.fields.map((field) => field.key)">全选</button><button class="text-button" type="button" @click="form.fields = []">清空</button></div></div>
          <fieldset v-for="group in groups" :key="group" class="export-field-group"><legend>{{ group }}</legend>
            <label class="export-group-toggle"><input type="checkbox" :checked="groupSelected(group)" @change="setGroup(group, ($event.target as HTMLInputElement).checked)" />全选{{ group }}</label>
            <div class="export-checkboxes"><label v-for="field in options.fields.filter((item) => item.group === group)" :key="field.key"><input v-model="form.fields" type="checkbox" :value="field.key" /><span>{{ field.label }}</span></label></div>
          </fieldset>
        </fieldset>
        <p v-if="!form.fields.length" class="form-note" role="status">请至少勾选一项导出内容。</p>
        <div v-if="previewing" class="loading-panel compact" role="status">正在统计所选人员…</div>
        <section v-else-if="preview" class="export-preview" aria-live="polite"><h4>{{ preview.scopeName }} · 共 {{ preview.count }} 人</h4>
          <p class="export-note">各列已填写人数：{{ selectedFields.map((field) => `${field.label} ${preview!.completeness[field.key] ?? 0}/${preview!.count}`).join('；') }}</p>
          <div v-if="preview.sample.length" class="data-table-wrap"><table class="data-table"><thead><tr><th v-for="field in selectedFields" :key="field.key">{{ field.label }}</th></tr></thead><tbody><tr v-for="(row, index) in preview.sample" :key="index"><td v-for="field in selectedFields" :key="field.key">{{ row[field.key] ?? '—' }}</td></tr></tbody></table></div>
          <p class="export-note">{{ preview.count ? '预览最多展示 5 人，下载包含范围内全部人员；列按勾选顺序排列。' : '此范围暂无符合账号状态的人员，下载文件将只包含所选表头。' }}</p>
        </section>
        <div class="modal-actions"><button class="secondary-button" type="button" :disabled="downloading" @click="close">关闭</button><button class="primary-button" type="button" :disabled="!validSelection || !preview || previewing || downloading" @click="download">{{ downloading ? '正在导出…' : '一键导出 Excel' }}</button></div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.member-export-dialog { max-height: calc(100dvh - 32px); overflow-y: auto; }.export-settings { border: 0; padding: 0; margin: 0; min-width: 0; }
.export-scope-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }.field-label { margin: 0; min-width: 0; }.field-label select { width: 100%; min-width: 0; }
.export-note { font-size: 12px; color: var(--muted); line-height: 1.8; }.export-field-heading { display: flex; justify-content: space-between; gap: 16px; align-items: center; margin: 20px 0 14px; }.export-field-heading > div { display: flex; gap: 16px; }
.export-field-group { border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; margin: 14px 0; min-width: 0; }.export-field-group legend { font-weight: 600; font-size: 14px; padding: 0 6px; }
.export-checkboxes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 20px; }.export-field-group label { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 13px; }.export-field-group input { width: 17px; height: 17px; margin: 0; flex: 0 0 auto; accent-color: var(--red-700); }.export-group-toggle { margin: 0 0 16px; color: var(--red-700); }
.export-preview { border-top: 1px solid var(--line); margin-top: 22px; padding-top: 16px; }.export-preview h4 { margin: 0; }.export-preview th { white-space: nowrap; }.export-preview td { min-width: 100px; }.alert button { white-space: nowrap; }
@media (max-width: 680px) { .export-scope-grid { grid-template-columns: 1fr; }.export-checkboxes { grid-template-columns: repeat(2, minmax(0, 1fr)); }.member-export-dialog { max-height: calc(100dvh - 24px); padding: 20px; }.export-field-heading { flex-wrap: wrap; } }
@media (max-width: 380px) { .export-checkboxes { grid-template-columns: 1fr; } }
</style>
