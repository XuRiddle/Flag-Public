<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { IconArrowRight, IconLockOpen, IconShieldCheck, IconX } from '@tabler/icons-vue';
import { api, ApiError } from '../api';
import { intervalLabel, intervals, settingsChanges, timeouts, validateMonitor, type MonitorSettings } from '../developer-monitor';

const props = defineProps<{ settings: MonitorSettings }>();
const emit = defineEmits<{ close: [reload: boolean]; saved: [settings: MonitorSettings] }>();
const dialog = ref<HTMLDialogElement>();
const draft = ref({ ...props.settings });
const preview = ref(false);
const confirmed = ref(false);
const saving = ref(false);
const reload = ref(false);
const error = ref('');
const changes = computed(() => settingsChanges(props.settings, draft.value));
const invalid = computed(() => validateMonitor(draft.value));
let request: AbortController | undefined;

function changeStep(next: boolean) {
  if (saving.value || (next && (invalid.value || !changes.value.length))) return;
  preview.value = next;
  confirmed.value = false;
  error.value = '';
}
function close() {
  if (!saving.value) emit('close', reload.value);
}
async function save() {
  if (!preview.value || !confirmed.value || saving.value || reload.value || invalid.value || !changes.value.length) return;
  saving.value = true;
  error.value = '';
  const controller = new AbortController();
  request = controller;
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const { intervalSeconds, slowMs, timeoutMs } = draft.value;
    const result = await api<MonitorSettings>('/developer/overview/settings', {
      method: 'PATCH', signal: controller.signal,
      body: JSON.stringify({ intervalSeconds, slowMs, timeoutMs, expectedRevision: props.settings.revision, confirmed: true }),
    });
    if (request !== controller) return;
    if (!Number.isInteger(result.revision) || validateMonitor(result) || settingsChanges(result, draft.value).length) {
      throw new Error('Invalid settings response');
    }
    emit('saved', result);
  } catch (reason) {
    if (request !== controller) return;
    reload.value = true;
    error.value = reason instanceof ApiError && reason.status === 409 ? '其他人已修改检查设置，请重新读取并核对。'
      : reason instanceof ApiError && reason.status === 403 ? '当前账号无修改权限，请重新读取。'
        : '无法确认检查设置是否已保存，请重新读取并核对。';
  } finally {
    clearTimeout(timer);
    saving.value = false;
  }
}
onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => {
  request?.abort();
  request = undefined;
  dialog.value?.close();
});
</script>

<template>
  <dialog ref="dialog" class="monitor-dialog" aria-labelledby="monitor-title" @cancel.prevent="close">
    <header>
      <h3 id="monitor-title"><component :is="preview ? IconShieldCheck : IconLockOpen" :size="20" aria-hidden="true" />{{ preview ? '核对检查设置' : '调整检查设置' }}</h3>
      <button type="button" class="text-button" aria-label="关闭检查设置" :disabled="saving" @click="close"><IconX :size="18" /></button>
    </header>
    <p class="muted">只影响所有开发者的服务概览。离开概览或将页面切至后台时，自动检查暂停。</p>
    <form v-if="!preview" @submit.prevent="changeStep(true)">
      <div class="fields">
        <label class="field-label">
          <span>自动检查</span>
          <select v-model.number="draft.intervalSeconds">
            <option v-for="n in intervals" :key="n" :value="n">{{ intervalLabel(n) }}</option>
          </select>
        </label>
        <label class="field-label">
          <span>慢响应阈值（毫秒）</span>
          <input v-model.number="draft.slowMs" type="number" min="100" max="10000" step="1" required />
        </label>
        <label class="field-label">
          <span>检查超时</span>
          <select v-model.number="draft.timeoutMs">
            <option v-for="n in timeouts" :key="n" :value="n">{{ n / 1000 }} 秒</option>
          </select>
        </label>
      </div>
      <p v-if="invalid" class="alert error" role="alert">{{ invalid }}</p>
      <footer>
        <button class="secondary-button" type="button" @click="close">取消</button>
        <button class="primary-button featured-action" :disabled="!!invalid || !changes.length">预览更改</button>
      </footer>
    </form>
    <template v-else>
      <dl>
        <div v-for="item in changes" :key="item.label">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.before }}<IconArrowRight :size="16" aria-label="改为" /><strong>{{ item.after }}</strong></dd>
        </div>
      </dl>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <label v-else class="check-label"><input v-model="confirmed" type="checkbox" :disabled="saving" />确认将以上设置应用至服务概览</label>
      <footer>
        <button v-if="reload" class="secondary-button" type="button" @click="close">重新读取</button>
        <template v-else>
          <button class="secondary-button" type="button" :disabled="saving" @click="changeStep(false)">返回修改</button>
          <button class="primary-button featured-action" type="button" :disabled="!confirmed || saving" @click="save">{{ saving ? '保存中…' : '确认保存' }}</button>
        </template>
      </footer>
    </template>
  </dialog>
</template>

<style scoped>
.monitor-dialog {
  width: min(580px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow-y: auto;
  margin: auto; padding: var(--panel-padding); background: var(--surface); color: var(--ink);
  border-radius: var(--panel-radius); border: 1px solid var(--line);
}
.monitor-dialog::backdrop { background: rgb(4 16 29 / .46); backdrop-filter: blur(4px); }
header, h3, dl > div, dd, footer { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
header, dl > div { justify-content: space-between; }
h3 { margin: 0; font-size: 18px; font-weight: 700; }
h3 svg { color: var(--red-700); }
.muted { margin: 8px 0 18px; }
.fields { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0,1fr)); }
.field-label { min-width: 0; margin: 0; }
dl { padding: 4px 14px; background: var(--action-tint); border-radius: var(--control-radius); }
dl > div { padding: 12px 0; }
dl > div + div { border-top: 1px solid var(--line); }
dd { margin: 0; color: var(--muted); }
dd strong { color: var(--ink); }
footer { justify-content: flex-end; border-top: 1px solid var(--line); margin-top: 20px; padding-top: 16px; }
@media(max-width: 600px) {
  .fields { grid-template-columns: minmax(0,1fr); }
  footer > button { flex: 1; }
}
</style>
