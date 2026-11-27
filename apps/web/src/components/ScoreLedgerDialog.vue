<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import EmptyState from './EmptyState.vue';

interface ScoreEvent {
  id: string;
  eventType: string;
  points: number;
  description: string;
  sourceType: string;
  occurredOn: string;
  policyVersion: string | null;
  createdByName: string | null;
  reversed: boolean;
  isPending?: boolean;
}

const props = defineProps<{
  member: { id: string; displayName: string; username: string };
  semesterName?: string;
  canManage: boolean;
}>();
const emit = defineEmits<{ close: []; changed: [message: string] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const events = ref<ScoreEvent[]>([]);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const reversingId = ref('');
let requestVersion = 0;
let previousFocus: HTMLElement | null = null;
let previousScroll = { x: 0, y: 0 };
let previousOverflow = { root: '', body: '' };

function formatPoints(points: number) {
  return `${points > 0 ? '+' : ''}${points}`;
}

// 入账状态与分值符号独立展示；制度汇总由调用页面提供，不在流水中重新计分。
function eventStatus(event: ScoreEvent) {
  if (event.isPending) return event.points < 0 ? '预扣 · 未入账' : event.points > 0 ? '预加 · 未入账' : '待入账';
  if (event.reversed) return '已冲销';
  if (event.eventType.includes('REVERSAL')) return '冲销 · 已入账';
  return event.points < 0 ? '正式扣分 · 已入账' : event.points > 0 ? '正式加分 · 已入账' : '已入账';
}

function canReverse(event: ScoreEvent) {
  return props.canManage && !event.isPending && !event.reversed
    && !event.eventType.includes('REVERSAL') && ['manual_event', 'manual_deduction'].includes(event.sourceType);
}

async function loadEvents() {
  const version = ++requestVersion;
  events.value = [];
  error.value = '';
  loading.value = true;
  try {
    const result = await api<ScoreEvent[]>(`/scoring/members/${props.member.id}/events`);
    if (version === requestVersion) events.value = result;
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '计分流水加载失败，请重试';
  } finally {
    if (version === requestVersion) loading.value = false;
  }
}

async function reverseEvent(event: ScoreEvent) {
  if (reversingId.value || !canReverse(event)) return;
  if (!window.confirm(`确认撤销“${event.description}”这条 ${formatPoints(event.points)} 分记录吗？`)) return;
  reversingId.value = event.id;
  error.value = '';
  notice.value = '';
  const version = requestVersion;
  try {
    const result = await api<{ message: string }>(`/scoring/events/${event.id}/reverse`, { method: 'POST' });
    if (version !== requestVersion) return;
    notice.value = result.message;
    emit('changed', result.message);
    await loadEvents();
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '撤销失败，请重试';
  } finally {
    reversingId.value = '';
  }
}

function close() {
  if (!reversingId.value) emit('close');
}

function closeOnBackdrop(event: MouseEvent) {
  if (event.target !== dialog.value || !dialog.value) return;
  const rect = dialog.value.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
}

function trapFocus(event: KeyboardEvent) {
  const controls = Array.from(dialog.value?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])') ?? [])
    .filter((element) => element.getClientRects().length > 0);
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  previousScroll = { x: window.scrollX, y: window.scrollY };
  previousOverflow = { root: document.documentElement.style.overflow, body: document.body.style.overflow };
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  dialog.value?.showModal();
  void loadEvents();
});

onBeforeUnmount(() => {
  requestVersion++;
  dialog.value?.close();
  document.documentElement.style.overflow = previousOverflow.root;
  document.body.style.overflow = previousOverflow.body;
  previousFocus?.focus({ preventScroll: true });
  window.scrollTo(previousScroll.x, previousScroll.y);
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="modal-card score-ledger-dialog" aria-labelledby="score-ledger-title" aria-modal="true" @cancel.prevent="close" @keydown.tab="trapFocus" @click="closeOnBackdrop">
      <header class="modal-heading ledger-heading">
        <div><p class="eyebrow">计分台账</p><h3 id="score-ledger-title">{{ member.displayName }}的计分流水</h3><p class="modal-subtitle">{{ displayAccountId(member.username) }}<template v-if="semesterName"> · {{ semesterName }}</template></p></div>
        <button type="button" aria-label="关闭计分流水" :disabled="Boolean(reversingId)" autofocus @click="close">×</button>
      </header>
      <div class="ledger-body" :aria-busy="loading">
        <slot name="summary" />
        <p v-if="notice" class="alert success" role="status">{{ notice }}</p>
        <div v-if="error" class="alert error ledger-error" role="alert"><span>{{ error }}</span><button class="text-button" type="button" :disabled="loading || Boolean(reversingId)" @click="loadEvents">重新加载</button></div>
        <div v-if="loading" class="loading-panel compact" role="status">正在读取计分流水…</div>
        <EmptyState v-else-if="!error && !events.length" title="暂无计分流水" description="该队员当前学期暂无待入账或正式入账记录。" />
        <div v-else-if="events.length" class="ledger-event-list">
          <article v-for="event in events" :key="`${event.sourceType}-${event.id}`" class="ledger-event" :class="{ reversed: event.reversed }">
            <div class="ledger-event-heading">
              <div class="ledger-event-copy"><span class="status-pill" :class="event.isPending ? 'pending' : event.reversed ? 'cancelled' : 'approved'">{{ eventStatus(event) }}</span><strong>{{ event.description }}</strong></div>
              <span class="ledger-points" :class="event.points < 0 ? 'negative' : event.points > 0 ? 'positive' : ''">{{ formatPoints(event.points) }}<small>分</small></span>
            </div>
            <div class="ledger-event-meta"><span>{{ formatChineseDate(event.occurredOn) }}</span><span>{{ event.createdByName || '系统' }}</span><span>{{ event.policyVersion ? '登记时的制度' : '历史记录' }}</span><button v-if="canReverse(event)" class="text-button" type="button" :disabled="Boolean(reversingId)" @click="reverseEvent(event)">{{ reversingId === event.id ? '撤销中…' : '撤销记录' }}</button></div>
          </article>
        </div>
      </div>
      <footer class="modal-actions ledger-actions"><button class="secondary-button" type="button" :disabled="Boolean(reversingId)" @click="close">关闭流水</button></footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.score-ledger-dialog { width: min(820px, calc(100% - 40px)); max-height: calc(100vh - 40px); max-height: min(900px, calc(100dvh - 40px)); margin: auto; padding: 0; color: var(--ink); overflow: hidden; }
.score-ledger-dialog[open] { display: flex; flex-direction: column; }
.score-ledger-dialog::backdrop { background: rgba(5, 22, 37, .64); backdrop-filter: blur(3px); }
.ledger-heading { flex: 0 0 auto; gap: 16px; margin: 0; padding: 22px 24px 18px; border-bottom: 1px solid var(--line); }
.ledger-heading > div { min-width: 0; }
.ledger-heading h3 { overflow-wrap: anywhere; }
.ledger-heading > button { flex: 0 0 40px; min-height: 40px; border-radius: 6px; }
.ledger-heading > button:focus-visible { outline: 2px solid var(--navy-900); outline-offset: 2px; }
.ledger-body { min-height: 0; padding: 20px 24px; overflow-y: auto; overscroll-behavior: contain; }
.ledger-event { padding: 18px 0; border-top: 1px solid var(--line); }
.ledger-event:first-child { border-top: 0; padding-top: 0; }
.ledger-event.reversed { opacity: .7; }
.ledger-event-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.ledger-event-copy { min-width: 0; }
.ledger-event-copy strong { display: block; margin-top: 8px; font-size: 15px; font-weight: 600; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.ledger-points { flex: 0 0 auto; padding-top: 4px; font-size: 26px; font-weight: 600; }
.ledger-points small { margin-left: 4px; font-size: 12px; font-weight: 400; }
.ledger-event-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin-top: 10px; color: var(--muted); font-size: 12px; line-height: 1.6; }
.ledger-event-meta button { margin-left: auto; min-height: 36px; }
.ledger-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.ledger-actions { flex: 0 0 auto; padding: 14px 24px; border-top: 1px solid var(--line); }
.ledger-actions button { min-height: 42px; }
@media (max-width: 600px) {
  .score-ledger-dialog { width: calc(100% - 24px); max-height: calc(100vh - 24px); max-height: calc(100dvh - 24px); }
  .ledger-heading { padding: 18px 16px 14px; gap: 8px; }
  .ledger-heading h3 { font-size: 20px; }
  .ledger-heading .modal-subtitle { font-size: 11px; line-height: 1.7; }
  .ledger-body { padding: 16px; }
  .ledger-event-heading { gap: 10px; }
  .ledger-event-copy strong { font-size: 14px; }
  .ledger-points { font-size: 23px; }
  .ledger-actions { padding: 12px 16px; padding-bottom: max(12px, env(safe-area-inset-bottom)); }
  .ledger-actions button { width: 100%; }
}
</style>
