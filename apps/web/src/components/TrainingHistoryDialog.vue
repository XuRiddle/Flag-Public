<script setup lang="ts">
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { attendanceAudienceLabel, attendanceSessionType, type AttendanceSessionType } from '../attendance-navigation';
import { sessionTimeLabel } from '../training-schedule';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import { trainingPeriodLabels, type TrainingPeriod } from '../training-planner';
import { taskSizeLabels, type TaskSize } from '../task-planner';
import { matchesMemberCategory, memberLabels, type TrainingAttendanceCategory } from '../member-profile';
import type { MemberType } from '../types';
import AttendanceSessionFilters from './AttendanceSessionFilters.vue';
import TrainingAttendanceCategorySwitch from './TrainingAttendanceCategorySwitch.vue';

interface HistorySession {
  id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod | 'TASK';
  scheduledAt: string | null; endsAt?: string | null; location: string | null; targetSquadronName: string | null;
  targetGroupName?: string | null;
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
  kind?: 'cancelled';
  sessionType?: AttendanceSessionType;
  initialSessionId?: string;
  initialTrainingCategory?: TrainingAttendanceCategory;
  canManage?: boolean;
}>();
const emit = defineEmits<{ close: []; 'filters-change': [patch: Partial<typeof props.filters>]; 'filters-clear': []; 'delete-training': [session: HistorySession] }>();
const dialog = ref<HTMLElement | null>(null);
const selectedId = ref('');
const detail = ref<HistoryDetail | null>(null);
const trainingCategory = ref<TrainingAttendanceCategory>(props.initialTrainingCategory ?? '');
const statusFilter = ref<'leave' | 'exception' | null>(null);
const loading = ref(false);
const error = ref('');
let requestVersion = 0;
let previousFocus: HTMLElement | null = null;
const cancelledArchive = computed(() => props.kind === 'cancelled');
const sessionKind = computed(() => props.sessionType === 'TASK' ? '任务' : props.sessionType === 'TRAINING' ? '训练' : '场次');
const canDeleteCancelled = computed(() => props.canManage && detail.value?.session.status === 'CANCELLED'
  && detail.value.session.sessionType === 'TRAINING' && !detail.value.session.finalizedAt
  && ['ACTIVE', 'REVIEW'].includes(detail.value.session.semesterStatus ?? ''));
const periodLabel = (session: HistorySession) => attendanceSessionType(session) === 'TASK'
  ? session.taskSize ? taskSizeLabels[session.taskSize] : '任务' : trainingPeriodLabels[session.trainingPeriod];
function deleteTraining() {
  if (canDeleteCancelled.value && detail.value) emit('delete-training', detail.value.session);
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
watch(() => props.sessions, (items) => {
  if (selectedId.value && !items.some((item) => item.id === selectedId.value)) {
    requestVersion++;
    selectedId.value = '';
    detail.value = null;
    statusFilter.value = null;
    loading.value = false;
    error.value = '';
  }
});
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
  if (props.initialSessionId && props.sessions.some((item) => item.id === props.initialSessionId)) void selectSession(props.initialSessionId);
});
onBeforeUnmount(() => { requestVersion++; previousFocus?.focus(); });
</script>

<template>
  <div class="modal-backdrop" @click.self="close" @keydown="onKeydown">
    <section ref="dialog" class="modal-card history-modal-card training-history-dialog" role="dialog" aria-modal="true" aria-labelledby="training-history-title" tabindex="-1">
      <div class="modal-heading"><div><p class="eyebrow">{{ cancelledArchive ? '取消记录' : '考勤档案' }}</p><h3 id="training-history-title">{{ cancelledArchive ? `已取消${sessionKind}存档` : `已封账${sessionKind}历史` }}</h3><p class="modal-subtitle">按场次日期升序，共 {{ totalCount }} 场{{ cancelledArchive ? '。保留取消原因与操作记录，不参与考勤和计分。' : '。' }}</p></div><button type="button" :aria-label="cancelledArchive ? `关闭已取消${sessionKind}存档` : `关闭封账${sessionKind}历史`" @click="close">×</button></div>
      <AttendanceSessionFilters :filters="filters" :squadrons="squadrons" :groups="groups" :session-type="sessionType" @change="emit('filters-change', $event)" @clear="emit('filters-clear')" />
      <div class="history-layout">
        <div class="history-list-column">
          <h4>{{ cancelledArchive ? '已取消场次' : '已封账场次' }} <span class="count-badge">{{ sessions.length }}</span></h4>
          <p v-if="!sessions.length" class="history-empty">{{ cancelledArchive ? (totalCount ? '没有符合筛选条件的取消场次。' : '还没有已取消场次。') : (totalCount ? '没有符合筛选条件的封账场次。' : '还没有已封账场次。') }}</p>
          <div v-else class="history-list">
            <button v-for="item in sessions" :key="item.id" type="button" class="session-card" :class="{ active: selectedId === item.id }" :aria-pressed="selectedId === item.id" @click="selectSession(item.id)">
              <span class="session-date"><strong>{{ item.sessionDate.slice(8, 10) }}</strong><small>{{ item.sessionDate.slice(5, 7) }}月</small></span>
              <span class="session-copy"><strong>{{ item.name }}</strong><small>{{ formatChineseDate(item.sessionDate) }} · {{ attendanceAudienceLabel(item) }} · {{ periodLabel(item) }}</small><small>{{ sessionTimeLabel(item) }} · {{ item.location || '地点待定' }} · {{ item.semesterName }}</small></span>
              <span class="status-pill cancelled">{{ cancelledArchive ? '已取消' : '已封账' }}</span>
            </button>
          </div>
        </div>
        <div class="history-detail-column">
          <p v-if="error" class="alert error" role="alert">{{ error }}<button type="button" @click="selectSession(selectedId)">重试</button></p>
          <div v-if="loading" class="loading-panel compact" role="status">{{ cancelledArchive ? '正在加载取消记录…' : '正在加载队员出勤记录…' }}</div>
          <div v-else-if="detail" class="history-detail">
            <div class="history-detail-heading"><div><p class="eyebrow">{{ detail.session.status === 'CANCELLED' ? '取消记录' : '出勤详情' }}</p><h4>{{ detail.session.name }}</h4><p>{{ formatChineseDate(detail.session.sessionDate) }} · {{ sessionTimeLabel(detail.session) }} · {{ attendanceAudienceLabel(detail.session) }} · {{ periodLabel(detail.session) }} · {{ detail.session.semesterName }}</p></div><span class="status-pill cancelled">{{ detail.session.status === 'CANCELLED' ? '已取消' : `${categoryMembers.length} 人已登记` }}</span></div>
            <div v-if="detail.session.status === 'CANCELLED'" class="cancelled-history-detail">
              <div class="cancelled-session-notice"><span>已取消</span><div><strong>{{ detail.session.cancellationReason || '未记录取消原因' }}</strong><p>{{ detail.session.cancelledByName || '负责人' }}取消于 {{ formatChineseDateTime(detail.session.cancelledAt, { fallback: '时间未记录' }) }}。仅保留追溯记录，不参与考勤、计分和正常导出。</p></div></div>
              <div v-if="canDeleteCancelled" class="modal-actions"><button class="text-button danger-text" type="button" @click="deleteTraining">彻底抹除训练</button></div>
            </div>
            <template v-else>
            <TrainingAttendanceCategorySwitch v-if="trainingDetail" v-model="trainingCategory" />
            <div class="attendance-summary">
              <div><span>名单人数</span><strong>{{ categoryMembers.length }}</strong></div>
              <button class="attendance-stat" type="button" :aria-pressed="statusFilter === 'leave'" aria-controls="history-member-list" @click="toggleStatusFilter('leave')"><span>请假人数</span><strong>{{ leaveCount }}</strong></button>
              <button class="attendance-stat" type="button" :aria-pressed="statusFilter === 'exception'" aria-controls="history-member-list" @click="toggleStatusFilter('exception')"><span>其他异常</span><strong>{{ exceptionCount }}</strong></button>
            </div>
            <div id="history-member-list">
              <p v-if="!detail.members.length" class="history-empty">本场没有保存的队员考勤记录。</p>
              <p v-else-if="!categoryMembers.length" class="history-empty">本场暂无此类别的考勤记录。</p>
              <p v-else-if="!visibleMembers.length" class="history-empty">没有符合当前筛选条件的队员。<button class="text-button" type="button" @click="statusFilter = null">清除状态筛选</button></p>
              <div v-else class="history-members">
                <div v-for="member in visibleMembers" :key="member.id" class="history-member">
                  <div><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }}<template v-if="trainingDetail"> · {{ memberLabels[member.memberType] }}</template></small></div>
                  <span class="status-pill" :class="member.attendanceStatus === 'PRESENT' ? 'approved' : 'pending'">{{ statusLabel(member.attendanceStatus) }}</span>
                  <p>{{ member.notes || '无备注' }}</p>
                </div>
              </div>
            </div>
            </template>
          </div>
          <p v-else class="history-empty">{{ cancelledArchive ? '点击左侧场次，查看取消原因和操作记录。' : '点击左侧训练场次，查看队员出勤情况。' }}</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.training-history-dialog { width: min(1100px, 100%); }
.training-history-dialog > .attendance-filters { margin-bottom: 20px; }
.history-layout { display: grid; grid-template-columns: minmax(290px, .9fr) minmax(0, 1.5fr); gap: 18px; min-height: 300px; }
.history-list-column, .history-detail-column { min-width: 0; }
.history-list-column h4 { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; font-size: 15px; }
.history-list { display: grid; align-content: start; gap: 8px; max-height: 55vh; overflow-y: auto; padding-right: 4px; }
.history-list .session-card { min-height: 76px; }
.history-list .session-copy small + small { margin-top: 3px; }
.history-empty { margin: 0; padding: 28px 12px; color: var(--muted); text-align: center; font-size: 13px; }
.history-detail-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.history-detail-heading > div { min-width: 0; overflow-wrap: anywhere; }
.history-detail-heading > .status-pill { flex-shrink: 0; }
.history-detail-heading h4 { margin: 0 0 5px; font-size: 18px; }
.history-detail-heading p:last-child { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.5; }
.history-detail .attendance-summary { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.history-members { max-height: 52vh; overflow-y: auto; }
.history-member { display: grid; grid-template-columns: minmax(100px, 1fr) auto; align-items: start; gap: 5px 12px; padding: 12px 4px; border-bottom: 1px solid var(--line); }
.history-member strong, .history-member small { display: block; }
.history-member strong { font-size: 13px; }
.history-member small { margin-top: 3px; color: var(--muted); font-size: 11px; }
.history-member p { grid-column: 1 / -1; margin: 0; color: #596b79; font-size: 12px; overflow-wrap: anywhere; }
.cancelled-history-detail .cancelled-session-notice { margin-top: 0; color: var(--red-700); background: var(--red-100); border-color: var(--line); }
.cancelled-history-detail .cancelled-session-notice > span { background: var(--action-accent); }
.cancelled-history-detail .cancelled-session-notice p { color: var(--muted); }
.cancelled-history-detail .cancelled-session-notice strong, .cancelled-history-detail .cancelled-session-notice p { overflow-wrap: anywhere; white-space: pre-wrap; }
@media (max-width: 760px) {
  .training-history-dialog { max-height: calc(100dvh - 24px); padding: 18px; }
  .history-layout { grid-template-columns: 1fr; gap: 20px; }
  .history-list { max-height: 220px; }
  .history-members { max-height: none; }
}
</style>
