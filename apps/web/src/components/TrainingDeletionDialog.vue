<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, session as authSession } from '../api';
import type { AttendanceSessionType } from '../attendance-navigation';
import { trainingPeriodLabels, type TrainingPeriod } from '../training-planner';
import { taskSizeLabels, type TaskSize } from '../task-planner';

const props = defineProps<{ session: { id: string; name: string; sessionDate: string; sessionType: AttendanceSessionType } }>();
const emit = defineEmits<{ close: []; deleted: [message: string] }>();
interface DeletionPreview {
  sessionId: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod | 'TASK';
  leaveCount: number; cancellationCount: number; attendanceCount: number;
  taskSize?: TaskSize | null; participantCount?: number;
  pendingDeduction?: number; pendingReward?: number;
  leaveRefundPoints?: number; attendanceRefundPoints?: number; revision: string;
}
const preview = ref<DeletionPreview | null>(null);
const taskSession = computed(() => props.session.sessionType === 'TASK');
const sessionKind = computed(() => taskSession.value ? '任务' : '训练');
const periodLabel = computed(() => {
  const item = preview.value;
  if (!item) return '';
  if (taskSession.value) return item.taskSize ? taskSizeLabels[item.taskSize] : '任务';
  return item.trainingPeriod === 'TASK' ? '' : trainingPeriodLabels[item.trainingPeriod];
});
const loading = ref(false);
const deleting = ref(false);
const deletionPending = ref(false);
const deletionProgress = ref(0);
const confirmed = ref(false);
const error = ref('');
const dialog = ref<HTMLElement | null>(null);
const confirmButton = ref<HTMLButtonElement | null>(null);
const undoButton = ref<HTMLButtonElement | null>(null);
const deletionDelayMs = 3000;
const deletionSeconds = computed(() => Math.max(1, Math.ceil(deletionDelayMs / 1000 * (1 - deletionProgress.value))));
const canDelete = computed(() => Boolean(preview.value && confirmed.value && !loading.value && !deleting.value && !deletionPending.value));
let deletionTimer: ReturnType<typeof setTimeout> | undefined;
let deletionClock: ReturnType<typeof setInterval> | undefined;
let requestVersion = 0;
let previousFocus: HTMLElement | null = null;

async function loadPreview() {
  if (deleting.value) return;
  clearDeletionCountdown();
  const version = ++requestVersion;
  preview.value = null;
  confirmed.value = false;
  error.value = '';
  loading.value = true;
  try {
    const result = await api<DeletionPreview>(`/attendance/sessions/${props.session.id}/deletion-preview`);
    if (version === requestVersion) preview.value = result;
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '删除预览加载失败，请重试';
  } finally {
    if (version === requestVersion) loading.value = false;
  }
}

function clearDeletionCountdown() {
  clearTimeout(deletionTimer);
  clearInterval(deletionClock);
  deletionTimer = undefined;
  deletionClock = undefined;
  deletionPending.value = false;
  deletionProgress.value = 0;
}

function undoDeletion() {
  if (!deletionPending.value) return;
  clearDeletionCountdown();
  void nextTick(() => confirmButton.value?.focus());
}

function removeSession() {
  if (!canDelete.value || !preview.value || preview.value.sessionId !== props.session.id) return;
  const sessionId = props.session.id;
  const revision = preview.value.revision;
  const started = Date.now();
  deletionPending.value = true;
  error.value = '';
  deletionClock = setInterval(() => {
    deletionProgress.value = Math.min((Date.now() - started) / deletionDelayMs, 1);
  }, 30);
  // Keep the request local until the undo window ends; a completed deletion cannot be restored.
  deletionTimer = setTimeout(async () => {
    clearDeletionCountdown();
    if (props.session.id !== sessionId || preview.value?.sessionId !== sessionId || preview.value.revision !== revision) return;
    await commitDeletion(sessionId, revision);
  }, deletionDelayMs);
  void nextTick(() => { if (deletionPending.value) undoButton.value?.focus(); });
}

async function commitDeletion(sessionId: string, revision: string) {
  if (!canDelete.value || !preview.value) return;
  deleting.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/attendance/sessions/${sessionId}`, {
      method: 'DELETE', body: JSON.stringify({ revision, confirmation: `删除${sessionKind.value}` }),
    });
    preview.value = null;
    confirmed.value = false;
    emit('deleted', result.message);
  } catch (reason) {
    preview.value = null;
    confirmed.value = false;
    error.value = reason instanceof Error ? reason.message : `${sessionKind.value}抹除失败，请重新预览后重试`;
  } finally {
    deleting.value = false;
  }
}

function close() {
  if (deleting.value) return;
  clearDeletionCountdown();
  emit('close');
}
onMounted(async () => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await nextTick();
  dialog.value?.focus();
  await loadPreview();
});
onBeforeUnmount(() => { requestVersion++; clearDeletionCountdown(); previousFocus?.focus(); });
</script>

<template>
  <div class="modal-backdrop" @click.self="close" @keydown.esc.prevent="close">
    <form ref="dialog" class="modal-card training-deletion-dialog" role="dialog" aria-modal="true" aria-labelledby="training-deletion-title" tabindex="-1" @submit.prevent="removeSession">
      <div class="modal-heading">
        <div><p class="eyebrow">彻底抹除</p><h3 id="training-deletion-title">抹除“{{ preview?.name ?? session.name }}”</h3><p class="modal-subtitle">{{ formatChineseDate(preview?.sessionDate ?? session.sessionDate) }}<template v-if="periodLabel"> · {{ periodLabel }}</template></p></div>
        <button type="button" :aria-label="`关闭抹除${sessionKind}弹窗`" :disabled="deleting" @click="close">×</button>
      </div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <p v-if="loading" class="loading-panel compact" role="status">正在核对关联记录和计分…</p>
      <template v-if="preview">
        <p class="form-note warning-note">本场{{ sessionKind }}及下列关联记录将永久删除。请核对名称和日期。点击确认后有 3 秒撤销时间，抹除后无法在站内恢复。</p>
        <dl class="deletion-summary">
          <div v-if="taskSession"><dt>发布名单</dt><dd>{{ preview.participantCount }} 人</dd></div>
          <div v-if="!taskSession || preview.leaveCount"><dt>请假记录</dt><dd>{{ preview.leaveCount }} 条</dd></div>
          <div v-if="!taskSession || preview.cancellationCount"><dt>销假记录</dt><dd>{{ preview.cancellationCount }} 条</dd></div>
          <div><dt>考勤记录</dt><dd>{{ preview.attendanceCount }} 条</dd></div>
          <template v-if="authSession.user?.role === 'admin'">
            <div v-if="taskSession"><dt>清除待入账加分</dt><dd>{{ preview.pendingReward }} 分</dd></div>
            <div><dt>{{ taskSession ? '清除待入账扣分' : '清除预扣分' }}</dt><dd>{{ preview.pendingDeduction }} 分</dd></div>
            <div v-if="!taskSession || preview.leaveRefundPoints"><dt>返还请假扣分</dt><dd>{{ preview.leaveRefundPoints }} 分</dd></div>
            <div v-if="!taskSession || preview.attendanceRefundPoints"><dt>返还考勤扣分</dt><dd>{{ preview.attendanceRefundPoints }} 分</dd></div>
          </template>
        </dl>
        <p v-if="taskSession" class="form-note">抹除会清除待入账加减分，操作日志会保留。</p>
        <p v-else class="form-note">返还分数为本次合计，将退回对应队员。已返还的扣分不会重复返还，计分冲销和操作日志会保留。</p>
        <label class="deletion-confirmation"><input v-model="confirmed" type="checkbox" :disabled="deleting || deletionPending" />我已确认彻底抹除本场{{ sessionKind }}及关联记录</label>
      </template>
      <div class="modal-actions">
        <button class="secondary-button" type="button" :disabled="deleting" @click="close">返回</button>
        <button v-if="!preview && !loading" class="secondary-button" type="button" :disabled="deleting" @click="loadPreview">重新预览</button>
        <button v-if="deletionPending" ref="undoButton" class="deletion-countdown" type="button" title="3 秒内点击此按钮可撤销抹除" :aria-label="`${deletionSeconds} 秒后彻底抹除${sessionKind}，点击撤销`" @click="undoDeletion">
          <span class="deletion-progress" aria-hidden="true" :style="{ transform: `scaleX(${deletionProgress})` }"></span>
          <span aria-live="polite">{{ deletionSeconds }} 秒后彻底抹除</span><span class="deletion-undo-label">撤销</span>
        </button>
        <button v-else ref="confirmButton" class="secondary-button danger" type="submit" :disabled="!canDelete">{{ deleting ? '抹除中…' : '确认彻底抹除' }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.training-deletion-dialog { outline: none; }
.deletion-summary { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 18px 0; }
.deletion-summary > div { padding: 12px; border: 1px solid var(--line); border-radius: 8px; }
.deletion-summary dt { color: var(--muted); font-size: 12px; }
.deletion-summary dd { margin: 6px 0 0; font-size: 18px; font-weight: 600; }
.deletion-confirmation { display: flex; align-items: flex-start; gap: 8px; margin: 18px 0; line-height: 1.6; }
.deletion-confirmation input { flex: 0 0 auto; width: 16px; height: 16px; margin-top: 4px; }
.training-deletion-dialog .modal-actions { flex-wrap: wrap; }
.deletion-countdown { position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 14px; min-height: 44px; padding: 0 16px; border: 1px solid #c9cdd3; border-radius: 6px; background: #e5e7eb; color: #374151; font-weight: 600; white-space: nowrap; cursor: pointer; }
.deletion-countdown > span:not(.deletion-progress) { position: relative; z-index: 1; }
.deletion-progress { position: absolute; inset: 0; background: #b6bdc8; transform-origin: left; pointer-events: none; }
.deletion-undo-label { text-decoration: underline; font-weight: 700; }
</style>
