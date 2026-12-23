<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDateTime } from '../date-display';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { IconBell, IconCalendarCheck, IconChecks, IconEye, IconMail, IconPhoto, IconUsers, IconX } from '@tabler/icons-vue';
import { api, apiBlob, ApiError } from '../api';
import EmptyState from '../components/EmptyState.vue';
import MailTemplatePicker from '../components/MailTemplatePicker.vue';
import { emailReasonLabels, emailStatusLabels, notificationRequestId, notificationSourceLabels, notificationSourceLink, reminderOptionLabels, reminderStage, reminderSummaryFields, shanghaiMailSchedule, type NotificationImageLimits, type Reminder, type SessionReminderSummary } from '../notifications';

interface Member { id: string; displayName: string; email: string | null; hasEmail: boolean; squadIds: string[]; squadronIds: string[]; groupIds: string[] }
interface Context { canCompose: boolean; canNotifySessions: boolean; mailEnabled: boolean; from?: string; dailyLimit?: number; imageLimits?: NotificationImageLimits; members: Member[]; groups: { id: string; name: string; kind: string }[]; semester: { id: string; name: string } | null }
type MailKind = 'NOTICE' | 'SESSION' | 'REMINDER';
interface Draft { recipientIds?: string[]; title?: string; body?: string; dueAt?: string; scheduledAt?: string; sourceType?: string; sourceId?: string; customTitle?: string; supplement?: string }
interface SubmitDraft extends Draft { requestId: string; previewHash: string }
interface MailImage { filename: string; url: string }
interface DraftImage extends MailImage { file: File }
interface SentImage { position: number; filename: string }
interface Preview {
  previewHash: string; title: string; body: string; total: number; emailCount: number;
  recipients: Pick<Member, 'id' | 'displayName' | 'email' | 'hasEmail'>[]; coolingUntil: string | null; dueAt: string | null;
  scheduledAt?: string | null;
  sessionSummary?: SessionReminderSummary;
  emailPreview?: { subject: string; text: string; fromName: string; fromAddress: string; recipientName: string; personalizedLinks: boolean };
}
interface MailSchedule { scheduledAt?: string | null; cancelledAt?: string | null }
interface Notification extends MailSchedule { id: string; title: string; senderName: string; createdAt: string; total: number; submitted: number; failed: number; queued: number; uncertain: number }
interface Detail extends MailSchedule { id: string; title: string; body: string; senderName: string; createdAt: string; dueAt: string | null; sourceType: string | null; sourceId: string | null; isSender: boolean; canCancel?: boolean; images?: SentImage[]; recipients: { id: string; displayName: string; email: string | null; emailStatus: string; emailReason: string | null; attempts: number }[] }
const imageTypes = ['image/jpeg', 'image/png', 'image/gif'];
const maxImages = 4;
const bytesPerMiB = 1024 * 1024;
const route = useRoute();
const router = useRouter();
const context = ref<Context | null>(null);
const imageLimits = computed(() => context.value?.imageLimits);
const reminders = ref<Reminder[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const page = ref(1);
const hasMore = ref(false);
const items = ref<Notification[]>([]);
const detail = ref<Detail | null>(null);
const detailLoading = ref(false);
const detailImages = ref<MailImage[]>([]);
const detailImageError = ref(false);
let detailImageRequest: AbortController | undefined;
const composer = ref(false);
const historyOpen = ref(false);
const historyDialog = ref<HTMLElement | null>(null);
const historyTrigger = ref<HTMLButtonElement | null>(null);
const preview = ref<Preview | null>(null);
const previewPanel = ref<HTMLElement | null>(null);
const deliveryRecipients = computed(() => preview.value?.recipients.filter((member) => member.hasEmail) ?? []);
const skippedRecipients = computed(() => preview.value?.recipients.filter((member) => !member.hasEmail) ?? []);
const previewEmail = computed(() => ({
  subject: preview.value?.emailPreview?.subject ?? preview.value?.title ?? '',
  text: preview.value?.emailPreview?.text ?? preview.value?.body ?? '',
  fromName: preview.value?.emailPreview?.fromName ?? '队伍邮箱',
  fromAddress: preview.value?.emailPreview?.fromAddress ?? context.value?.from ?? '',
}));
const sendPending = ref(false);
const sendProgress = ref(0);
const sendSeconds = computed(() => Math.max(1, Math.ceil(3 * (1 - sendProgress.value))));
const form = reactive({ kind: 'NOTICE' as MailKind, reminder: '', title: '', body: '', dueAt: '', sendMode: 'NOW', scheduledLocal: '', recipientIds: [] as string[], search: '', group: '' });
const linkedCopy = reactive({ SESSION: { title: '', body: '' }, REMINDER: { title: '', body: '' } });
const editorCopy = computed(() => form.kind === 'NOTICE' ? form : linkedCopy[form.kind]);
const imageInput = ref<HTMLInputElement | null>(null);
const imageError = ref('');
const draftImages = reactive<Record<MailKind, DraftImage[]>>({ NOTICE: [], SESSION: [], REMINDER: [] });
const selectedImages = computed(() => draftImages[form.kind]);
let submittedDraft: Draft | null = null;
let requestId = '';
let listRevision = 0;
let detailRevision = 0;
let disposed = false;
let timer: ReturnType<typeof setInterval> | undefined;
let sendTimer: ReturnType<typeof setTimeout> | undefined;
let sendClock: ReturnType<typeof setInterval> | undefined;
let sendRevision = 0;
const selected = computed(() => new Set(form.recipientIds));
const businessReminders = computed(() => reminders.value.filter((r) => r.sourceType !== 'SESSION'));
const availableReminders = computed(() => reminders.value.filter((r) => (r.sourceType === 'SESSION') === (form.kind === 'SESSION')));
const reminderLabels = computed(() => reminderOptionLabels(availableReminders.value));
const reminderGroups = computed(() => Object.entries(notificationSourceLabels).map(([sourceType, label]) => ({
  sourceType, label, items: availableReminders.value.filter((reminder) => reminder.sourceType === sourceType),
})).filter((group) => group.items.length));
const selectedReminder = computed(() => availableReminders.value.find((reminder) => `${reminder.sourceType}:${reminder.id}` === form.reminder));
const filteredMembers = computed(() => (context.value?.members ?? []).filter((m) => {
  const group = context.value?.groups.find((g) => `${g.kind}:${g.id}` === form.group);
  return m.hasEmail && (!form.search.trim() || m.displayName.includes(form.search.trim())) && (!group
    || (group.kind === 'SQUAD' ? m.squadIds : group.kind === 'GROUP' ? m.groupIds : m.squadronIds).includes(group.id));
}));
const canRetry = computed(() => detail.value?.isSender && context.value?.mailEnabled
  && detail.value.recipients.some((r) => r.emailStatus === 'FAILED' && r.attempts < 6));
const timeText = (value: string) => formatChineseDateTime(value);
function message(reason: unknown, fallback: string) { return reason instanceof Error ? reason.message : fallback; }
function cancelSend() {
  sendRevision++;
  clearTimeout(sendTimer); clearInterval(sendClock);
  sendTimer = undefined; sendClock = undefined;
  sendPending.value = false; sendProgress.value = 0;
}
function changed() { cancelSend(); preview.value = null; submittedDraft = null; requestId = ''; }
watch(() => [form.kind, form.reminder, editorCopy.value.title, editorCopy.value.body, form.dueAt, form.sendMode, form.scheduledLocal, selectedImages.value, ...form.recipientIds], changed, { flush: 'sync' });
watch(() => route.fullPath, cancelSend, { flush: 'sync' });
watch(composer, (open) => { if (!open) cancelSend(); }, { flush: 'sync' });

async function refreshImageLimits() {
  const activeContext = context.value;
  if (!activeContext) return;
  try {
    const updated = await api<NotificationImageLimits>('/notifications/image-settings');
    if (!disposed && context.value === activeContext) activeContext.imageLimits = updated;
  } catch {
    // The size warning or server rejection remains visible if the refresh fails.
  }
}

function imageSizeIssue(files: File[]) {
  const limits = imageLimits.value;
  if (!limits) return '';
  const oversized = files.find(({ size }) => size > limits.maxImageMiB * bytesPerMiB);
  if (oversized) return `“${oversized.name}”超过单张 ${limits.maxImageMiB} MiB 的上限。`;
  if (files.reduce((bytes, { size }) => bytes + size, 0) > limits.maxTotalMiB * bytesPerMiB) {
    return `每封邮件的图片合计不能超过 ${limits.maxTotalMiB} MiB。`;
  }
  return '';
}

async function addImages(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (busy.value || sendPending.value || !files.length) return;
  imageError.value = '';
  const current = selectedImages.value;
  const invalid = files.find((file) => !imageTypes.includes(file.type)
    && !((!file.type || file.type === 'application/octet-stream') && /\.(jpe?g|png|gif)$/i.test(file.name)));
  if (invalid) {
    imageError.value = `“${invalid.name}”格式不受支持，请选择 JPG、PNG 或 GIF 图片。`;
    return;
  }
  const empty = files.find(({ size }) => !size);
  if (empty) {
    imageError.value = `“${empty.name}”是空文件，请重新选择图片。`;
    return;
  }
  if (current.length + files.length > maxImages) {
    imageError.value = `每封邮件最多添加 ${maxImages} 张图片。`;
    return;
  }
  const combined = [...current.map(({ file }) => file), ...files];
  if (imageSizeIssue(combined)) {
    // Another tab may have raised the limit after the composer was opened.
    busy.value = true;
    await refreshImageLimits();
    busy.value = false;
    if (disposed) return;
    imageError.value = imageSizeIssue(combined);
    if (imageError.value) return;
  }
  draftImages[form.kind] = [...current, ...files.map((file) => ({ file, filename: file.name, url: URL.createObjectURL(file) }))];
}

function removeImage(image: DraftImage) {
  if (busy.value || sendPending.value) return;
  draftImages[form.kind] = selectedImages.value.filter(({ url }) => url !== image.url);
  URL.revokeObjectURL(image.url);
  imageError.value = '';
}

function mailBody(draft: Draft | SubmitDraft) {
  const data = JSON.stringify(draft);
  if (!selectedImages.value.length) return data;
  const multipart = new FormData();
  multipart.append('draft', data);
  for (const { file } of selectedImages.value) multipart.append('images', file);
  return multipart;
}

async function loadList() {
  if (disposed) return;
  const revision = ++listRevision;
  loading.value = true;
  try {
    const result = await api<{ items: Notification[]; hasMore: boolean }>(`/notifications?box=sent&page=${page.value}`);
    if (revision === listRevision) { items.value = result.items; hasMore.value = result.hasMore; }
  } catch (reason) { if (revision === listRevision) error.value = message(reason, '通知列表加载失败'); }
  finally { if (revision === listRevision) loading.value = false; }
}
async function openDetail(id: string) {
  if (disposed) return;
  const revision = ++detailRevision;
  if (detail.value?.id !== id) {
    detail.value = null;
    clearDetailImages();
  }
  detailLoading.value = true;
  try {
    const result = await api<Detail>(`/notifications/${encodeURIComponent(id)}`);
    if (revision !== detailRevision) return;
    detail.value = result;
    void loadDetailImages(result);
  } catch (reason) { if (revision === detailRevision) error.value = message(reason, '通知加载失败'); }
  finally { if (revision === detailRevision) detailLoading.value = false; }
}
function clearDetailImages() {
  detailImageRequest?.abort();
  detailImageRequest = undefined;
  for (const image of detailImages.value) URL.revokeObjectURL(image.url);
  detailImages.value = [];
  detailImageError.value = false;
}
async function loadDetailImages(record: Detail) {
  if (!record.images?.length || detailImageRequest || detailImages.value.length) return;
  const request = new AbortController();
  detailImageRequest = request;
  detailImageError.value = false;
  try {
    const base = `/notifications/${encodeURIComponent(record.id)}/images`;
    const files = await Promise.all(record.images.map((image) => apiBlob(`${base}/${image.position}`, { signal: request.signal })));
    if (request.signal.aborted) return;
    detailImages.value = record.images.map((image, index) => ({ filename: image.filename, url: URL.createObjectURL(files[index]) }));
  } catch {
    if (!request.signal.aborted) {
      request.abort();
      detailImageError.value = true;
    }
  } finally {
    if (detailImageRequest === request) detailImageRequest = undefined;
  }
}
function chooseMember(id: string) { if (!busy.value) form.recipientIds = selected.value.has(id) ? form.recipientIds.filter((v) => v !== id) : [...form.recipientIds, id]; }
function openHistory() {
  cancelSend();
  if (historyOpen.value) return;
  error.value = ''; historyOpen.value = true;
  void loadList();
  void nextTick(() => historyDialog.value?.focus());
}
function closeHistory() {
  if (busy.value) return;
  historyOpen.value = false; listRevision++; detailRevision++;
  loading.value = false; detailLoading.value = false; detail.value = null; error.value = '';
  clearDetailImages();
  if (typeof route.query.id === 'string') {
    const { id, ...query } = route.query;
    void router.replace({ path: '/notifications', query });
  }
  void nextTick(() => historyTrigger.value?.focus());
}
function historyKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); closeHistory(); return; }
  if (event.key !== 'Tab' || !historyDialog.value) return;
  const nodes = [...historyDialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),[tabindex="0"]')]
    .filter((node) => node.getClientRects().length);
  if (event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === historyDialog.value)) { event.preventDefault(); nodes.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
}
function selectFiltered() { form.recipientIds = [...new Set([...form.recipientIds, ...filteredMembers.value.map((m) => m.id)])]; }
function defaultComposerKind() { return context.value?.canCompose ? 'NOTICE' : context.value?.canNotifySessions ? 'SESSION' : 'REMINDER'; }
function startComposer(kind: MailKind) {
  changed(); form.kind = kind;
  if (kind !== 'NOTICE' && !availableReminders.value.some((r) => `${r.sourceType}:${r.id}` === form.reminder)) form.reminder = '';
  composer.value = true; error.value = ''; notice.value = ''; imageError.value = '';
}
function applyTemplate(copy: { title: string; body: string }) {
  if (busy.value || sendPending.value) return;
  Object.assign(editorCopy.value, copy);
}
async function buildPreview() {
  if (busy.value) return;
  cancelSend();
  busy.value = true; error.value = ''; notice.value = ''; preview.value = null;
  try {
    if (!context.value?.mailEnabled) throw new Error('邮件服务尚未启用，请联系管理员完成邮箱配置');
    const source = availableReminders.value.find((r) => `${r.sourceType}:${r.id}` === form.reminder);
    if (form.kind !== 'NOTICE' && !source) throw new Error(form.kind === 'SESSION' ? '请选择需要提醒的训练或任务场次' : '请选择需要催办的事项');
    const title = editorCopy.value.title.trim();
    const body = editorCopy.value.body.trim();
    const scheduledAt = form.sendMode === 'SCHEDULED' ? shanghaiMailSchedule(form.scheduledLocal) : null;
    if (form.sendMode === 'SCHEDULED' && (!scheduledAt || new Date(scheduledAt).getTime() <= Date.now())) {
      throw new Error('请选择晚于当前时间的计划发送时间（北京时间）');
    }
    const draft: Draft = {
      ...(scheduledAt ? { scheduledAt } : {}),
      ...(form.kind !== 'SESSION' && form.dueAt ? { dueAt: new Date(form.dueAt).toISOString() } : {}),
      ...(source && form.kind !== 'NOTICE'
        ? { sourceType: source.sourceType, sourceId: source.id, ...(title ? { customTitle: title } : {}), ...(body ? { supplement: body } : {}) }
        : { title, body, recipientIds: [...form.recipientIds].sort() }),
    };
    preview.value = await api<Preview>('/notifications/preview', { method: 'POST', body: mailBody(draft) });
    submittedDraft = draft; requestId = notificationRequestId();
    void nextTick(() => {
      if (disposed || !preview.value) return;
      previewPanel.value?.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      previewPanel.value?.focus({ preventScroll: true });
    });
  } catch (reason) {
    error.value = message(reason, '通知预览失败');
    if (reason instanceof ApiError && reason.status === 422) await refreshImageLimits();
  }
  finally { busy.value = false; }
}
function send() {
  if (sendPending.value) { cancelSend(); notice.value = preview.value?.scheduledAt ? '已撤销，本次预约尚未提交' : '已撤销，本次邮件尚未提交'; return; }
  if (disposed || busy.value || !preview.value || !submittedDraft || preview.value.coolingUntil) return;
  if (!context.value?.mailEnabled) { error.value = '邮件服务尚未启用，请联系管理员完成邮箱配置'; return; }
  const revision = ++sendRevision;
  const started = Date.now();
  sendPending.value = true; sendProgress.value = 0; error.value = ''; notice.value = '';
  sendClock = setInterval(() => { sendProgress.value = Math.min((Date.now() - started) / 3000, 1); }, 30);
  // Keep the mail out of the server queue until the entire undo window expires.
  sendTimer = setTimeout(() => {
    if (disposed || revision !== sendRevision) return;
    cancelSend(); void submitSend();
  }, 3000);
}
async function submitSend() {
  if (disposed || busy.value || !preview.value || !submittedDraft || preview.value.coolingUntil) return;
  if (!context.value?.mailEnabled) { error.value = '邮件服务尚未启用，请联系管理员完成邮箱配置'; return; }
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ id: string; message: string }>('/notifications', {
      method: 'POST', body: mailBody({ ...submittedDraft, requestId, previewHash: preview.value.previewHash }),
    });
    notice.value = result.message; changed(); page.value = 1;
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 422) {
      changed();
      error.value = reason.message;
      await refreshImageLimits();
    } else {
      error.value = `${message(reason, '提交失败')}。如遇网络中断，可保留当前预览再次提交，系统会核对是否已有发送记录。`;
    }
  }
  finally { busy.value = false; }
}
async function retry() {
  if (!detail.value || busy.value) return;
  const id = detail.value.id;
  busy.value = true; error.value = '';
  try {
    const result = await api<{ message: string }>(`/notifications/${id}/retry`, { method: 'POST' });
    notice.value = result.message; if (route.query.id === id) await openDetail(id); await loadList();
  } catch (reason) { error.value = message(reason, '重试失败'); }
  finally { busy.value = false; }
}
async function cancelScheduled() {
  if (!detail.value?.canCancel || busy.value || !window.confirm('确定取消这批定时邮件吗？')) return;
  const id = detail.value.id;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string }>(`/notifications/${id}/cancel`, { method: 'POST' });
    notice.value = result.message;
  } catch (reason) { error.value = message(reason, '预约取消失败'); }
  finally {
    if (route.query.id === id) await openDetail(id);
    if (historyOpen.value) await loadList();
    busy.value = false;
  }
}
watch(() => route.query.id, (id) => {
  if (typeof id === 'string') { openHistory(); void openDetail(id); }
  else { detailRevision++; detail.value = null; detailLoading.value = false; clearDetailImages(); }
});
onMounted(async () => {
  window.addEventListener('pagehide', cancelSend);
  try {
    const sessionId = route.query.sourceType === 'SESSION' && typeof route.query.sourceId === 'string' ? route.query.sourceId : '';
    const results = await Promise.allSettled([api<Context>('/notifications/context'), api<Reminder[]>(`/notifications/remindable${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`)]);
    if (disposed) return;
    if (results[0].status === 'fulfilled') context.value = results[0].value;
    else error.value = message(results[0].reason, '发送设置加载失败');
    if (results[1].status === 'fulfilled') reminders.value = results[1].value;
    else if (!error.value) error.value = message(results[1].reason, '催办事项加载失败');
    if (route.query.sourceType === 'SESSION') {
      if (context.value?.canNotifySessions) { form.reminder = sessionId ? `SESSION:${sessionId}` : ''; startComposer('SESSION'); }
      else error.value = '当前账号没有发布训练和任务的权限，无法发送场次邮件提醒';
    } else if (typeof route.query.sourceType === 'string' && typeof route.query.sourceId === 'string') {
      form.reminder = `${route.query.sourceType}:${route.query.sourceId}`; startComposer('REMINDER');
    } else if (context.value?.canCompose || context.value?.canNotifySessions || businessReminders.value.length) startComposer(defaultComposerKind());
  } finally {
    if (!disposed && typeof route.query.id === 'string') { openHistory(); void openDetail(route.query.id); }
  }
  if (!disposed) timer = setInterval(() => { if (!busy.value && historyOpen.value && !detailLoading.value) { void loadList(); if (detail.value) void openDetail(detail.value.id); } }, 30000);
});
onBeforeUnmount(() => {
  disposed = true; cancelSend(); window.removeEventListener('pagehide', cancelSend); listRevision++; detailRevision++;
  if (timer) clearInterval(timer);
  clearDetailImages();
  for (const images of Object.values(draftImages)) for (const image of images) URL.revokeObjectURL(image.url);
});
</script>

<template>
  <PageHeading eyebrow="邮件沟通" title="通知与催办">
    <div class="notification-actions">
      <RouterLink class="secondary-button" to="/inbox">消息待办</RouterLink>
      <button ref="historyTrigger" class="secondary-button" type="button" :disabled="busy || sendPending" @click="openHistory()">我的发送记录</button>
    </div>
  </PageHeading>
  <nav v-if="composer" class="section-tabs adaptive-tabs" aria-label="邮件类型">
    <button v-if="context?.canCompose" type="button" :aria-pressed="form.kind === 'NOTICE'" :disabled="busy || sendPending" @click="startComposer('NOTICE')"><IconMail :size="18" :stroke-width="1.7" aria-hidden="true" />普通邮件</button>
    <button v-if="context?.canNotifySessions" type="button" :aria-pressed="form.kind === 'SESSION'" :disabled="busy || sendPending" @click="startComposer('SESSION')"><IconCalendarCheck :size="18" :stroke-width="1.7" aria-hidden="true" />训练与任务提醒</button>
    <button v-if="businessReminders.length" type="button" :aria-pressed="form.kind === 'REMINDER'" :disabled="busy || sendPending" @click="startComposer('REMINDER')"><IconBell :size="18" :stroke-width="1.7" aria-hidden="true" />事项催办</button>
  </nav>
  <p v-if="error && !historyOpen" class="alert error" role="alert">{{ error }}</p>
  <p v-if="notice" class="alert success" role="status">{{ notice }}</p>
  <p v-if="context && !context.mailEnabled" class="alert error" role="status">邮件服务尚未启用，请联系管理员完成邮箱配置后发送。</p>
  <section v-if="composer" class="panel notification-composer" aria-label="编写邮件">
    <form @submit.prevent="buildPreview">
      <fieldset :disabled="busy || sendPending" class="observer-fieldset">
        <label v-if="form.kind !== 'NOTICE'" class="field-label"><span>{{ form.kind === 'SESSION' ? '训练或任务场次' : '催办事项' }}</span><select v-model="form.reminder" required><option value="">{{ form.kind === 'SESSION' ? '请选择需要提醒的场次' : '请选择待办' }}</option><optgroup v-for="group in reminderGroups" :key="group.sourceType" :label="`${group.label}（${group.items.length}）`"><option v-for="r in group.items" :key="`${r.sourceType}:${r.id}`" :value="`${r.sourceType}:${r.id}`">{{ reminderLabels.get(`${r.sourceType}:${r.id}`) }}</option></optgroup></select><small>{{ form.kind === 'SESSION' ? '按本场参加名单生成邮件，排除已批准请假、考勤登记为请假及无有效邮箱的人员。同一场次相同安排对相同收件人 24 小时内不重复提醒。' : '按当前审批关系确定收件人，同一事项 24 小时内不重复催办。' }}</small></label>
        <MailTemplatePicker :kind="form.kind" :title="editorCopy.title" :body="editorCopy.body" @apply="applyTemplate" />
        <label class="field-label"><span>{{ form.kind === 'NOTICE' ? '邮件主题' : '邮件主题（选填）' }}</span>
          <input v-model="editorCopy.title" maxlength="120" :required="form.kind === 'NOTICE'"
            :placeholder="form.kind === 'NOTICE' ? '填写本次邮件的主题' : '留空时使用系统主题'" />
        </label>
        <label class="field-label"><span>{{ form.kind === 'NOTICE' ? '邮件正文' : '补充说明（选填）' }}</span>
          <textarea v-model="editorCopy.body" rows="5" maxlength="4000" :required="form.kind === 'NOTICE' && !selectedImages.length"
            :placeholder="form.kind === 'NOTICE' ? '说明需要完成的工作、时间和联系方法' : '补充集合要求、待办说明或联系方法'" />
          <small v-if="form.kind !== 'NOTICE'">系统会自动附上场次或事项信息，补充说明显示在其下方。</small>
        </label>
        <div class="notification-image-picker">
          <div class="notification-actions">
            <input ref="imageInput" type="file" accept="image/jpeg,image/png,image/gif,.jpg,.jpeg,.png,.gif" multiple hidden @change="addImages" />
            <button class="secondary-button compact" type="button" aria-describedby="notification-image-hint"
              :disabled="selectedImages.length >= maxImages" @click="imageInput?.click()">
              <IconPhoto aria-hidden="true" />添加图片
            </button>
            <span v-if="selectedImages.length" class="muted" role="status">已选 {{ selectedImages.length }} / {{ maxImages }} 张</span>
          </div>
          <small id="notification-image-hint">
            JPG、PNG、GIF，最多 {{ maxImages }} 张。
            <template v-if="imageLimits">每张 ≤ {{ imageLimits.maxImageMiB }} MiB，共 ≤ {{ imageLimits.maxTotalMiB }} MiB。</template>
          </small>
          <p v-if="imageError" class="alert error" role="alert">{{ imageError }}</p>
          <ul v-if="selectedImages.length" class="notification-image-selections" aria-label="已选图片">
            <li v-for="image in selectedImages" :key="image.url">
              <img :src="image.url" alt="" />
              <span>{{ image.filename }}</span>
              <button class="secondary-button compact" type="button" :aria-label="`移除 ${image.filename}`" @click="removeImage(image)"><IconX aria-hidden="true" />移除</button>
            </li>
          </ul>
        </div>
        <template v-if="form.kind === 'NOTICE'">
          <div class="notification-recipient-heading"><strong>收件人 · 已选 {{ form.recipientIds.length }} 人</strong><div class="notification-actions"><button class="primary-button notification-bulk-button" type="button" @click="selectFiltered"><IconChecks aria-hidden="true" />全选</button><button class="secondary-button notification-bulk-button notification-clear-button" type="button" @click="form.recipientIds = []"><IconX aria-hidden="true" />清空选择</button></div></div>
          <div class="form-columns"><label class="field-label"><span>搜索队员</span><input v-model="form.search" placeholder="按姓名查找" /></label><label class="field-label"><span>按组织筛选</span><select v-model="form.group"><option value="">全部可发送队员</option><option v-for="g in context?.groups" :key="`${g.kind}:${g.id}`" :value="`${g.kind}:${g.id}`">{{ g.name }}</option></select></label></div>
          <div class="notification-recipients" aria-label="可选择收件人">
            <label v-for="m in filteredMembers" :key="m.id" class="notification-recipient" :class="{ selected: selected.has(m.id) }"><input type="checkbox" :checked="selected.has(m.id)" @change="chooseMember(m.id)" /><span><strong>{{ m.displayName }}</strong><small>{{ m.email || '未填写有效邮箱' }}</small></span></label>
            <p v-if="!filteredMembers.length" class="muted">当前筛选下没有已填写有效格式邮箱的队员。</p>
          </div>
          <p class="muted">仅列出管理范围内邮箱格式有效的队员，请核对收件地址。</p>
        </template>
        <section v-if="form.kind !== 'NOTICE' && selectedReminder" class="notification-reminder-summary" aria-label="所选事项信息" aria-live="polite">
          <div class="notification-reminder-heading"><strong>{{ notificationSourceLabels[selectedReminder.sourceType] }} · 已选择的事项</strong><span v-if="reminderStage(selectedReminder)" class="status-pill">{{ reminderStage(selectedReminder) }}</span></div>
          <dl><div v-for="field in reminderSummaryFields(selectedReminder)" :key="field.label"><dt>{{ field.label }}</dt><dd>{{ field.value }}</dd></div></dl>
        </section>
        <div class="notification-options" :class="{ 'notification-session-options': form.kind === 'SESSION' }">
          <label v-if="form.kind !== 'SESSION'" class="field-label"><span>截止时间（选填）</span><ChineseDateInput v-model="form.dueAt" type="datetime-local" /></label>
          <div class="notification-sender"><span>发件邮箱</span><strong>{{ context?.from || '尚未配置' }}</strong><small>{{ context?.mailEnabled ? '通过队伍邮箱发送' : '邮件服务未启用' }}</small></div>
        </div>
        <div class="notification-options">
          <label class="field-label"><span>发送方式</span><select v-model="form.sendMode"><option value="NOW">立即发送</option><option value="SCHEDULED">定时发送</option></select></label>
          <label v-if="form.sendMode === 'SCHEDULED'" class="field-label"><span>计划发送时间（北京时间）</span><ChineseDateInput v-model="form.scheduledLocal" type="datetime-local" required /><small>预约后由服务器到点处理，可以关闭页面。</small></label>
        </div>
        <button class="primary-button notification-preview-button" type="submit" :disabled="!context?.mailEnabled"><IconEye aria-hidden="true" />{{ busy ? '正在处理…' : '预览邮件与收件人' }}</button>
      </fieldset>
    </form>
    <section v-if="preview" ref="previewPanel" class="notification-preview" aria-labelledby="notification-preview-title" tabindex="-1">
      <div class="notification-preview-heading"><h3 id="notification-preview-title">发送预览</h3></div>

      <article class="notification-email-paper" aria-label="邮件正文预览">
        <header class="notification-email-header">
          <span class="notification-preview-icon" aria-hidden="true"><IconMail /></span>
          <div><p class="notification-preview-kicker">邮件主题</p><h4>{{ previewEmail.subject }}</h4></div>
        </header>
        <div class="notification-email-from"><span>发件人</span><strong>{{ previewEmail.fromName }}</strong><span>{{ previewEmail.fromAddress }}</span></div>
        <div v-if="preview.scheduledAt" class="notification-email-from"><span>计划发送（北京时间）</span><strong>{{ timeText(preview.scheduledAt) }}</strong></div>
        <p v-if="preview.emailPreview?.personalizedLinks" class="notification-email-personalized">以下展示{{ preview.emailPreview.recipientName }}收到的正文；其他队员的办理入口会根据其权限生成。</p>
        <div class="notification-email-text" tabindex="0" aria-label="邮件正文">
          <p v-if="previewEmail.text">{{ previewEmail.text }}</p>
          <ul v-if="selectedImages.length" class="notification-inline-images" aria-label="邮件中的图片">
            <li v-for="image in selectedImages" :key="image.url"><img :src="image.url" :alt="image.filename" /></li>
          </ul>
        </div>
      </article>

      <section class="notification-delivery-section" aria-labelledby="notification-delivery-title">
        <div class="notification-delivery-heading"><div><h4 id="notification-delivery-title"><IconUsers aria-hidden="true" />收件对象</h4><p>下列 {{ preview.emailCount }} 名队员将各自收到一封邮件。</p></div><span class="notification-delivery-count">{{ preview.emailCount }} 人</span></div>
        <ul v-if="deliveryRecipients.length" class="notification-delivery-list" aria-label="将收到邮件的队员" tabindex="0">
          <li v-for="member in deliveryRecipients" :key="member.id"><span class="notification-recipient-avatar" aria-hidden="true">{{ member.displayName.slice(-2) }}</span><div><strong>{{ member.displayName }}</strong><span>{{ member.email }}</span></div><span class="notification-recipient-state">本次发送</span></li>
        </ul>
        <p v-else class="muted">当前没有可发送的收件人，请返回检查邮箱信息。</p>
        <div v-if="skippedRecipients.length" class="notification-skipped-section">
          <h5>本次不会发送 · {{ skippedRecipients.length }} 人</h5><p>以下队员未填写有效邮箱，本次将跳过。</p>
          <ul aria-label="不会收到邮件的队员"><li v-for="member in skippedRecipients" :key="member.id"><strong>{{ member.displayName }}</strong><span>无有效邮箱</span></li></ul>
        </div>
        <div v-if="preview.sessionSummary" class="notification-session-summary" aria-label="场次收件人核对">
          <span>本场有效名单 <strong>{{ preview.sessionSummary.totalParticipants }} 人</strong></span>
          <span>排除已批准请假 <strong>{{ preview.sessionSummary.approvedLeaveCount }} 人</strong></span>
          <span>排除考勤登记请假 <strong>{{ preview.sessionSummary.recordedLeaveCount }} 人</strong></span>
          <span>排除无有效邮箱 <strong>{{ preview.sessionSummary.missingEmailCount }} 人</strong></span>
        </div>
      </section>

      <footer class="notification-preview-footer">
        <p v-if="preview.coolingUntil" class="alert error">同一事项与已有邮件的发送时间间隔不足 24 小时，可安排在 {{ timeText(preview.coolingUntil) }} 后发送。</p>
        <button class="primary-button featured-action notification-send-button" :class="{ pending: sendPending }" type="button" :disabled="busy || !context?.mailEnabled || !preview.emailCount || Boolean(preview.coolingUntil)" @click="send">
          <span v-if="sendPending" class="notification-send-progress" aria-hidden="true" :style="{ transform: `scaleX(${sendProgress})` }"></span>
          <span class="notification-send-label" aria-live="polite">{{ sendPending ? `${sendSeconds} 秒后${preview.scheduledAt ? '提交预约' : '发送'}` : busy ? '正在提交…' : `确认${preview.scheduledAt ? '预约' : '发送'} ${preview.emailCount} 封邮件` }}</span><strong v-if="sendPending" class="notification-send-undo">{{ preview.scheduledAt ? '撤销提交' : '撤销发送' }}</strong>
        </button>
        <p class="notification-send-hint muted" role="status">{{ sendPending ? '尚未提交。点击进度按钮或离开页面可撤销。' : preview.scheduledAt ? '确认后有 3 秒撤销时间。预约成功后可在发送记录中管理。' : '点击确认后有 3 秒撤销时间，倒计时结束才提交发送。' }}</p>
      </footer>
    </section>
  </section>

  <div v-if="historyOpen" class="modal-backdrop" @click.self="closeHistory" @keydown="historyKeydown">
    <section ref="historyDialog" class="modal-card notification-history-dialog" role="dialog" aria-modal="true" aria-labelledby="notification-history-title" tabindex="-1">
      <div class="modal-heading"><div><h3 id="notification-history-title">我的发送记录</h3></div><button class="secondary-button compact" type="button" :disabled="busy" aria-label="关闭发送记录" @click="closeHistory">关闭</button></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
  <section v-if="detailLoading || detail" class="panel notification-detail" aria-label="通知详情">
    <p v-if="detailLoading && !detail" class="muted" role="status">正在读取通知详情…</p>
    <template v-else-if="detail">
      <div class="panel-heading"><div><h3>{{ detail.title }}</h3><p class="muted">{{ detail.senderName }} · {{ timeText(detail.createdAt) }}</p></div><button class="secondary-button compact" type="button" :disabled="busy" @click="router.replace('/notifications')">关闭详情</button></div>
      <p v-if="detail.body" class="notification-body">{{ detail.body }}</p>
      <ul v-if="detailImages.length" class="notification-inline-images" aria-label="已发送的图片">
        <li v-for="image in detailImages" :key="image.url"><img :src="image.url" :alt="image.filename" /></li>
      </ul>
      <p v-else-if="detailImageError" class="muted" role="status">图片加载失败。<button class="text-button" type="button" @click="loadDetailImages(detail)">重试加载图片</button></p>
      <p v-else-if="detail.images?.length" class="muted" role="status">正在加载已发送的图片…</p>
      <p v-if="detail.dueAt">截止时间：{{ timeText(detail.dueAt) }}</p>
      <p v-if="detail.scheduledAt">计划发送（北京时间）{{ timeText(detail.scheduledAt) }}</p>
      <p v-if="detail.cancelledAt" class="muted">预约已于 {{ timeText(detail.cancelledAt) }} 取消。</p>
      <div class="notification-actions"><RouterLink v-if="detail.sourceType" class="secondary-button" :to="notificationSourceLink(detail.sourceType, detail.sourceId)">{{ detail.sourceType === 'SESSION' ? '查看本场训练或任务' : `前往办理${notificationSourceLabels[detail.sourceType]}` }}</RouterLink><button v-if="detail.canCancel" class="secondary-button" type="button" :disabled="busy" @click="cancelScheduled">取消预约</button><button v-if="canRetry" class="secondary-button" type="button" :disabled="busy" @click="retry">重试失败邮件</button></div>
      <p class="muted notification-status-hint">“已提交邮件服务器”表示发件服务器已接受，不代表对方已收到或阅读。失败邮件重试间隔至少一分钟；结果不确定的邮件不自动重发。</p>
      <div class="data-table-wrap"><table class="data-table"><caption class="notification-table-caption">收件人与投递记录</caption><thead><tr><th>队员</th><th>邮件状态</th></tr></thead><tbody><tr v-for="r in detail.recipients" :key="r.id"><td><strong>{{ r.displayName }}</strong><small>{{ r.email || '未记录邮件地址' }}</small></td><td>{{ emailStatusLabels[r.emailStatus] }}<small v-if="r.emailReason">{{ emailReasonLabels[r.emailReason] || '请联系管理员核查' }}</small></td></tr></tbody></table></div>
    </template>
  </section>

  <section class="panel notification-list-panel">
    <div class="panel-heading"><h4>发送记录列表</h4><button class="secondary-button compact" type="button" :disabled="loading || busy" @click="loadList">刷新</button></div>
    <p v-if="loading" class="muted" role="status">正在读取发送记录…</p>
    <EmptyState v-else-if="!items.length" title="还没有发送记录" description="发送邮件后，可在这里查看收件人和投递结果。" />
    <div v-else class="notification-list"><button v-for="n in items" :key="n.id" class="notification-list-item" type="button" @click="router.replace({ path: '/notifications', query: { id: n.id } })"><span><strong>{{ n.title }}</strong><small>{{ n.senderName }} · {{ timeText(n.createdAt) }}</small><small v-if="n.cancelledAt">预约已取消</small><small v-else-if="n.scheduledAt">计划发送 {{ timeText(n.scheduledAt) }}</small></span><span class="notification-list-counts">{{ n.total }} 名收件人<small>已提交 {{ n.submitted }} · 等待 {{ n.queued }} · 失败 {{ n.failed }} · 不确定 {{ n.uncertain }}</small></span></button></div>
    <div class="notification-pagination"><button class="secondary-button compact" type="button" :disabled="loading || page <= 1" @click="page--; loadList()">上一页</button><span>第 {{ page }} 页</span><button class="secondary-button compact" type="button" :disabled="loading || !hasMore" @click="page++; loadList()">下一页</button></div>
  </section>
    </section>
  </div>
</template>

<style scoped>
.notification-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
@media (max-width: 680px) {
  .page-tools .notification-actions { width: 100%; }
  .page-tools .notification-actions > * { flex: 1; }
}
.notification-reminder-summary { min-width: 0; padding: 18px; color: var(--ink); border: 1px solid var(--line); border-radius: 10px; background: var(--surface-raised); }
.notification-reminder-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.notification-reminder-summary dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 24px; margin: 16px 0 0; }
.notification-reminder-summary dl > div { min-width: 0; }
.notification-reminder-summary dt { color: var(--muted); font-size: 12px; }
.notification-reminder-summary dd { margin: 4px 0 0; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
@media (max-width: 600px) { .notification-reminder-summary dl { grid-template-columns: minmax(0, 1fr); } }
.notification-history-dialog { width: 100%; max-width: 1000px; max-height: calc(100dvh - 48px); overflow-y: auto; color: var(--ink); background: var(--surface); }
.notification-history-dialog > .modal-heading { position: sticky; top: 0; z-index: 1; padding-bottom: 16px; background: var(--surface); }
.notification-history-dialog .notification-list-panel { margin-bottom: 0; }
.notification-actions .text-button,.notification-list-panel .text-button { color: var(--muted); }
.notification-composer .muted,.notification-detail .muted,.notification-list-panel .muted { color: var(--muted); }
.notification-detail th { color: var(--ink); background: var(--surface-raised); }
.notification-composer,.notification-detail { margin-bottom: 22px; }
.notification-composer .field-label > small { color: var(--muted); line-height: 1.7; }
.notification-image-picker { display: grid; gap: 10px; min-width: 0; }
.notification-image-picker > small { color: var(--muted); line-height: 1.7; }
.notification-image-picker > .alert { margin: 0; overflow-wrap: anywhere; }
.notification-image-selections {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 190px));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.notification-image-selections li {
  display: grid;
  justify-items: start;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface-raised);
}
.notification-image-selections img { width: 100%; height: 94px; display: block; object-fit: contain; background: var(--surface); border-radius: 5px; }
.notification-image-selections li > span { max-width: 100%; font-size: 13px; color: var(--ink); overflow-wrap: anywhere; }
.notification-inline-images { display: grid; gap: 14px; margin: 14px 0 0; padding: 0; list-style: none; }
.notification-inline-images:first-child { margin-top: 0; }
.notification-inline-images img { display: block; max-width: 100%; height: auto; }
.notification-detail .notification-inline-images { margin-bottom: 16px; }
.notification-detail .panel-heading>div,.notification-composer .panel-heading>div { min-width: 0; }
.notification-detail h3,.notification-preview h3 { overflow-wrap: anywhere; }
.notification-composer form { display: grid; gap: 18px; }
.notification-composer fieldset { display: grid; gap: var(--section-gap); min-width: 0; }
.notification-composer .field-label { margin-block: 0; }
.notification-composer .notification-image-picker { margin-block: 0; }
.notification-options { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 16px; align-items: end; }
.notification-options.notification-session-options { grid-template-columns: minmax(0,1fr); }
.notification-sender { display: grid; gap: 6px; padding: 12px 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface-raised); color: var(--ink); overflow-wrap: anywhere; }
.notification-sender span,.notification-sender small { color: var(--muted); font-size: 13px; }
.notification-recipient-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
.notification-composer .notification-bulk-button { min-height: 44px; padding: 10px 16px; font-size: 14px; font-weight: 700; }
.notification-composer .notification-preview-button { min-height: 48px; font-size: 15px; font-weight: 700; }
.notification-recipient-heading .notification-clear-button { color: var(--navy-900); background: var(--action-tint); border-color: var(--navy-900); }
.notification-recipient-heading .notification-clear-button:hover:not(:disabled) { color: var(--ink); background: var(--surface-raised); border-color: var(--navy-900); }
.notification-composer :is(.notification-bulk-button,.notification-preview-button):focus-visible { outline: 3px solid var(--navy-900); outline-offset: 3px; }
.notification-recipients { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 10px; max-height: 300px; overflow-y: auto; padding: 3px; }
.notification-recipient { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink); cursor: pointer; min-width: 0; }
.notification-recipient.selected { border-color: var(--navy-900); background: var(--surface-raised); }
.notification-recipient input { flex: 0 0 20px; width: 20px; height: 20px; }
.notification-recipient span { min-width: 0; overflow-wrap: anywhere; }
.notification-recipient small,.notification-preview small,.notification-list-item small,.notification-detail td small { display: block; color: var(--muted); margin-top: 4px; }
.notification-preview { display: grid; gap: 24px; margin-top: 28px; padding: 24px; border: 1px solid var(--line); background: var(--surface-raised); border-radius: 12px; scroll-margin-top: 20px; }
.notification-preview-heading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 20px; }
.notification-preview-heading h3 { margin: 0; font-size: 18px; color: var(--ink); }
.notification-preview-heading > span { font-size: 13px; color: var(--muted); }
.notification-email-paper { min-width: 0; overflow: hidden; border: 1px solid var(--line); border-radius: 10px; color: var(--ink); background: var(--surface); }
.notification-email-header { display: flex; align-items: flex-start; gap: 14px; padding: 24px 24px 16px; }
.notification-email-header > div { min-width: 0; }
.notification-preview-icon { display: grid; place-items: center; flex: 0 0 38px; width: 38px; height: 38px; border: 1px solid var(--line); border-radius: 9px; color: var(--ink); background: var(--surface-raised); }
.notification-preview-icon svg { width: 20px; height: 20px; }
.notification-email-header .notification-preview-kicker { margin: 0 0 7px; font-size: 12px; color: var(--muted); }
.notification-email-header h4 { margin: 0; font-size: 18px; line-height: 1.6; color: var(--ink); overflow-wrap: anywhere; }
.notification-email-from { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; padding: 0 24px 18px; border-bottom: 1px solid var(--line); font-size: 13px; overflow-wrap: anywhere; }
.notification-email-from > span { color: var(--muted); }
.notification-email-personalized { margin: 0; padding: 14px 24px 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.notification-email-text { max-height: 520px; overflow: auto; padding: 24px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 15px; line-height: 1.9; color: var(--ink); }
.notification-email-text > p { margin: 0; }
.notification-delivery-section { min-width: 0; }
.notification-delivery-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.notification-delivery-heading h4 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; color: var(--ink); }
.notification-delivery-heading svg { width: 20px; height: 20px; }
.notification-delivery-heading p { margin: 7px 0 0; font-size: 13px; line-height: 1.7; color: var(--muted); }
.notification-delivery-count { flex-shrink: 0; padding: 5px 10px; border: 1px solid var(--line); border-radius: 7px; color: var(--ink); background: var(--surface); font-size: 13px; font-weight: 600; }
.notification-delivery-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; max-height: 320px; overflow: auto; margin: 16px 0 0; padding: 0; list-style: none; }
.notification-delivery-list li { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 14px; border: 1px solid var(--line); border-radius: 9px; color: var(--ink); background: var(--surface); }
.notification-recipient-avatar { display: grid; place-items: center; flex: 0 0 36px; width: 36px; height: 36px; border-radius: 50%; font-size: 12px; color: var(--ink); background: var(--surface-raised); }
.notification-delivery-list li > div { display: grid; gap: 5px; min-width: 0; overflow-wrap: anywhere; }
.notification-delivery-list strong { font-size: 14px; }
.notification-delivery-list li > div > span { color: var(--muted); font-size: 12px; }
.notification-recipient-state { flex-shrink: 0; margin-left: auto; font-size: 12px; color: var(--muted); }
.notification-skipped-section { margin-top: 16px; padding: 14px 16px; border: 1px dashed var(--line); border-radius: 9px; color: var(--muted); }
.notification-skipped-section h5 { margin: 0; font-size: 13px; }
.notification-skipped-section p { margin: 6px 0 0; font-size: 12px; line-height: 1.7; }
.notification-skipped-section ul { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 12px 0 0; padding: 0; list-style: none; }
.notification-skipped-section li { display: flex; flex-wrap: wrap; gap: 5px 10px; font-size: 12px; overflow-wrap: anywhere; }
.notification-preview-footer { padding-top: 20px; border-top: 1px solid var(--line); }
.notification-preview-footer > .alert { margin-top: 0; }
.notification-email-text:focus-visible,.notification-delivery-list:focus-visible { outline: 2px solid var(--action-accent); outline-offset: -2px; }
.notification-session-summary { display: flex; flex-wrap: wrap; gap: 10px 20px; margin-bottom: 18px; padding: 14px; border: 1px solid var(--control-border); border-radius: 8px; color: var(--ink); background: var(--surface); }
.notification-body { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); line-height: 1.8; }
.notification-preview .notification-send-button { min-height: 48px; min-width: min(100%, 300px); }
.notification-preview .notification-send-button.pending { position: relative; isolation: isolate; overflow: hidden; flex-wrap: wrap; gap: 8px 20px; color: var(--ink); background: color-mix(in srgb, var(--surface-raised, var(--surface)) 85%, var(--muted)); border-color: var(--control-border); cursor: pointer; }
.notification-send-progress { position: absolute; inset: 0; z-index: -1; background: color-mix(in srgb, var(--muted) 25%, transparent); border-bottom: 3px solid var(--navy-900); transform-origin: left; pointer-events: none; }
.notification-send-undo { color: var(--ink); text-decoration: underline; text-decoration-color: var(--navy-900); text-underline-offset: 3px; }
.notification-send-hint { margin-bottom: 0; font-size: 13px; line-height: 1.7; }
.notification-status-hint { margin-top: 20px; line-height: 1.7; }
.notification-table-caption { text-align: left; color: var(--ink); padding: 12px 0; font-weight: 600; }
.notification-list { display: grid; }
.notification-list-item { display: flex; align-items: center; justify-content: space-between; gap: 20px; width: 100%; padding: 20px 4px; border: 0; border-bottom: 1px solid var(--line); background: var(--surface); color: var(--ink); text-align: left; overflow-wrap: anywhere; }
.notification-list-item:hover { background: var(--surface-raised); }
.notification-list-item > span { min-width: 0; }
.notification-list-counts { text-align: right; }
.notification-pagination { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: 12px; margin-top: 18px; }
.notification-list-panel [aria-pressed="true"] { border-color: var(--navy-900); background: var(--surface-raised); }
@media(max-width:900px) { .notification-options,.notification-recipients { grid-template-columns: repeat(2,minmax(0,1fr)); } }
@media(max-width:600px) {
  .notification-preview { gap: 20px; }
  .notification-email-header { padding: 18px 16px 14px; gap: 10px; }
  .notification-email-header h4 { font-size: 16px; }
  .notification-email-from { padding: 0 16px 16px; }
  .notification-email-personalized { padding: 12px 16px 0; }
  .notification-email-text { padding: 18px 16px; font-size: 15px; }
  .notification-delivery-list { grid-template-columns: minmax(0,1fr); }
  .notification-delivery-list li { flex-wrap: wrap; }
  .notification-recipient-state { margin-left: 48px; }
  .notification-preview .notification-send-button { width: 100%; }
}
@media(max-width:600px) { .notification-options,.notification-recipients { grid-template-columns: minmax(0,1fr); } .notification-recipient-heading .notification-actions { width: 100%; } .notification-recipient-heading .notification-bulk-button { flex: 1 1 130px; } .notification-list-item { flex-direction: column; align-items: flex-start; gap: 12px; } .notification-list-counts { text-align: left; } .notification-preview { padding: 14px; } }
</style>
