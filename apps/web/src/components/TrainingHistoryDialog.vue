<script setup lang="ts">
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { attendanceAudienceLabel, attendanceSessionType, type AttendanceSessionType } from '../attendance-navigation';
import { sessionTimeLabel } from '../training-schedule';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { IconFilter, IconX } from '@tabler/icons-vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import { trainingPeriodLabels, type TrainingMemberCategory, type TrainingPeriod } from '../training-planner';
import { taskSizeLabels, type TaskSize } from '../task-planner';
import { matchesMemberCategory, memberLabels, type TrainingAttendanceCategory } from '../member-profile';
import type { MemberType } from '../types';
import AttendanceSessionFilters from './AttendanceSessionFilters.vue';
import TrainingAttendanceCategorySwitch from './TrainingAttendanceCategorySwitch.vue';

interface HistorySession {
  id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod | 'TASK';
  scheduledAt: string | null; endsAt?: string | null; location: string | null; targetSquadronName: string | null;
  targetGroupName?: string | null;
  targetMemberCategory?: TrainingMemberCategory | null;
  semesterName: string; recordedCount: number;
  sessionType?: 'TRAINING' | 'TASK'; taskSize?: TaskSize | null; status?: string; semesterStatus?: string; finalizedAt?: string | null;
  cancellationReason?: string | null; cancelledAt?: string | null; cancelledByName?: string | null;
}
interface HistoryMember {
  id: string; username: string; displayName: string; attendanceStatus: string;
  memberType: MemberType;
  notes: string | null;
}
interface HistoryDetail {
  session: HistorySession;
  members: HistoryMember[];
  options: Array<{ value: string; label: string }>;
}
const props = defineProps<{
  sessions: HistorySession[];
  filters: { startDate: string; endDate: string; squadronId: string; groupId?: string; trainingPeriod: string; taskSize?: string };
  squadrons: Array<{ id: string; name: string }>;
  groups?: Array<{ id: string; name: string }>;
  totalCount: number;
  listLoading?: boolean;
  listError?: string;
  kind?: 'cancelled';
  sessionType?: AttendanceSessionType;
  initialSessionId?: string;
  initialTrainingCategory?: TrainingAttendanceCategory;
  canManage?: boolean;
}>();
const emit = defineEmits<{ close: []; reload: []; 'filters-change': [patch: Partial<typeof props.filters>]; 'filters-clear': []; 'delete-session': [session: HistorySession] }>();
const dialog = ref<HTMLElement | null>(null);
const selectedId = ref('');
const detail = ref<HistoryDetail | null>(null);
const trainingCategory = ref<TrainingAttendanceCategory>(props.initialTrainingCategory ?? '');
const statusFilter = ref<'leave' | 'exception' | null>(null);
const loading = ref(false);
const error = ref('');
let requestVersion = 0;
let pendingInitialId = props.initialSessionId;
let previousFocus: HTMLElement | null = null;
const cancelledArchive = computed(() => props.kind === 'cancelled');
const sessionKind = computed(() => props.sessionType === 'TASK' ? '任务' : props.sessionType === 'TRAINING' ? '训练' : '场次');
const canDeleteCancelled = computed(() => props.canManage && detail.value?.session.status === 'CANCELLED'
  && !detail.value.session.finalizedAt
  && ['ACTIVE', 'REVIEW'].includes(detail.value.session.semesterStatus ?? ''));
const periodLabel = (session: HistorySession) => attendanceSessionType(session) === 'TASK'
  ? session.taskSize ? taskSizeLabels[session.taskSize] : '任务' : trainingPeriodLabels[session.trainingPeriod];
function deleteSession() {
  if (canDeleteCancelled.value && detail.value) emit('delete-session', detail.value.session);
}

const leaveStatuses = new Set(['LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK']);
const isLeave = (member: HistoryMember) => leaveStatuses.has(member.attendanceStatus);
const isException = (member: HistoryMember) => member.attendanceStatus !== 'PRESENT' && !isLeave(member);
const trainingDetail = computed(() => detail.value && attendanceSessionType(detail.value.session) === 'TRAINING');
const categoryMembers = computed(() => {
  const roster = detail.value?.members ?? [];
  return trainingDetail.value && trainingCategory.value
    ? roster.filter((member) => matchesMemberCategory(member.memberType, trainingCategory.value)) : roster;
});
const leaveCount = computed(() => categoryMembers.value.filter(isLeave).length);
const exceptionCount = computed(() => categoryMembers.value.filter(isException).length);
const visibleMembers = computed(() => categoryMembers.value.filter((member) =>
  statusFilter.value === 'leave' ? isLeave(member)
    : statusFilter.value === 'exception' ? isException(member) : true));
function toggleStatusFilter(value: 'leave' | 'exception') {
  statusFilter.value = statusFilter.value === value ? null : value;
}
const statusLabel = (value: string) => detail.value?.options.find((item) => item.value === value)?.label ?? value;


async function selectSession(id: string) {
  pendingInitialId = undefined;
  if (selectedId.value !== id) statusFilter.value = null;
  const version = ++requestVersion;
  selectedId.value = id;
  detail.value = null;
  loading.value = true;
  error.value = '';
  try {
    const result = await api<HistoryDetail>(`/attendance/sessions/${id}`);
    if (version === requestVersion && props.sessions.some((item) => item.id === id)) {
      if (!props.sessionType || attendanceSessionType(result.session) === props.sessionType) detail.value = result;
      else error.value = `所选场次不属于${sessionKind.value}考勤。`;
    }
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '考勤详情加载失败';
  } finally {
    if (version === requestVersion) loading.value = false;
  }
}
watch(() => [props.sessions, props.listLoading, props.initialSessionId] as const, ([items, listLoading, initialId], previous) => {
  if (initialId !== previous?.[2]) pendingInitialId = initialId;
  if (selectedId.value && !items.some((item) => item.id === selectedId.value)) {
    requestVersion++;
    selectedId.value = '';
    detail.value = null;
    statusFilter.value = null;
    loading.value = false;
    error.value = '';
  }
  if (!listLoading && !props.listError && pendingInitialId && items.some((item) => item.id === pendingInitialId)) {
    void selectSession(pendingInitialId);
  }
}, { immediate: true });
function close() { emit('close'); }
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); close(); return; }
  if (event.key !== 'Tab' || !dialog.value) return;
  const nodes = [...dialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')]
    .filter((node) => node.getClientRects().length);
  if (event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === dialog.value)) { event.preventDefault(); nodes.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
}
onMounted(async () => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await nextTick();
  dialog.value?.focus();
});
onBeforeUnmount(() => { requestVersion++; previousFocus?.focus(); });
</script>

<template>
  <div class="modal-backdrop" @click.self="close" @keydown="onKeydown">
    <section ref="dialog" class="modal-card history-modal-card training-history-dialog" role="dialog" aria-modal="true" aria-labelledby="training-history-title" tabindex="-1">
      <div class="modal-heading">
        <div class="archive-title">
          <h3 id="training-history-title">{{ cancelledArchive ? `已取消${sessionKind}存档` : `已封账${sessionKind}历史` }}</h3>
          <span v-if="!listLoading && !listError" role="status">
            <template v-if="sessions.length !== totalCount">{{ sessions.length }} / </template>{{ totalCount }} 场
          </span>
        </div>
        <button type="button" :aria-label="cancelledArchive ? `关闭已取消${sessionKind}存档` : `关闭封账${sessionKind}历史`" @click="close">×</button>
      </div>
      <AttendanceSessionFilters :filters="filters" :squadrons="squadrons" :groups="groups" :session-type="sessionType" @change="emit('filters-change', $event)" @clear="emit('filters-clear')" />
      <div class="history-layout">
        <div class="history-list-column">
          <div v-if="listLoading" class="loading-panel compact" role="status">正在读取{{ cancelledArchive ? '取消存档' : '封账历史' }}…</div>
          <div v-else-if="listError" class="alert error" role="alert">{{ listError }} <button type="button" @click="emit('reload')">重试</button></div>
          <p v-else-if="!sessions.length" class="history-empty">{{ totalCount ? '没有符合筛选条件的场次' : '暂无记录' }}</p>
          <div v-else class="history-list">
            <button v-for="item in sessions" :key="item.id" type="button" class="session-card" :class="{ active: selectedId === item.id }" :aria-pressed="selectedId === item.id" @click="selectSession(item.id)">
              <span class="session-date"><strong>{{ item.sessionDate.slice(8, 10) }}</strong><small>{{ item.sessionDate.slice(5, 7) }}月</small></span>
              <span class="session-copy">
                <strong>{{ item.name }}</strong>
                <small>{{ sessionTimeLabel(item) }} · {{ attendanceAudienceLabel(item) }} · {{ periodLabel(item) }}</small>
                <small>{{ item.location || '地点待定' }} · {{ item.semesterName }}</small>
              </span>
            </button>
          </div>
        </div>
        <div class="history-detail-column">
          <p v-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="selectSession(selectedId)">重试</button></p>
          <div v-else-if="loading" class="loading-panel compact" role="status">{{ cancelledArchive ? '正在加载取消记录…' : '正在加载队员出勤记录…' }}</div>
          <div v-else-if="detail" class="history-detail">
            <div class="history-detail-heading">
              <h4>{{ detail.session.name }}</h4>
              <p>{{ formatChineseDate(detail.session.sessionDate) }} {{ sessionTimeLabel(detail.session) }} · {{ detail.session.location || '地点待定' }} · {{ attendanceAudienceLabel(detail.session) }} · {{ periodLabel(detail.session) }}</p>
            </div>
            <div v-if="detail.session.status === 'CANCELLED'" class="cancelled-history-detail">
              <div class="cancelled-session-notice">
                <span>已取消</span>
                <div>
                  <strong>{{ detail.session.cancellationReason || '未记录取消原因' }}</strong>
                  <p>{{ detail.session.cancelledByName || '负责人' }} · {{ formatChineseDateTime(detail.session.cancelledAt, { fallback: '时间未记录' }) }}</p>
                  <p>仅保留存档，不参与考勤、计分和正常导出。</p>
                </div>
              </div>
              <div v-if="canDeleteCancelled" class="modal-actions"><button class="text-button danger-text" type="button" @click="deleteSession">彻底抹除{{ trainingDetail ? '训练' : '任务' }}</button></div>
            </div>
            <template v-else>
            <TrainingAttendanceCategorySwitch v-if="trainingDetail" v-model="trainingCategory" />
            <div class="attendance-summary">
              <div><span>名单人数</span><strong>{{ categoryMembers.length }}</strong></div>
              <button class="attendance-stat" type="button" :aria-pressed="statusFilter === 'leave'" aria-controls="history-member-list" @click="toggleStatusFilter('leave')">
                <span>请假人数</span><strong>{{ leaveCount }}</strong>
                <component :is="statusFilter === 'leave' ? IconX : IconFilter" :size="16" aria-hidden="true" />
              </button>
              <button class="attendance-stat" type="button" :aria-pressed="statusFilter === 'exception'" aria-controls="history-member-list" @click="toggleStatusFilter('exception')">
                <span>其他异常</span><strong>{{ exceptionCount }}</strong>
                <component :is="statusFilter === 'exception' ? IconX : IconFilter" :size="16" aria-hidden="true" />
              </button>
            </div>
            <div id="history-member-list">
              <p v-if="!detail.members.length" class="history-empty">本场没有保存的队员考勤记录。</p>
              <p v-else-if="!categoryMembers.length" class="history-empty">本场暂无此类别的考勤记录。</p>
              <p v-else-if="!visibleMembers.length" class="history-empty">没有符合当前筛选条件的队员。<button class="text-button" type="button" @click="statusFilter = null">清除状态筛选</button></p>
              <div v-else class="history-members">
                <div v-for="member in visibleMembers" :key="member.id" class="history-member">
                  <div><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }}<template v-if="trainingDetail"> · {{ memberLabels[member.memberType] }}</template></small></div>
                  <span class="status-pill" :class="member.attendanceStatus === 'PRESENT' ? 'approved' : 'pending'">{{ statusLabel(member.attendanceStatus) }}</span>
                  <p v-if="member.notes">{{ member.notes }}</p>
                </div>
              </div>
            </div>
            </template>
          </div>
          <p v-else-if="!listLoading && !listError && sessions.length" class="history-empty">{{ cancelledArchive ? '请选择场次查看取消记录' : '请选择场次查看考勤' }}</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.training-history-dialog { width: min(1100px, 100%); }
.archive-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.archive-title span { color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
.training-history-dialog > .attendance-filter-controls { padding-bottom: 20px; border-bottom: 1px solid var(--line); margin-bottom: 20px; }
.history-layout { display: grid; grid-template-columns: minmax(260px, .9fr) minmax(0, 1.5fr); gap: 20px; min-height: 300px; }
.history-list-column, .history-detail-column { min-width: 0; }
.history-list { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 8px; max-height: 55vh; overflow-y: auto; padding: 4px; margin: -4px; }
.history-list .session-card { color: var(--ink); background: var(--surface); border-color: var(--line); }
.history-list .session-card:hover { border-color: var(--control-border); }
.history-list .session-card.active { background: var(--action-tint); border-color: color-mix(in srgb, var(--navy-900) 48%, var(--line)); }
.history-list .session-date strong { font-family: inherit; font-size: 20px; }
.history-list .session-date small, .history-list .session-copy small { color: var(--muted); font-size: var(--text-list-detail); }
.history-list .session-copy strong { font-size: var(--text-list-title); }
.history-list .session-copy small { line-height: 1.5; white-space: normal; overflow-wrap: anywhere; }
.history-empty { margin: 0; padding: 28px 12px; color: var(--muted); text-align: center; font-size: 14px; }
.history-detail-heading { margin-bottom: 16px; overflow-wrap: anywhere; }
.history-detail-heading h4 { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
.history-detail-heading p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
.history-members { max-height: min(42vh, 400px); overflow-y: auto; }
.history-member { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 12px; padding: 12px 4px; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
.history-member strong, .history-member small { display: block; }
.history-member strong { font-size: 14px; }
.history-member small { margin-top: 4px; color: var(--muted); font-size: 12px; }
.history-member p { grid-column: 1 / -1; margin: 0; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.cancelled-history-detail .cancelled-session-notice { margin-top: 0; color: var(--red-700); background: var(--red-100); border-color: var(--line); }
.cancelled-history-detail .cancelled-session-notice > span { background: var(--action-accent); }
.cancelled-history-detail .cancelled-session-notice p { color: var(--muted); }
.cancelled-history-detail .cancelled-session-notice strong, .cancelled-history-detail .cancelled-session-notice p { overflow-wrap: anywhere; white-space: pre-wrap; }
@media (max-width: 760px) {
  .training-history-dialog { max-height: calc(100dvh - 24px); padding: 18px; }
  .history-layout { grid-template-columns: minmax(0, 1fr); min-height: auto; gap: 16px; }
  .training-history-dialog > .attendance-filter-controls { margin-bottom: 16px; padding-bottom: 16px; }
  .history-list { max-height: 220px; }
  .history-members { max-height: none; }
}
</style>
