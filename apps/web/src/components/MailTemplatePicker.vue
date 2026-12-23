<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api';

interface MailCopy { title: string; body: string }
interface MailTemplate extends MailCopy { id: string; name: string }
type MailKind = 'NOTICE' | 'SESSION' | 'REMINDER';

const props = defineProps<MailCopy & { kind: MailKind }>();
const emit = defineEmits<{ apply: [copy: MailCopy] }>();
const builtIn: Record<MailKind, MailTemplate[]> = {
  NOTICE: [
    { id: 'team', name: '队务通知', title: '队务通知',
      body: '各位队员好，\n\n请查收本次队务安排。有疑问请及时联系负责人。\n\n谢谢配合。' },
    { id: 'materials', name: '资料提交提醒', title: '资料提交提醒',
      body: '各位队员好，\n\n请按要求核对并提交所需资料。如遇到问题，请告知负责人。\n\n谢谢配合。' },
    { id: 'equipment', name: '物资归还提醒', title: '物资归还提醒',
      body: '各位队员好，\n\n请核对手头的借用物资，并按约定时间归还。如需调整归还安排，请提前联系负责人。' },
  ],
  SESSION: [
    { id: 'session', name: '集合提醒', title: '', body: '请提前做好准备，按邮件中的场次安排准时集合。' },
    { id: 'outfit', name: '着装与物品提醒', title: '', body: '请在出发前核对本场着装要求和所需物品，如有疑问请提前联系负责人。' },
  ],
  REMINDER: [
    { id: 'review', name: '待办处理提醒', title: '', body: '请查看邮件中的事项信息，并在方便时完成处理。谢谢。' },
    { id: 'follow-up', name: '事项进度跟进', title: '', body: '想跟进一下这项队务的处理进度。如需补充资料，请及时告知。' },
  ],
};
const personal = ref<MailTemplate[]>([]);
const selection = ref('');
const name = ref('');
const naming = ref(false);
const loading = ref(false);
const busy = ref(false);
const loadError = ref(false);
const error = ref('');
const notice = ref('');
let loader: AbortController | undefined;
const selectedPersonal = computed(() => personal.value.find((item) => item.id === selection.value));
const selectedTemplate = computed(() => selectedPersonal.value ?? builtIn[props.kind].find((item) => item.id === selection.value));
const hasDraft = computed(() => Boolean(props.title.trim() || props.body.trim()));

watch(() => props.kind, () => {
  if (!selectedPersonal.value) selection.value = '';
  naming.value = false;
  error.value = '';
  notice.value = '';
});
async function load() {
  if (loading.value || busy.value) return;
  const request = new AbortController();
  loader = request;
  loading.value = true;
  loadError.value = false;
  try {
    personal.value = await api<MailTemplate[]>('/notifications/templates', { signal: request.signal });
  } catch {
    if (!request.signal.aborted) loadError.value = true;
  } finally {
    loading.value = false;
  }
}
onMounted(() => void load());
onBeforeUnmount(() => loader?.abort());

function startSave() {
  name.value = '';
  error.value = '';
  notice.value = '';
  naming.value = true;
}

async function save() {
  const templateName = name.value.trim();
  if (!templateName || !hasDraft.value || busy.value || loading.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    const saved = await api<MailTemplate>('/notifications/templates', {
      method: 'POST', body: JSON.stringify({ name: templateName, title: props.title, body: props.body }),
    });
    personal.value.unshift(saved);
    selection.value = saved.id;
    naming.value = false;
    notice.value = '已保存个人模板';
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '个人模板保存失败'; }
  finally { busy.value = false; }
}

async function remove() {
  const item = selectedPersonal.value;
  if (!item || busy.value || loading.value || !window.confirm('删除个人模板「' + item.name + '」？')) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await api('/notifications/templates/' + encodeURIComponent(item.id), { method: 'DELETE' });
    personal.value = personal.value.filter(({ id }) => id !== item.id);
    if (selection.value === item.id) selection.value = '';
    notice.value = '个人模板已删除';
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '个人模板删除失败'; }
  finally { busy.value = false; }
}

function apply() {
  if (selectedTemplate.value) {
    emit('apply', { title: selectedTemplate.value.title, body: selectedTemplate.value.body });
    error.value = '';
    notice.value = '模板已填入，可继续编辑';
  }
}
</script>

<template>
  <div class="mail-template-picker">
    <div class="mail-template-controls">
      <label class="field-label">
        <span>邮件模板</span>
        <select v-model="selection" :disabled="busy">
          <option value="">选择模板</option>
          <optgroup label="常用模板">
            <option v-for="item in builtIn[kind]" :key="item.id" :value="item.id">{{ item.name }}</option>
          </optgroup>
          <optgroup v-if="personal.length" label="个人模板">
            <option v-for="item in personal" :key="item.id" :value="item.id">{{ item.name }}</option>
          </optgroup>
        </select>
      </label>
      <button class="secondary-button" type="button" :disabled="!selectedTemplate || busy" @click="apply">填入模板</button>
      <button v-if="selectedPersonal" class="text-button" type="button" :disabled="busy || loading" @click="remove">删除个人模板</button>
    </div>
    <button v-if="!naming" class="text-button mail-template-save" type="button"
      :disabled="!hasDraft || busy || loading" @click="startSave">存为个人模板</button>
    <div v-else class="mail-template-controls mail-template-save">
      <label class="field-label"><span>模板名称</span><input v-model="name" maxlength="60" :disabled="busy"
        placeholder="例如 周末训练提醒" @keydown.enter.prevent="save" /></label>
      <button class="secondary-button" type="button" :disabled="!name.trim() || !hasDraft || busy || loading" @click="save">保存模板</button>
      <button class="text-button" type="button" :disabled="busy" @click="naming = false">取消</button>
    </div>
    <p v-if="error" class="mail-template-feedback danger-text" role="alert">{{ error }}</p>
    <p v-if="loadError" class="mail-template-feedback muted">个人模板加载失败。<button class="text-button" type="button" :disabled="busy" @click="load">重试</button></p>
    <p v-if="notice" class="mail-template-feedback muted" role="status">{{ notice }}</p>
  </div>
</template>

<style scoped>
.mail-template-picker { min-width: 0; display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.mail-template-picker > .mail-template-controls:first-child { flex: 1 1 320px; }
.mail-template-picker > .mail-template-save:is(button) { min-height: var(--control-height); }
.mail-template-picker > .mail-template-save:not(button), .mail-template-feedback { flex: 1 0 100%; }
.mail-template-controls { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 8px; }
.mail-template-controls .field-label { flex: 1 1 200px; min-width: 0; margin: 0; }
.mail-template-save, .mail-template-feedback { margin: 0; }
.mail-template-feedback { font-size: 12px; }
</style>
