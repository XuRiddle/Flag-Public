<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { sessionTimeLabel } from '../training-schedule';
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../api';
import { scheduleType, type ScheduledSession } from '../training-schedule';
import type { LeaveRoutingContext } from '../types';
const props = defineProps<{ training: ScheduledSession }>();
const emit = defineEmits<{ close: []; submitted: [message: string] }>();
const dialog = ref<HTMLElement | null>(null), routing = ref<LeaveRoutingContext | null>(null);
const loading = ref(true), saving = ref(false), available = ref(false), error = ref('');
const leaveType = ref('PRIVATE'), reason = ref('');
let disposed = false, previousFocus: HTMLElement | null = null;
async function load() {
  loading.value = true; available.value = false; error.value = '';
  try {
    const [options, context] = await Promise.all([
      api<{ id: string }[]>('/leaves/training-options'),
      api<LeaveRoutingContext>(`/leaves/routing-context?trainingSessionId=${encodeURIComponent(props.training.id)}`),
    ]);
    if (disposed) return;
    routing.value = context;
    available.value = options.some((option) => option.id === props.training.id) && context.available;
    if (!available.value) error.value = context.blockingReason || '此场次目前不能申请请假，可能已有申请或参训安排发生变化，请刷新排期。';
  } catch (failure) { if (!disposed) error.value = failure instanceof Error ? failure.message : '审批关系读取失败'; }
  finally { if (!disposed) loading.value = false; }
}
async function submit() {
  if (saving.value || loading.value || !available.value || !routing.value?.available) return;
  const text = reason.value.trim();
  if (text.length < 4 || text.length > 500) { error.value = '请填写 4 至 500 字的请假原因'; return; }
  saving.value = true; error.value = '';
  try {
    const result = await api<{ message: string }>('/leaves', { method: 'POST', body: JSON.stringify({ trainingSessionId: props.training.id, leaveType: leaveType.value, reason: text }) });
    if (!disposed) emit('submitted', result.message);
  } catch (failure) { if (!disposed) error.value = failure instanceof Error ? failure.message : '提交失败，请核对申请状态后重试'; }
  finally { if (!disposed) saving.value = false; }
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !saving.value) { event.preventDefault(); emit('close'); return; }
  if (event.key !== 'Tab' || !dialog.value) return;
  const items = [...dialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),textarea:not(:disabled)')];
  if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === dialog.value)) { event.preventDefault(); items.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
}
onMounted(() => { previousFocus = document.activeElement as HTMLElement; void nextTick(() => dialog.value?.focus()); void load(); });
onBeforeUnmount(() => { disposed = true; previousFocus?.focus(); });
</script>
<template>
  <div class="modal-backdrop" @keydown="keydown" @click.self="!saving && emit('close')">
    <form ref="dialog" class="modal-card schedule-leave-dialog" role="dialog" aria-modal="true" aria-labelledby="schedule-leave-title" tabindex="-1" @submit.prevent="submit">
      <div class="modal-heading"><div><p class="eyebrow">本场训练请假</p><h3 id="schedule-leave-title">{{ training.name }}</h3></div><button type="button" :disabled="saving" aria-label="关闭请假窗口" @click="emit('close')">×</button></div>
      <p class="form-note">{{ formatChineseDate(training.sessionDate) }} · {{ scheduleType(training) }} · {{ sessionTimeLabel(training) }}<br />{{ training.location || '集合地点待定' }}</p>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <p v-if="loading" class="muted" role="status">正在核对参训资格与审批关系…</p>
      <button v-else-if="!available" class="secondary-button" type="button" @click="load">重新核对资格与审批关系</button>
      <div v-else-if="routing?.available" class="form-note schedule-leave-routing"><strong>审批路由：{{ routing.routingLabel }}</strong><span>{{ routing.eligibleApproverNames.length ? `本次审批人：${routing.eligibleApproverNames.join('、')}` : '当前暂无有效审批人，可先提交，配置后进入负责人待办。' }}</span></div>
      <fieldset :disabled="loading || saving || !available" class="observer-fieldset">
        <label class="field-label"><span>请假类型</span><select v-model="leaveType"><option value="PUBLIC">公假</option><option value="PRIVATE">私假</option><option value="SICK">病假</option><option value="PERSONAL">事假</option></select></label>
        <label class="field-label"><span>请假原因</span><textarea v-model="reason" rows="5" minlength="4" maxlength="500" required placeholder="请准确说明无法参训的原因" /></label>
      </fieldset>
      <div class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="emit('close')">取消</button><button class="primary-button" type="submit" :disabled="loading || saving || !available">{{ saving ? '正在提交…' : '提交本场请假' }}</button></div>
    </form>
  </div>
</template>
<style scoped>
.schedule-leave-dialog { color: var(--ink); background: var(--surface); }.schedule-leave-dialog h3 { overflow-wrap: anywhere; }.schedule-leave-routing { display: grid; gap: 8px; }.schedule-leave-dialog .observer-fieldset { display: grid; gap: 16px; }.schedule-leave-dialog textarea { min-width: 0; max-width: 100%; }
@media(max-width:680px) { .schedule-leave-dialog :is(select,textarea) { font-size: 16px; } }
</style>
