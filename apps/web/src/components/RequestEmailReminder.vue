<script setup lang="ts">
import { formatChineseDateTime } from '../date-display';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { IconMailForward } from '@tabler/icons-vue';
import { api, ApiError } from '../api';
import { notificationRequestId } from '../notifications';

const props = defineProps<{
  sourceType: 'LEAVE' | 'UNIFORM_REQUEST';
  sourceId: string;
  sourceStatus: string;
  disabled?: boolean;
}>();
interface Preview {
  previewHash: string; emailCount: number; total: number; coolingUntil: string | null;
  recipients: { displayName: string; hasEmail: boolean }[];
}
const route = useRoute();
const preview = ref<Preview | null>(null);
const busy = ref(false);
const pending = ref(false);
const progress = ref(0);
const error = ref('');
const notice = ref('');
const notificationId = ref('');
const seconds = computed(() => Math.max(1, Math.ceil(3 * (1 - progress.value))));
const actionLabel = computed(() => props.sourceType === 'UNIFORM_REQUEST' && props.sourceStatus === 'APPROVED'
  ? '邮件催促出库' : '邮件催办');
let requestId = '';
let revision = 0;
let disposed = false;
let sendTimer: ReturnType<typeof setTimeout> | undefined;
let sendClock: ReturnType<typeof setInterval> | undefined;

function stopCountdown() {
  clearTimeout(sendTimer); clearInterval(sendClock);
  sendTimer = undefined; sendClock = undefined;
  pending.value = false; progress.value = 0;
}
function reset() {
  revision++; stopCountdown();
  preview.value = null; requestId = ''; busy.value = false;
  error.value = ''; notice.value = ''; notificationId.value = '';
}
watch(() => [props.sourceType, props.sourceId, props.sourceStatus, props.disabled], reset, { flush: 'sync' });
watch(() => route.fullPath, reset, { flush: 'sync' });

async function remind() {
  if (pending.value) {
    revision++; stopCountdown();
    notice.value = '已撤销，本次催办邮件尚未提交';
    return;
  }
  if (disposed || props.disabled || busy.value || notificationId.value) return;
  const attempt = ++revision;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    if (!preview.value) {
      const result = await api<Preview>('/notifications/preview', {
        method: 'POST', body: JSON.stringify({ sourceType: props.sourceType, sourceId: props.sourceId }),
      });
      if (disposed || attempt !== revision) return;
      if (result.coolingUntil) {
        const until = formatChineseDateTime(result.coolingUntil);
        notice.value = `该事项已催办，可在 ${until} 后再次发送`;
        return;
      }
      if (!result.emailCount) throw new Error('当前负责人均未填写有效邮箱，无法发送催办邮件');
      preview.value = result;
      requestId ||= notificationRequestId();
    }
    const names = preview.value.recipients.filter((member) => member.hasEmail).map((member) => member.displayName);
    const skipped = preview.value.total - preview.value.emailCount;
    notice.value = `即将发给 ${names.slice(0, 3).join('、')}${names.length > 3 ? `等 ${names.length} 人` : ''}${skipped ? `；${skipped} 人无有效邮箱，已跳过` : ''}。点击进度按钮可撤销。`;
    const started = Date.now();
    pending.value = true; progress.value = 0;
    sendClock = setInterval(() => { progress.value = Math.min((Date.now() - started) / 3000, 1); }, 30);
    // The undo window ends before the server queue receives the request.
    sendTimer = setTimeout(() => {
      if (disposed || attempt !== revision || props.disabled) return;
      stopCountdown(); void submit(attempt);
    }, 3000);
  } catch (reason) {
    if (!disposed && attempt === revision) error.value = reason instanceof Error ? reason.message : '催办信息读取失败，请重试';
  } finally {
    if (!disposed && attempt === revision) busy.value = false;
  }
}

async function submit(attempt: number) {
  if (disposed || attempt !== revision || props.disabled || !preview.value || busy.value) return;
  busy.value = true; notice.value = ''; error.value = '';
  try {
    const result = await api<{ id: string; message: string }>('/notifications', {
      method: 'POST', body: JSON.stringify({ sourceType: props.sourceType, sourceId: props.sourceId, requestId, previewHash: preview.value.previewHash }),
    });
    if (disposed || attempt !== revision) return;
    notificationId.value = result.id; notice.value = result.message;
    preview.value = null; requestId = '';
  } catch (reason) {
    if (disposed || attempt !== revision) return;
    // Keep the same request ID after uncertain failures, including a lost HTTP
    // response, so retrying can recover the original notification safely.
    if (reason instanceof ApiError && [400, 403, 404, 409, 503].includes(reason.status)) preview.value = null;
    error.value = `${reason instanceof Error ? reason.message : '催办提交失败'}。可再次点击重试，系统会避免重复发送。`;
  } finally {
    if (!disposed && attempt === revision) busy.value = false;
  }
}

onMounted(() => window.addEventListener('pagehide', reset));
onBeforeUnmount(() => { disposed = true; reset(); window.removeEventListener('pagehide', reset); });
</script>

<template>
  <div class="request-email-reminder">
    <button class="secondary-button compact reminder-button" :class="{ 'reminder-undo': pending }" type="button"
      :disabled="disabled || busy || Boolean(notificationId)"
      :aria-label="pending ? '撤销邮件催办' : actionLabel"
      :title="pending ? '点击撤销，本次邮件尚未提交' : '向当前负责人发送邮件，点击后有 3 秒撤销时间'" @click="remind">
      <span v-if="pending" class="reminder-progress" :style="{ transform: `scaleX(${progress})` }" aria-hidden="true"></span>
      <IconMailForward v-else aria-hidden="true" />
      <span class="reminder-label" aria-live="polite">{{ pending ? `${seconds} 秒后发送 · 撤销` : busy ? '正在处理…' : notificationId ? '已提交催办' : error && preview ? '重试邮件催办' : actionLabel }}</span>
    </button>
    <small v-if="error" class="reminder-feedback reminder-error" role="alert">{{ error }}</small>
    <small v-else-if="notice" class="reminder-feedback" role="status">{{ notice }}<RouterLink v-if="notificationId" :to="{ path: '/notifications', query: { id: notificationId } }">查看发送记录</RouterLink></small>
  </div>
</template>

<style scoped>
.request-email-reminder { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 6px; min-width: 0; max-width: 240px; }
.reminder-button { position: relative; isolation: isolate; overflow: hidden; white-space: nowrap; }
.reminder-button svg { width: 16px; height: 16px; flex-shrink: 0; }
.reminder-label { position: relative; white-space: nowrap; }
.reminder-button.reminder-undo { color: var(--ink); border-color: var(--line); background: var(--surface-raised); }
.reminder-progress { position: absolute; z-index: -1; inset: 0; background: var(--muted); opacity: .2; transform-origin: left; pointer-events: none; }
.request-email-reminder .reminder-feedback { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.6; overflow-wrap: anywhere; }
.request-email-reminder .reminder-error { color: var(--danger-copy, #a12c30); }
.reminder-feedback a { display: block; color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
@media (max-width: 680px) { .request-email-reminder { max-width: 100%; } .reminder-button { min-height: 44px; } }
</style>
