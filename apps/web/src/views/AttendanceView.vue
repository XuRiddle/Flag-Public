<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { formatChineseDate, formatChineseDateTime, formatChineseMonthDay } from '../date-display';
import { attendanceAudienceLabel, attendanceRouteName, attendanceSessionType, type AttendanceSessionType } from '../attendance-navigation';
import { scheduleTime, sessionTimeLabel } from '../training-schedule';
import { trainingMemberMatchesCategory, validTimeRange, type TrainingMemberCategory } from '../training-planner';
import { session as authSession } from '../api';
import { isObserver } from '../api';
import { displayAccountId } from '../account-display';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import TrainingDeletionDialog from '../components/TrainingDeletionDialog.vue';
import TrainingHistoryDialog from '../components/TrainingHistoryDialog.vue';
import AttendanceSessionFilters from '../components/AttendanceSessionFilters.vue';
import TrainingAttendanceCategorySwitch from '../components/TrainingAttendanceCategorySwitch.vue';
import TrainingGroupsDialog from '../components/TrainingGroupsDialog.vue';
import TrainingMemberPicker from '../components/TrainingMemberPicker.vue';
import SessionRosterDialog from '../components/SessionRosterDialog.vue';
import type { TrainingGroup, TrainingGroupMember } from '../training-group-types';
import { trainingPeriodLabels, type TrainingPeriod } from '../training-planner';
import { taskSizeLabels, type TaskSize } from '../task-planner';
import { matchesMemberCategory, type TrainingAttendanceCategory } from '../member-profile';
import { api, ApiError, hasCapability } from '../api';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import EmptyState from '../components/EmptyState.vue';
import { IconCalendarCancel, IconFilter, IconFlag, IconHistory, IconMail, IconSearch, IconX } from '@tabler/icons-vue';
import type { MemberType } from '../types';
import { squadAttendanceRecords } from '../view-access';

type AttendanceStatus =
  | 'PRESENT'
  | 'LEAVE_APPROVED'
  | 'LEAVE_PERSONAL'
  | 'LEAVE_SICK'
  | 'EXPLAINED_LATE'
  | 'UNEXCUSED_LATE'
  | 'ABSENT'
  | 'EARLY_LEAVE'
  | 'TASK_LATE'
  | 'TASK_MISSED_DUE_TO_LATE';

interface AttendanceOption { value: AttendanceStatus; label: string }
interface TrainingSession {
  id: string;
  name: string;
  sessionType: AttendanceSessionType;
  sessionDate: string;
  trainingPeriod: TrainingPeriod | 'TASK';
  targetSquadronId: string | null;
  targetSquadronName: string | null;
  targetMemberCategory?: TrainingMemberCategory | null;
  targetGroupId?: string | null;
  targetGroupName?: string | null;
  participantIds?: string[];
  memberScopeLimited?: boolean;
  canManageEntireAudience?: boolean;
  taskSize?: TaskSize | null;
  taskRule?: { version: string; points: number; exceptionPoints?: number } | null;
  taskNotes?: string;
  scheduledAt: string | null; endsAt: string | null;
  location: string | null;
  status: 'PLANNED' | 'OPEN' | 'CLOSED' | 'CANCELLED';
  semesterStatus?: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';
  finalizedAt: string | null;
  automaticCloseAt?: string | null;
  automaticSealAt?: string | null;
  revision: number;
  leaveCount: number;
  recordedCount: number;
  presentCount: number;
  exceptionCount: number;
  cancellationReason: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
}
interface HistorySession {
  id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod | 'TASK';
  scheduledAt: string | null; endsAt: string | null; location: string | null; targetSquadronId: string | null;
  targetSquadronName: string | null; targetGroupId?: string | null; targetGroupName?: string | null; semesterName: string; recordedCount: number;
  targetMemberCategory?: TrainingMemberCategory | null;
  sessionType?: AttendanceSessionType; taskSize?: TaskSize | null;
  status?: string; semesterStatus?: string; finalizedAt?: string | null;
  cancellationReason?: string | null; cancelledAt?: string | null; cancelledByName?: string | null;
}
type SessionSummary = Pick<TrainingSession, 'id' | 'sessionType' | 'status' | 'finalizedAt'>;
type ArchiveKind = 'history' | 'cancelled';
interface AttendanceMember {
  id: string;
  username: string;
  displayName: string;
  memberType: MemberType;
  gradeLabel: string | null;
  orgUnit: string | null;
  attendanceStatus: AttendanceStatus;
  notes: string | null;
  hasApprovedLeave: boolean;
  scorePoints: number;
  canEditAttendance?: boolean;
  savedStatus: AttendanceStatus;
  savedNotes: string;
}
interface AudiencePreview {
  impactRevision: string;
  members?: { id: string; displayName: string }[];
  affectedLeaves: { id: string; userId: string; name: string; status: 'PENDING' | 'APPROVED' }[];
  transferOptions: { id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod; targetSquadronName: string | null; targetGroupName?: string | null }[];
}
const route = useRoute();
const router = useRouter();
const routeType = route.meta?.attendanceType;
const attendanceType = routeType === 'TRAINING' || routeType === 'TASK' ? routeType : undefined;
const taskAttendance = attendanceType === 'TASK';
const sessionKind = taskAttendance ? '任务' : '训练';
const canManageAttendance = computed(() => !isObserver.value && hasCapability('attendance.manage'));
const squadAttendanceOnly = computed(() => !isObserver.value && !canManageAttendance.value && hasCapability(squadAttendanceRecords));
const sessions = ref<TrainingSession[]>([]);
const showClosed = ref(false);
const now = ref(Date.now());
let sessionClock: ReturnType<typeof setInterval> | undefined;
const historySessions = ref<HistorySession[]>([]);
const cancelledSessions = ref<HistorySession[]>([]);
const selectedId = ref('');
const memberSearch = ref('');
const trainingCategory = ref<TrainingAttendanceCategory>('');
const memberStatusFilter = ref<'leave' | 'exception' | null>(null);
const selected = ref<TrainingSession | null>(null);
const staleDraft = ref(false);
const members = ref<AttendanceMember[]>([]);
const options = ref<AttendanceOption[]>([]);
const loading = ref(true);
const attendanceSummary = computed(() => {
  if (loading.value || !sessions.value.length) return '';
  const closed = sessions.value.filter(item => item.status === 'CLOSED').length;
  return `${sessions.value.length - closed} 场登记中 · ${closed} 场待封账`;
});
const detailLoading = ref(false);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const showGroups = ref(false);
const schedulingGroups = ref<Array<{ id: string; name: string; memberCount: number }>>([]);
const editCandidates = ref<TrainingGroupMember[]>([]);
const editParticipantIds = ref<string[] | null>(null);
const editRosterLoading = ref(false);
const editContextLoading = ref(false);
const editContextError = ref('');
const archiveKind = ref<ArchiveKind | null>(null);
const archiveSessionId = ref('');
const archiveLoading = ref(false);
const archiveError = ref('');
const showEditForm = ref(false);
const showRoster = ref(false);
const showCancelForm = ref(false);
const deletionTarget = ref<Pick<TrainingSession, 'id' | 'name' | 'sessionDate' | 'sessionType'> | null>(null);
const schedulingSquadrons = ref<{ id: string; name: string }[]>([]);
const editingSession = ref(false);
const editingAudience = ref(false);
const cancellingSession = ref(false);
const editForm = reactive({ name: '', scheduledTime: '', endTime: '', location: '', targetSquadronId: '', targetGroupId: '' });
const editTimeChanged = computed(() => Boolean(selected.value && (editForm.scheduledTime !== localScheduledTime(selected.value.scheduledAt)
  || editForm.endTime !== localScheduledTime(selected.value.endsAt))));
const audiencePreview = ref<AudiencePreview | null>(null);
const audiencePreviewLoading = ref(false);
const audienceResolution = ref<'' | 'CANCEL' | 'TRANSFER'>('');
const transferSessionId = ref('');
const editError = ref('');
let audienceRequest = 0;
const cancelForm = reactive({ reason: '', mode: 'CANCEL' as 'CANCEL' | 'ERASE' });
const filters = reactive({ startDate: '', endDate: '', squadronId: '', groupId: '', trainingPeriod: '', taskSize: '' });
const sealPending = ref(false);
const sealProgress = ref(0);
let sealTimer: ReturnType<typeof setTimeout> | undefined;
let sealClock: ReturnType<typeof setInterval> | undefined;
let detailRequest = 0;
let listRequest = 0;
let archiveRequest = 0;
let refreshingSessions = false;
let disposed = false;

const leaveStatuses: AttendanceStatus[] = ['LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'];
const isLeave = (member: AttendanceMember) => leaveStatuses.includes(member.attendanceStatus);
const activeCategory = computed(() => selected.value?.sessionType === 'TRAINING' ? trainingCategory.value : '');
const categoryMembers = computed(() => activeCategory.value
  ? members.value.filter((member) => matchesMemberCategory(member.memberType, activeCategory.value))
  : members.value);
const exceptionCount = computed(() => categoryMembers.value.filter((item) => item.attendanceStatus !== 'PRESENT' && !isLeave(item)).length);
const leaveCount = computed(() => categoryMembers.value.filter(isLeave).length);
const visibleMembers = computed(() => {
  const query = memberSearch.value.trim().toLowerCase();
  return categoryMembers.value.filter((member) =>
    (!query || `${member.displayName} ${member.username} ${displayAccountId(member.username)}`.toLowerCase().includes(query))
    && (memberStatusFilter.value === 'leave' ? isLeave(member)
      : memberStatusFilter.value === 'exception' ? member.attendanceStatus !== 'PRESENT' && !isLeave(member) : true));
});
function toggleMemberStatusFilter(value: 'leave' | 'exception') {
  memberStatusFilter.value = memberStatusFilter.value === value ? null : value;
}
const sessionMutable = computed(() => !staleDraft.value && (canManageAttendance.value || squadAttendanceOnly.value) && Boolean(selected.value)
  && !selected.value?.finalizedAt && ['ACTIVE', 'REVIEW'].includes(selected.value?.semesterStatus ?? ''));
const canEditAttendance = computed(() => sessionMutable.value && selected.value?.status !== 'CANCELLED' && !saving.value && !sealPending.value);
const canManageWholeSession = computed(() => canManageAttendance.value && sessionMutable.value && selected.value?.canManageEntireAudience !== false);
const editableCategoryMembers = computed(() => categoryMembers.value.filter((member) => member.canEditAttendance !== false));
const canManageSelected = computed(() => canManageWholeSession.value && canEditAttendance.value && !detailLoading.value
  && !['CLOSED', 'CANCELLED'].includes(selected.value!.status)
  && (selected.value!.sessionType === 'TRAINING' || (selected.value!.recordedCount === 0 && selected.value!.leaveCount === 0)));
const canAdjustRoster = computed(() => canManageWholeSession.value && canEditAttendance.value && !detailLoading.value
  && selected.value && selected.value.sessionType === attendanceType
  && (selected.value.sessionType === 'TRAINING' || Boolean(selected.value.taskSize))
  && ['PLANNED', 'OPEN'].includes(selected.value.status));
const canEmailSelected = computed(() => canManageWholeSession.value && !detailLoading.value && !saving.value && !sealPending.value
  && ['PLANNED', 'OPEN'].includes(selected.value?.status ?? '')
  && selected.value!.sessionDate >= new Date(now.value + 8 * 3600000).toISOString().slice(0, 10));
const unsavedAttendanceStatus = computed(() => members.value.some((m) => m.attendanceStatus !== m.savedStatus));
const hasDraft = computed(() => unsavedAttendanceStatus.value || members.value.some(member => member.notes !== member.savedNotes));
const editDetailsLocked = computed(() => Boolean(selected.value?.leaveCount || selected.value?.recordedCount));
const audienceChanged = computed(() => selected.value?.sessionType === 'TRAINING'
  && (editForm.targetSquadronId !== (selected.value.targetSquadronId ?? '')
    || editForm.targetGroupId !== (selected.value.targetGroupId ?? '')
    || (Boolean(editForm.targetGroupId) && editParticipantIds.value !== null
      && JSON.stringify([...editParticipantIds.value].sort()) !== JSON.stringify([...(selected.value.participantIds ?? [])].sort()))));
const editAudienceValue = computed({
  get: () => editForm.targetGroupId ? `group:${editForm.targetGroupId}` : editForm.targetSquadronId,
  set: (value: string) => {
    editForm.targetGroupId = value.startsWith('group:') ? value.slice(6) : '';
    editForm.targetSquadronId = editForm.targetGroupId ? '' : value;
    editParticipantIds.value = editForm.targetGroupId === selected.value?.targetGroupId ? [...(selected.value?.participantIds ?? [])] : null;
    if (editForm.targetGroupId) void loadEditCandidates();
  },
});
const editGroups = computed(() => {
  const values = new Map(schedulingGroups.value.map((item) => [item.id, item]));
  if (selected.value?.targetGroupId && !values.has(selected.value.targetGroupId)) {
    values.set(selected.value.targetGroupId, { id: selected.value.targetGroupId, name: selected.value.targetGroupName || '原备赛小组', memberCount: members.value.length });
  }
  return [...values.values()];
});
const editRosterMembers = computed(() => {
  const values = new Map(editCandidates.value.filter(item => trainingMemberMatchesCategory(item.memberType, selected.value?.targetMemberCategory))
    .map((item) => [item.id, { ...item, eligible: true }]));
  for (const item of members.value) {
    if (!values.has(item.id)) values.set(item.id, { ...item, eligible: false });
  }
  return [...values.values()];
});
const editSquadrons = computed(() => {
  const values = new Map(schedulingSquadrons.value.map((item) => [item.id, item.name]));
  if (selected.value?.targetSquadronId && !values.has(selected.value.targetSquadronId)) {
    values.set(selected.value.targetSquadronId, selected.value.targetSquadronName || '原中队（已归档）');
  }
  return [...values].map(([id, name]) => ({ id, name }));
});
const canCancelSelected = computed(() => canManageWholeSession.value && selected.value?.status !== 'CANCELLED' && !saving.value && !sealPending.value && !detailLoading.value);
const cancelSessionLabel = computed(() => selected.value?.sessionType === 'TASK' ? '取消任务' : '取消训练');
const availableSquadrons = computed(() => {
  const values = new Map<string, string>();
  for (const item of [...sessions.value, ...historySessions.value, ...cancelledSessions.value]) {
    if (item.targetSquadronId) values.set(item.targetSquadronId, item.targetSquadronName || '未命名中队');
  }
  return [...values].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
});
const availableGroups = computed(() => {
  const values = new Map<string, string>();
  for (const item of [...sessions.value, ...historySessions.value, ...cancelledSessions.value]) if (item.targetGroupId) values.set(item.targetGroupId, item.targetGroupName || '备赛小组');
  return [...values].map(([id, name]) => ({ id, name }));
});
interface FilterableSession { id: string; sessionDate: string; scheduledAt: string | null; endsAt: string | null; targetSquadronId: string | null; targetGroupId?: string | null; taskSize?: TaskSize | null; trainingPeriod: string }
function sessionTimeOrder(item: FilterableSession) {
  // Legacy sessions without a start time sort last on their Shanghai calendar day.
  return Date.parse(item.scheduledAt ?? `${item.sessionDate}T23:59:59.999+08:00`);
}
function filterSessionRows<T extends FilterableSession>(rows: T[]): T[] {
  if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) return [];
  return rows.filter((item) => (!filters.startDate || item.sessionDate >= filters.startDate)
    && (!filters.endDate || item.sessionDate <= filters.endDate)
    && (taskAttendance
      ? (!filters.taskSize || (item.taskSize ?? 'UNSIZED') === filters.taskSize)
      : (!filters.squadronId || (filters.squadronId === '__all_team__' ? !item.targetSquadronId && !item.targetGroupId && !item.taskSize : item.targetSquadronId === filters.squadronId))
        && (!filters.groupId || item.targetGroupId === filters.groupId)
        && (!filters.trainingPeriod || item.trainingPeriod === filters.trainingPeriod)))
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate)
      || sessionTimeOrder(a) - sessionTimeOrder(b)
      || a.id.localeCompare(b.id));
}
const matchingSessions = computed(() => filterSessionRows(sessions.value));
const filteredSessions = computed(() => showClosed.value ? matchingSessions.value
  : matchingSessions.value.filter(item => item.status !== 'CLOSED'));
const onlyClosed = computed(() => matchingSessions.value.length > 0 && !filteredSessions.value.length);
const nextSessionId = computed(() => filteredSessions.value.find(item =>
  (item.status === 'OPEN' || item.status === 'PLANNED') && sessionTimeOrder(item) > now.value)?.id);

function confirmHideClosed(event: MouseEvent) {
  if (!showClosed.value || selected.value?.status !== 'CLOSED') return;
  if (hasDraft.value && !window.confirm('本场考勤有未保存的修改。隐藏已关闭场次会放弃这些修改，确定继续吗？')) {
    event.preventDefault();
  }
}

const archiveSessions = computed(() => archiveKind.value === 'cancelled' ? cancelledSessions.value : historySessions.value);
const filteredArchiveSessions = computed(() => filterSessionRows(archiveSessions.value));
const matchesPage = (item: TrainingSession | HistorySession) => !attendanceType || attendanceSessionType(item) === attendanceType;
const isCurrentSession = (item: TrainingSession) => matchesPage(item) && !item.finalizedAt && item.status !== 'CANCELLED';
const sessionTypeQuery = attendanceType ? `?sessionType=${attendanceType}` : '';
const currentSessionsPath = `/attendance/sessions${sessionTypeQuery}`;

async function openArchive(kind: ArchiveKind, id = '') {
  if (disposed) return;
  const request = ++archiveRequest;
  archiveKind.value = kind;
  archiveSessionId.value = id;
  archiveLoading.value = true;
  archiveError.value = '';
  try {
    const rows = await api<HistorySession[]>(`/attendance/sessions/${kind}${sessionTypeQuery}`);
    if (request !== archiveRequest) return;
    const target = kind === 'history' ? historySessions : cancelledSessions;
    target.value = rows.filter(matchesPage);
  } catch (reason) {
    if (request === archiveRequest) archiveError.value = reason instanceof Error ? reason.message : '考勤档案加载失败';
  } finally {
    if (request === archiveRequest) archiveLoading.value = false;
  }
}
function reloadArchive() {
  if (archiveKind.value) void openArchive(archiveKind.value, archiveSessionId.value);
}
function closeArchive() {
  archiveRequest++;
  archiveKind.value = null;
}
function deleteCancelledSession(item: Pick<HistorySession,
  'id' | 'name' | 'sessionDate' | 'sessionType' | 'trainingPeriod' | 'status' | 'semesterStatus' | 'finalizedAt'>) {
  if (!canManageAttendance.value || item.status !== 'CANCELLED'
    || item.finalizedAt || !['ACTIVE', 'REVIEW'].includes(item.semesterStatus ?? '')) return;
  closeArchive();
  deletionTarget.value = {
    id: item.id, name: item.name, sessionDate: item.sessionDate, sessionType: attendanceSessionType(item),
  };
}
function clearFilters() { Object.assign(filters, { startDate: '', endDate: '', squadronId: '', groupId: '', trainingPeriod: '', taskSize: '' }); }
function clearSelection() {
  undoSeal();
  staleDraft.value = false;
  detailRequest++;
  selectedId.value = '';
  memberSearch.value = '';
  memberStatusFilter.value = null;
  selected.value = null;
  members.value = [];
  options.value = [];
  detailLoading.value = false;
}
watch(() => [showClosed.value, filters.startDate, filters.endDate, filters.squadronId, filters.groupId, filters.trainingPeriod, filters.taskSize], () => {
  if (filteredSessions.value.some((item) => item.id === selectedId.value)) return;
  const first = filteredSessions.value[0];
  if (first) void selectSession(first.id);
  else clearSelection();
});

const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役',
};

async function lookupSession(id: string) {
  try {
    return await api<SessionSummary>(`/attendance/sessions/${encodeURIComponent(id)}/summary`);
  } catch (reason) {
    if (reason instanceof ApiError && (reason.status === 400 || reason.status === 404)) return undefined;
    throw reason;
  }
}

async function loadSessions(preferredId?: string) {
  if (disposed) return;
  const request = ++listRequest;
  loading.value = true;
  error.value = '';
  try {
    const legacy = route.name === 'attendance';
    const rows = legacy ? [] : await api<TrainingSession[]>(currentSessionsPath);
    if (request !== listRequest) return;
    const linkedSession = preferredId ? rows.find((item) => item.id === preferredId) ?? await lookupSession(preferredId) : undefined;
    if (request !== listRequest) return;
    const linkedType = (legacy || attendanceType) && linkedSession ? attendanceSessionType(linkedSession) : undefined;
    if (legacy || (linkedType && linkedType !== attendanceType)) {
      await router.replace({ name: attendanceRouteName(linkedType ?? 'TRAINING'), query: route.query, hash: route.hash });
      return;
    }

    sessions.value = rows.filter(isCurrentSession);
    if (linkedSession?.status === 'CLOSED' && !linkedSession.finalizedAt) {
      showClosed.value = true;
      if (!matchingSessions.value.some(item => item.id === preferredId)) clearFilters();
    }
    loading.value = false;
    const preferred = preferredId || selectedId.value;
    const target = filteredSessions.value.find((item) => item.id === preferred)?.id || filteredSessions.value[0]?.id;
    const detail = target ? selectSession(target) : clearSelection();
    if (preferredId) closeArchive();
    const archive = linkedSession?.status === 'CANCELLED' ? openArchive('cancelled', linkedSession.id)
      : linkedSession?.finalizedAt ? openArchive('history', linkedSession.id) : undefined;
    await Promise.all([detail, archive]);
    if (request !== listRequest) return;
    if (preferredId && !linkedSession) error.value = '此场次已不存在或不在可查看范围。';
  } catch (reason) {
    if (request === listRequest) error.value = reason instanceof Error ? reason.message : `${sessionKind}场次加载失败`;
  } finally {
    if (request === listRequest) loading.value = false;
  }
}

function canRefreshSessions() {
  return Boolean(attendanceType) && !disposed && !loading.value && !detailLoading.value && !saving.value
    && !sealPending.value && !showEditForm.value && !showRoster.value && !showCancelForm.value && !deletionTarget.value
    && !archiveKind.value && !staleDraft.value;
}

async function refreshSessions() {
  if (refreshingSessions || !canRefreshSessions()) return;
  refreshingSessions = true;
  const listVersion = listRequest;
  const detailVersion = detailRequest;
  try {
    const rows = await api<TrainingSession[]>(currentSessionsPath);
    if (!canRefreshSessions() || listRequest !== listVersion || detailRequest !== detailVersion) return;
    const current = selected.value;
    const updated = rows.filter(isCurrentSession);
    const latest = updated.find(item => item.id === selectedId.value);
    const changed = current && (!latest || latest.status !== current.status || latest.revision !== current.revision);
    if (changed && hasDraft.value) {
      staleDraft.value = true;
      return;
    }
    sessions.value = updated;
    if (current && latest && !changed) {
      current.automaticCloseAt = latest.automaticCloseAt;
      current.automaticSealAt = latest.automaticSealAt;
      return;
    }
    const target = filteredSessions.value.find(item => item.id === selectedId.value) ?? filteredSessions.value[0];
    if (target) await selectSession(target.id);
    else clearSelection();
  } catch {
    // Retain the current page on a transient background failure and retry on the next tick.
  } finally {
    refreshingSessions = false;
  }
}

function refreshVisibleSessions() {
  if (!document.hidden) void refreshSessions();
}

function reloadStaleDraft() {
  if (window.confirm('重新读取会放弃当前未保存的修改，确定继续吗？')) void loadSessions(selectedId.value);
}

async function selectSession(id: string) {
  if (disposed) return;
  showRoster.value = false;
  undoSeal();
  staleDraft.value = false;
  if (selectedId.value !== id) {
    memberSearch.value = '';
    memberStatusFilter.value = null;
  }
  const request = ++detailRequest;
  selectedId.value = id;
  selected.value = null;
  detailLoading.value = true;
  error.value = '';
  try {
    const result = await api<{ session: TrainingSession; members: AttendanceMember[]; options: AttendanceOption[] }>(`/attendance/sessions/${encodeURIComponent(id)}`);
    if (request !== detailRequest) return;
    if (attendanceType && attendanceSessionType(result.session) !== attendanceType) {
      clearSelection();
      error.value = `所选场次不属于${sessionKind}考勤。`;
      return;
    }
    selected.value = result.session;
    members.value = result.members.map((item) => ({
      ...item, notes: item.notes ?? '', savedStatus: item.attendanceStatus, savedNotes: item.notes ?? '',
    }));
    options.value = result.options;
  } catch (reason) {
    if (request === detailRequest) error.value = reason instanceof Error ? reason.message : '考勤名单加载失败';
  } finally {
    if (request === detailRequest) detailLoading.value = false;
  }
}

async function onSessionDeleted(message: string) {
  cancelledSessions.value = cancelledSessions.value.filter((item) => item.id !== deletionTarget.value?.id);
  deletionTarget.value = null;
  notice.value = message;
  selectedId.value = '';
  selected.value = null;
  members.value = [];
  await loadSessions();
}

function localScheduledTime(value: string | null) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value));
}

async function rosterSaved(message: string) {
  showRoster.value = false;
  notice.value = message;
  trainingCategory.value = '';
  memberSearch.value = '';
  memberStatusFilter.value = null;
  await loadSessions(selectedId.value);
}

function openEditSession() {
  if (!selected.value || !canManageSelected.value) return;
  Object.assign(editForm, {
    name: selected.value.name,
    scheduledTime: localScheduledTime(selected.value.scheduledAt),
    endTime: localScheduledTime(selected.value.endsAt),
    location: selected.value.location ?? '',
    targetSquadronId: selected.value.targetSquadronId ?? '',
    targetGroupId: selected.value.targetGroupId ?? '',
  });
  audiencePreview.value = null;
  audiencePreviewLoading.value = false;
  audienceResolution.value = '';
  transferSessionId.value = '';
  editError.value = '';
  showEditForm.value = true;
  editParticipantIds.value = selected.value.targetGroupId ? [...(selected.value.participantIds ?? [])] : null;
  if (selected.value.sessionType === 'TRAINING') void refreshGroups();
  if (selected.value.targetGroupId) void loadEditCandidates();
}

async function refreshGroups() {
  if (editContextLoading.value) return;
  editContextLoading.value = true;
  editContextError.value = '';
  try {
    const context = await api<{ squadrons: typeof schedulingSquadrons.value; groups?: typeof schedulingGroups.value }>('/attendance/scheduling-context');
    schedulingSquadrons.value = context.squadrons ?? [];
    schedulingGroups.value = context.groups ?? [];
  } catch (reason) {
    editContextError.value = reason instanceof Error ? reason.message : '发布对象加载失败';
  } finally {
    editContextLoading.value = false;
  }
}
async function publishGroup(id: string) {
  showGroups.value = false;
  await router.push({ name: 'calendar', query: { action: 'schedule', groupId: id } });
}
async function loadEditCandidates() {
  editRosterLoading.value = true;
  try { editCandidates.value = await api<TrainingGroupMember[]>('/training-groups/candidates'); }
  catch (reason) { editError.value = reason instanceof Error ? reason.message : '可选队员读取失败'; }
  finally { editRosterLoading.value = false; }
}
function editMembers(ids: string[]) {
  editParticipantIds.value = ids; audienceRequest++; audiencePreview.value = null; audiencePreviewLoading.value = false;
  audienceResolution.value = ''; transferSessionId.value = ''; editError.value = '';
}
async function syncGroupMembers() {
  if (!editForm.targetGroupId || editingAudience.value) return;
  const request = audienceRequest, groupId = editForm.targetGroupId;
  try {
    const result = await api<{ groups: TrainingGroup[] }>('/training-groups');
    if (request !== audienceRequest || !showEditForm.value || groupId !== editForm.targetGroupId) return;
    const group = result.groups.find((item) => item.id === groupId);
    if (!group) throw new Error('备赛小组已不可用，请重新选择');
    editMembers(group.members.filter(item => trainingMemberMatchesCategory(item.memberType, selected.value?.targetMemberCategory)).map(item => item.id));
    await loadAudiencePreview();
  } catch (reason) { if (request === audienceRequest) editError.value = reason instanceof Error ? reason.message : '小组名单读取失败'; }
}
function audienceBody() {
  return { targetSquadronId: editForm.targetSquadronId || null,
    ...(editForm.targetGroupId ? { targetGroupId: editForm.targetGroupId,
      ...(editParticipantIds.value !== null ? { participantIds: editParticipantIds.value } : {}) } : {}) };
}

function closeEditSession() {
  if (editingSession.value || editingAudience.value) return;
  audienceRequest++;
  audiencePreviewLoading.value = false;
  showEditForm.value = false;
}

async function loadAudiencePreview() {
  const request = ++audienceRequest;
  audiencePreview.value = null;
  audienceResolution.value = '';
  transferSessionId.value = '';
  editError.value = '';
  audiencePreviewLoading.value = false;
  if (!selected.value || !audienceChanged.value) return;
  audiencePreviewLoading.value = true;
  try {
    const preview = await api<AudiencePreview>(`/attendance/sessions/${selected.value.id}/audience-preview`, {
      method: 'POST', body: JSON.stringify(audienceBody()),
    });
    if (request === audienceRequest && showEditForm.value) {
      if (editForm.targetGroupId && editParticipantIds.value === null && preview.members) editParticipantIds.value = preview.members.map((item) => item.id);
      audiencePreview.value = preview;
    }
  } catch (reason) {
    if (request === audienceRequest) editError.value = reason instanceof Error ? reason.message : '发布对象预览失败';
  } finally {
    if (request === audienceRequest) audiencePreviewLoading.value = false;
  }
}

async function saveSessionEdit() {
  if (!selected.value || editDetailsLocked.value) return;
  if (editTimeChanged.value && (selected.value.sessionType === 'TRAINING' || editForm.endTime) && !validTimeRange(editForm.scheduledTime, editForm.endTime)) { editError.value = '请填写同一天内的开始、结束时间，结束须晚于开始'; return; }
  editingSession.value = true;
  editError.value = '';
  try {
    const result = await api<{ message: string }>(`/attendance/sessions/${selected.value.id}`, {
      method: 'PATCH', body: JSON.stringify({ name: editForm.name, location: editForm.location,
        ...(editTimeChanged.value ? { scheduledTime: editForm.scheduledTime, endTime: editForm.endTime } : {}) }),
    });
    notice.value = result.message;
    audienceRequest++;
    showEditForm.value = false;
    await loadSessions(selected.value.id);
  } catch (reason) {
    editError.value = reason instanceof Error ? reason.message : '场次信息修改失败';
  } finally {
    editingSession.value = false;
  }
}

async function saveAudienceEdit() {
  if (!selected.value || !audienceChanged.value || !audiencePreview.value || editingAudience.value) return;
  if (audiencePreview.value.affectedLeaves.length && !audienceResolution.value) {
    editError.value = '请选择如何处理移出范围队员的请假'; return;
  }
  if (audienceResolution.value === 'TRANSFER' && !transferSessionId.value) {
    editError.value = '请选择转入场次'; return;
  }
  editingAudience.value = true;
  editError.value = '';
  try {
    const result = await api<{ message: string }>(`/attendance/sessions/${selected.value.id}/audience`, {
      method: 'PATCH', body: JSON.stringify({
        ...audienceBody(),
        impactRevision: audiencePreview.value.impactRevision,
        ...(audienceResolution.value ? { resolution: audienceResolution.value } : {}),
        ...(audienceResolution.value === 'TRANSFER' ? { transferSessionId: transferSessionId.value } : {}),
      }),
    });
    notice.value = result.message;
    audienceRequest++;
    showEditForm.value = false;
    await loadSessions(selected.value.id);
  } catch (reason) {
    editError.value = reason instanceof Error ? reason.message : '发布对象修改失败';
    audiencePreview.value = null;
    audienceResolution.value = ''; transferSessionId.value = '';
    audiencePreview.value = null;
  } finally {
    editingAudience.value = false;
  }
}

function openCancelSession() {
  if (!selected.value || !canCancelSelected.value) return;
  cancelForm.mode = 'CANCEL';
  cancelForm.reason = '';
  showCancelForm.value = true;
}

async function cancelSession() {
  if (!selected.value || !canCancelSelected.value) return;
  if (cancelForm.mode === 'ERASE') {
    showCancelForm.value = false;
    deletionTarget.value = selected.value;
    return;
  }
  cancellingSession.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string; cancelledLeaves: number }>(`/attendance/sessions/${selected.value.id}/cancel`, {
      method: 'POST', body: JSON.stringify({ reason: cancelForm.reason }),
    });
    notice.value = result.message;
    showCancelForm.value = false;
    await loadSessions();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '场次取消失败';
  } finally {
    cancellingSession.value = false;
  }
}

function setAllPresent() {
  if (!canEditAttendance.value) return;
  for (const member of editableCategoryMembers.value) {
    if (!member.hasApprovedLeave && !['LEAVE_PERSONAL', 'LEAVE_SICK'].includes(member.attendanceStatus)) member.attendanceStatus = 'PRESENT';
  }
}

async function saveAttendance(closeSession = false, finalizeSession = false) {
  if (!canEditAttendance.value || !selected.value) return;
  const { id, revision, sessionType } = selected.value;
  if ((closeSession || finalizeSession) && !canManageWholeSession.value) return;
  const category = closeSession || finalizeSession ? '' : activeCategory.value;
  const roster = (category ? categoryMembers.value : members.value).filter((member) => member.canEditAttendance !== false);
  if (!roster.length) return;
  if (closeSession && !window.confirm(sessionType === 'TASK'
    ? '确认保存并关闭本场任务考勤吗？关闭后仍可核对考勤，封账后正式入账。'
    : '确认保存所有队员的考勤并关闭整场训练吗？关闭后停止接受新请假，负责人仍可复核。')) return;
  const otherDrafts = new Map<string, Partial<Pick<AttendanceMember, 'attendanceStatus' | 'notes'>>>();
  if (category) {
    for (const member of members.value) {
      if (matchesMemberCategory(member.memberType, category)) continue;
      const draft: Partial<Pick<AttendanceMember, 'attendanceStatus' | 'notes'>> = {};
      if (member.attendanceStatus !== member.savedStatus) draft.attendanceStatus = member.attendanceStatus;
      if (member.notes !== member.savedNotes) draft.notes = member.notes;
      otherDrafts.set(member.id, draft);
    }
  }
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/attendance/sessions/${id}/records`, {
      method: 'PUT',
      body: JSON.stringify({
        records: roster.map((item) => ({ userId: item.id, status: item.attendanceStatus, notes: item.notes || undefined })),
        closeSession, finalizeSession, expectedRevision: revision,
      }),
    });
    notice.value = squadAttendanceOnly.value ? '本分队考勤已保存'
      : category ? (category === 'reserve' ? '预备役考勤已保存' : '正式役考勤已保存') : result.message;
    if (selected.value?.id === id) {
      await loadSessions(closeSession ? undefined : id);
      if (selected.value?.id === id) {
        for (const member of members.value) Object.assign(member, otherDrafts.get(member.id));
      }
    }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '考勤保存失败';
  } finally {
    saving.value = false;
  }
}

function undoSeal() {
  clearTimeout(sealTimer);
  clearInterval(sealClock);
  sealTimer = undefined;
  sealClock = undefined;
  sealPending.value = false;
  sealProgress.value = 0;
}
function startSeal() {
  if (!canManageWholeSession.value || !canEditAttendance.value || selected.value?.status !== 'CLOSED') return;
  const id = selected.value.id;
  const started = Date.now();
  sealPending.value = true;
  sealProgress.value = 0;
  sealClock = setInterval(() => { sealProgress.value = Math.min((Date.now() - started) / 3000, 1); }, 30);
  sealTimer = setTimeout(async () => {
    undoSeal();
    if (selected.value?.id === id) await saveAttendance(false, true);
  }, 3000);
}
onBeforeUnmount(() => {
  disposed = true;
  clearInterval(sessionClock);
  if (attendanceType) document.removeEventListener('visibilitychange', refreshVisibleSessions);
  listRequest++;
  detailRequest++;
  archiveRequest++;
  undoSeal();
});

function formatDate(value: string) {
  return value.slice(0, 10);
}

function periodLabel(item: TrainingSession) {
  return attendanceSessionType(item) === 'TASK' ? item.taskSize ? taskSizeLabels[item.taskSize] : '任务' : trainingPeriodLabels[item.trainingPeriod];
}

function sessionStatusText(status: TrainingSession['status'], finalizedAt?: string | null) {
  if (finalizedAt) return '已封账';
  if (status === 'CANCELLED') return '已取消';
  if (status === 'CLOSED') return '已关闭';
  return '登记中';
}

function sessionStatusClass(status: TrainingSession['status']) {
  if (status === 'CANCELLED') return 'rejected';
  if (status === 'CLOSED') return 'cancelled';
  return 'approved';
}

onMounted(async () => {
  if (attendanceType) document.addEventListener('visibilitychange', refreshVisibleSessions);
  sessionClock = setInterval(() => {
    now.value = Date.now();
    refreshVisibleSessions();
  }, 30_000);
  await loadSessions(typeof route.query.sessionId === 'string' ? route.query.sessionId : undefined);
});
watch(() => route.query?.sessionId, (id) => {
  if (typeof id === 'string' && id && route.meta?.attendanceType === attendanceType) void loadSessions(id);
});
</script>

<template>
  <PageHeading :eyebrow="squadAttendanceOnly ? '场次考勤 · 仅本分队' : '场次考勤'"
    :title="`${sessionKind}考勤`" :subtitle="attendanceSummary">
    <div class="attendance-toolbar">
      <RouterLink v-if="canManageAttendance && !taskAttendance" class="secondary-button" data-tutorial="training-groups" to="/training-groups">
        <IconFlag :size="17" aria-hidden="true" />备赛小组管理
      </RouterLink>
      <button class="secondary-button" data-tutorial="training-history" type="button" aria-label="查看封账场次历史" @click="openArchive('history')">
        <IconHistory :size="17" aria-hidden="true" />封账历史
      </button>
      <button class="secondary-button" type="button" aria-label="查看已取消场次" @click="openArchive('cancelled')">
        <IconCalendarCancel :size="17" aria-hidden="true" />已取消场次
      </button>
    </div>
  </PageHeading>

  <div v-if="notice" class="alert success" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" aria-label="关闭错误提示" @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel compact" role="status">正在读取{{ sessionKind }}场次…</div>
  <AttendanceSessionFilters v-else class="panel attendance-filter-panel" :filters="filters" :squadrons="availableSquadrons" :groups="availableGroups" :session-type="attendanceType" :disabled="saving" @change="Object.assign(filters, $event)" @clear="clearFilters" />

  <section v-if="!loading" class="session-layout">
    <aside class="panel session-list-panel">
      <div class="panel-heading">
        <h3>场次列表</h3>
        <span class="count-badge" aria-live="polite">{{ filteredSessions.length }}</span>
      </div>
      <label class="setting-toggle closed-sessions-toggle">
        <span class="setting-toggle-copy">显示已关闭场次</span>
        <input v-model="showClosed" class="setting-toggle-input" type="checkbox" role="switch"
          :disabled="saving || sealPending" @click="confirmHideClosed" />
        <span class="setting-toggle-track" aria-hidden="true"></span>
      </label>
      <p v-if="onlyClosed" class="session-list-empty">{{ matchingSessions.length }} 场{{ sessionKind }}已关闭，待封账</p>
      <p v-else-if="!filteredSessions.length" class="session-list-empty">{{ sessions.length ? '没有符合筛选条件的场次' : `暂无待登记的${sessionKind}` }}</p>
      <label v-if="filteredSessions.length" class="field-label mobile-session-picker">
        <span>选择{{ sessionKind }}场次</span>
        <span class="mobile-session-value">
          <span v-if="selectedId === nextSessionId" class="next-session-dot" aria-hidden="true"></span>
          <select :value="selectedId" :disabled="saving" @change="selectSession(($event.target as HTMLSelectElement).value)">
            <option v-for="item in filteredSessions" :key="item.id" :value="item.id">
              {{ item.id === nextSessionId ? '下一场 · ' : item.status === 'CLOSED' ? '已关闭 · ' : '' }}{{ item.name }} · {{ formatChineseMonthDay(item.sessionDate) }} {{ scheduleTime(item.scheduledAt) }} · {{ attendanceAudienceLabel(item) }} · {{ periodLabel(item) }}
            </option>
          </select>
        </span>
      </label>
      <div v-if="filteredSessions.length" class="session-list">
        <button v-for="item in filteredSessions" :key="item.id" type="button" class="session-card" :disabled="saving"
          :class="{ active: selectedId === item.id }" :aria-pressed="selectedId === item.id" @click="selectSession(item.id)">
          <span v-if="item.id === nextSessionId" class="next-session-dot" role="img"
            :aria-label="`下一场${sessionKind}`" :title="`下一场${sessionKind}`"></span>
          <span class="session-date"><strong>{{ formatDate(item.sessionDate).slice(8, 10) }}</strong><small>{{ formatDate(item.sessionDate).slice(5, 7) }}月</small></span>
          <strong class="session-name" :title="item.name">{{ item.name }}</strong>
          <span class="status-pill" :class="sessionStatusClass(item.status)">{{ sessionStatusText(item.status, item.finalizedAt) }}</span>
          <small class="session-meta">{{ sessionTimeLabel(item) }} · {{ attendanceAudienceLabel(item) }} · {{ periodLabel(item) }} · {{ item.location || '地点待定' }}</small>
        </button>
      </div>
    </aside>

    <article class="panel attendance-register">
      <div v-if="staleDraft" class="alert error" role="alert">
        本场考勤已更新。重新读取会丢弃下方未保存的修改，请先复制需要保留的内容。
        <button type="button" @click="reloadStaleDraft">重新读取</button>
      </div>
      <div v-if="detailLoading" class="loading-panel compact">正在生成考勤名单…</div>
      <EmptyState v-else-if="onlyClosed" :title="`暂无待登记的${sessionKind}`" description="打开「显示已关闭场次」可继续复核。" />
      <EmptyState v-else-if="!selected" title="请选择场次" :description="sessions.length ? '选择场次后显示考勤名单。' : '可查看封账历史或已取消场次。'" />
      <template v-else>
        <div class="register-heading">
          <div class="register-title">
            <h3>{{ selected.name }}</h3>
            <span class="status-pill" :class="sessionStatusClass(selected.status)">{{ sessionStatusText(selected.status, selected.finalizedAt) }}</span>
            <p>{{ formatChineseDate(selected.sessionDate) }} {{ sessionTimeLabel(selected) }} · {{ selected.location || '地点待定' }} · {{ attendanceAudienceLabel(selected) }} · {{ periodLabel(selected) }}</p>
          </div>
          <div v-if="canEmailSelected || canManageSelected || canAdjustRoster || canCancelSelected" class="session-heading-actions">
            <button v-if="canAdjustRoster" class="secondary-button compact" type="button" :disabled="hasDraft" @click="showRoster = true">调整人员</button>
            <button v-if="canEmailSelected" class="secondary-button compact" type="button" :disabled="unsavedAttendanceStatus"
              aria-label="邮件提醒参加人员" @click="router.push({ path: '/notifications', query: { sourceType: 'SESSION', sourceId: selected.id } })">
              <IconMail :size="17" aria-hidden="true" />邮件提醒
            </button>
            <button v-if="canManageSelected" class="text-button" type="button" @click="openEditSession">编辑场次</button>
            <button v-if="canCancelSelected" class="text-button danger-text" type="button" @click="openCancelSession">{{ cancelSessionLabel }}</button>
          </div>
        </div>
        <p v-if="canAdjustRoster && hasDraft" class="muted">有未保存的考勤修改，请先保存或还原，再调整{{ sessionKind }}人员。</p>
        <p v-if="canEmailSelected && unsavedAttendanceStatus" class="muted">{{ activeCategory ? '邮件提醒面向整场训练，请先保存各类别的考勤草稿。' : '请先保存考勤草稿，再发送邮件提醒。' }}</p>
        <TrainingAttendanceCategorySwitch v-if="selected.sessionType === 'TRAINING' && selected.status !== 'CANCELLED'"
          v-model="trainingCategory" :disabled="saving || sealPending" />
        <div v-if="selected.status === 'CANCELLED'" class="cancelled-session-notice"><span>已取消</span><div><strong>{{ selected.cancellationReason }}</strong><p>{{ selected.cancelledByName || '负责人' }}取消于 {{ selected.cancelledAt ? formatChineseDateTime(selected.cancelledAt) : '—' }}。记录仅用于追溯，不再参与考勤和导出。</p></div></div>
        <div v-else class="attendance-summary">
          <div><span>名单人数</span><strong>{{ categoryMembers.length }}</strong></div>
          <button class="attendance-stat" type="button" :aria-pressed="memberStatusFilter === 'leave'" aria-controls="attendance-member-list" @click="toggleMemberStatusFilter('leave')">
            <span>请假人数</span><strong>{{ leaveCount }}</strong>
            <component :is="memberStatusFilter === 'leave' ? IconX : IconFilter" :size="16" aria-hidden="true" />
          </button>
          <button class="attendance-stat" type="button" :aria-pressed="memberStatusFilter === 'exception'" aria-controls="attendance-member-list" @click="toggleMemberStatusFilter('exception')">
            <span>其他异常</span><strong>{{ exceptionCount }}</strong>
            <component :is="memberStatusFilter === 'exception' ? IconX : IconFilter" :size="16" aria-hidden="true" />
          </button>
        </div>
        <EmptyState v-if="selected.status !== 'CANCELLED' && !members.length" title="本场没有适用队员" :description="selected.targetSquadronId ? '请先在中队管理中为该中队分配队员。' : '请先在队员管理中补充现役队员。'" />
        <EmptyState v-else-if="selected.status !== 'CANCELLED' && !categoryMembers.length" title="本场暂无此类别队员" description="可切换到其他类别查看名单。" />
        <template v-else-if="selected.status !== 'CANCELLED'">
          <div class="attendance-member-tools">
            <label class="search-box">
              <IconSearch :size="17" aria-hidden="true" />
              <input v-model="memberSearch" type="search" placeholder="搜索姓名、学号或账号" aria-label="搜索队员姓名或学号、账号" />
            </label>
            <span v-if="memberSearch || memberStatusFilter" role="status">{{ visibleMembers.length }} / {{ categoryMembers.length }} 人</span>
            <button v-if="sessionMutable" :disabled="!canEditAttendance || !editableCategoryMembers.length" class="secondary-button" type="button" @click="setAllPresent">
              {{ activeCategory ? '本类未请假者设为出勤' : '未请假者全设为出勤' }}
            </button>
          </div>
          <div id="attendance-member-list">
            <div v-if="!visibleMembers.length" class="attendance-member-empty">没有符合条件的队员。<button class="text-button" type="button" @click="memberSearch = ''; memberStatusFilter = null">清除搜索与筛选</button></div>
            <div v-else class="data-table-wrap attendance-table-wrap">
              <table class="data-table attendance-table">
                <thead><tr><th>队员</th><th>考勤状态</th><th>备注</th><th v-if="authSession.user?.role === 'admin'">计分</th></tr></thead>
                <tbody>
                  <tr v-for="member in visibleMembers" :key="member.id">
                    <td>
                      <strong>{{ member.displayName }}</strong>
                      <small>{{ displayAccountId(member.username) }} · {{ memberTypeLabels[member.memberType] }}</small>
                      <span v-if="member.attendanceStatus !== member.savedStatus || member.notes !== member.savedNotes" class="status-pill pending">待保存</span>
                    </td>
                    <td data-label="考勤状态">
                      <select v-model="member.attendanceStatus" class="table-select" :aria-label="`${member.displayName}的考勤状态`" :disabled="!canEditAttendance || member.canEditAttendance === false">
                        <option v-for="option in options.filter((item) => (item.value !== 'LEAVE_APPROVED' || member.hasApprovedLeave) && (selected?.sessionType === 'TRAINING' || !['LEAVE_PERSONAL', 'LEAVE_SICK'].includes(item.value)))" :key="option.value" :value="option.value">{{ option.label }}</option>
                      </select>
                      <small v-if="member.hasApprovedLeave">已匹配请假记录</small>
                    </td>
                    <td data-label="备注">
                      <input :disabled="!canEditAttendance || member.canEditAttendance === false" v-model="member.notes" class="table-input"
                        :aria-label="`${member.displayName}的考勤备注`" maxlength="200" placeholder="选填" />
                    </td>
                    <td v-if="authSession.user?.role === 'admin'" data-label="计分">
                      <span v-if="member.attendanceStatus !== member.savedStatus || member.notes !== member.savedNotes" class="muted">—</span>
                      <template v-else>
                        <strong>{{ member.scorePoints > 0 ? '+' : '' }}{{ member.scorePoints || 0 }} 分</strong>
                        <small>{{ selected.finalizedAt ? '已入账' : '待入账' }}</small>
                      </template>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>
        <div v-if="selected.taskSize && selected.taskRule" class="form-note task-scoring">
          <strong>{{ taskSizeLabels[selected.taskSize] }}</strong>
          <span>正常出任务 {{ selected.taskRule.points > 0 ? '+' : '' }}{{ selected.taskRule.points }} 分</span>
          <span>迟到、早退、缺勤 {{ (selected.taskRule.exceptionPoints ?? -selected.taskRule.points) > 0 ? '+' : '' }}{{ selected.taskRule.exceptionPoints ?? -selected.taskRule.points }} 分</span>
        </div>
        <p v-if="selected.taskNotes" class="task-attendance-notes">{{ selected.taskNotes }}</p>
        <div v-if="selected.finalizedAt" class="form-note">已封账计分，考勤和关联请假已锁定。</div>
        <div v-else-if="selected.status !== 'CANCELLED' && members.length" class="register-actions">
          <div class="registration-info">
            <div v-if="selected.automaticCloseAt || selected.automaticSealAt" class="registration-times">
              <span v-if="selected.automaticCloseAt">自动关闭 <time :datetime="selected.automaticCloseAt">{{ formatChineseDateTime(selected.automaticCloseAt, { seconds: false }) }}</time></span>
              <span v-if="selected.automaticSealAt">自动封账 <time :datetime="selected.automaticSealAt">{{ formatChineseDateTime(selected.automaticSealAt, { seconds: false }) }}</time></span>
            </div>
            <p v-if="sessionMutable && (selected.memberScopeLimited || selected.canManageEntireAudience === false)">仅可登记管理范围内的队员</p>
            <p v-else-if="selected.status === 'CLOSED' && canManageWholeSession">封账后计分并锁定考勤。</p>
          </div>
          <button v-if="sessionMutable" class="secondary-button draft-action" type="button" :disabled="!canEditAttendance || !editableCategoryMembers.length" @click="saveAttendance(false)">{{ squadAttendanceOnly ? '保存本分队考勤' : activeCategory ? '保存本类考勤' : selected.status === 'CLOSED' ? '保存' : '保存草稿' }}</button>
          <template v-if="canManageWholeSession && selected.status === 'CLOSED'">
            <button v-if="sealPending" class="seal-countdown" type="button" @click="undoSeal">
              <span class="seal-progress" aria-hidden="true" :style="{ transform: `scaleX(${sealProgress})` }"></span>
              <span aria-live="polite">{{ Math.max(1, Math.ceil(3 * (1 - sealProgress))) }} 秒后{{ activeCategory ? '整场封账' : '封账' }}</span><span class="seal-undo-label">撤销</span>
            </button>
            <button v-else class="primary-button featured-action" type="button" :disabled="saving" @click="startSeal">{{ saving ? '保存中…' : activeCategory ? '整场封账' : '封账' }}</button>
          </template>
          <button v-else-if="canManageWholeSession" class="primary-button featured-action" type="button" :disabled="saving" @click="saveAttendance(true)">{{ saving ? '保存中…' : activeCategory ? '保存并关闭整场' : '保存并关闭场次' }}</button>
        </div>
      </template>
    </article>
  </section>

  <TrainingHistoryDialog v-if="archiveKind" :key="archiveKind" :kind="archiveKind === 'cancelled' ? 'cancelled' : undefined"
    :sessions="filteredArchiveSessions" :initial-session-id="archiveSessionId" :initial-training-category="trainingCategory"
    :total-count="archiveSessions.length" :list-loading="archiveLoading" :list-error="archiveError"
    :filters="filters" :squadrons="availableSquadrons" :groups="availableGroups" :session-type="attendanceType"
    :can-manage="canManageAttendance" @close="closeArchive" @reload="reloadArchive"
    @filters-change="Object.assign(filters, $event)" @filters-clear="clearFilters" @delete-session="deleteCancelledSession" />
  <TrainingDeletionDialog v-if="deletionTarget && canManageAttendance" :key="deletionTarget.id" :session="deletionTarget" @close="deletionTarget = null" @deleted="onSessionDeleted" />
  <!-- 考勤入口已跳转统一管理页。保留原组件、状态和事件处理，恢复浮窗时取消下方注释即可。
  <TrainingGroupsDialog v-if="showGroups && canManageAttendance" @close="showGroups = false" @changed="refreshGroups" @publish="publishGroup" />
  -->

  <SessionRosterDialog v-if="showRoster && selected && canAdjustRoster && !hasDraft" :key="selected.id"
    :session-id="selected.id" :session-type="selected.sessionType" @close="showRoster = false" @saved="rosterSaved" />
  <div v-if="showEditForm" class="modal-backdrop" @click.self="closeEditSession" @keydown.esc="closeEditSession">
    <div class="modal-card audience-edit-modal" role="dialog" aria-modal="true" aria-labelledby="edit-session-title">
      <div class="modal-heading"><div><h3 id="edit-session-title">修改场次信息</h3><p class="modal-subtitle">{{ formatChineseDate(selected?.sessionDate) }} · 更改日期或类型需取消后重建</p></div><button type="button" aria-label="关闭编辑场次弹窗" :disabled="editingSession || editingAudience" @click="closeEditSession">×</button></div>
      <form @submit.prevent="saveSessionEdit">
        <fieldset class="edit-section" :disabled="editDetailsLocked || editingSession || editingAudience">
          <legend>基本信息</legend>
          <label class="field-label"><span>场次名称</span><input v-model="editForm.name" minlength="2" maxlength="120" required /></label>
          <div class="form-columns"><label class="field-label"><span>开始 / 集合时间</span><input v-model="editForm.scheduledTime" type="time" :required="editTimeChanged" /></label><label class="field-label"><span>结束时间{{ selected?.sessionType === 'TASK' ? '（选填）' : '' }}</span><input v-model="editForm.endTime" type="time" :min="editForm.scheduledTime" :required="editTimeChanged && selected?.sessionType === 'TRAINING'" /></label><label class="field-label"><span>地点</span><input v-model="editForm.location" maxlength="120" /></label></div>
          <p v-if="selected?.sessionType === 'TRAINING' && !selected.endsAt" class="form-note">调整时段需补齐结束时间，仅改名称或地点可留空。</p>
        </fieldset>
        <div v-if="editDetailsLocked" class="form-note">已有请假或考勤，基本信息已锁定。</div>
        <div v-else class="modal-actions"><button class="secondary-button" type="submit" :disabled="editingSession || editingAudience">{{ editingSession ? '保存中…' : '保存基本信息' }}</button></div>
      </form>
      <section v-if="selected?.sessionType === 'TRAINING'" class="edit-section audience-edit-section" aria-label="训练人员范围">
        <h4>训练人员范围</h4>
        <label class="field-label"><span>发布对象</span><select v-model="editAudienceValue" :disabled="editingAudience || editingSession || editContextLoading || !!editContextError" @change="loadAudiencePreview"><option value="">全队</option><option v-for="item in editSquadrons" :key="item.id" :value="item.id">{{ item.name }}</option><optgroup v-if="selected.trainingPeriod === 'SPECIAL'" label="备赛小组"><option v-for="item in editGroups" :key="item.id" :value="`group:${item.id}`">{{ item.name }}</option></optgroup></select></label>
        <p v-if="editContextLoading" class="form-note" role="status">正在读取发布对象…</p>
        <div v-else-if="editContextError" class="alert error" role="alert">{{ editContextError }} <button type="button" @click="refreshGroups">重试</button></div>
        <template v-if="editForm.targetGroupId">
          <div class="group-roster-tools">
            <span>仅调整本场名单</span>
            <button class="secondary-button compact" type="button" :disabled="editingAudience || editingSession || editRosterLoading" @click="syncGroupMembers">使用小组最新名单</button>
          </div>
          <p v-if="editRosterLoading" class="form-note">正在读取可选队员…</p>
          <TrainingMemberPicker v-else :members="editRosterMembers" :model-value="editParticipantIds || []" :disabled="editingAudience || editingSession" @update:model-value="editMembers" />
        </template>
        <p v-if="audiencePreviewLoading" class="form-note" role="status">正在检查受影响的请假…</p>
        <button v-else-if="audienceChanged && !audiencePreview" class="secondary-button" type="button" :disabled="editingSession || editingAudience" @click="loadAudiencePreview">预览人员范围</button>
        <template v-if="audiencePreview && audienceChanged">
          <p v-if="editForm.targetGroupId && audiencePreview.members" class="form-note"><strong>保存后参训 {{ audiencePreview.members.length }} 人：</strong>{{ audiencePreview.members.map((item) => item.displayName).join('、') }}</p>
          <div v-if="audiencePreview.affectedLeaves.length" class="audience-impact">
            <p><strong>{{ audiencePreview.affectedLeaves.length }} 条有效请假受影响</strong>：{{ audiencePreview.affectedLeaves.map((item) => `${item.name}（${item.status === 'APPROVED' ? '已批准' : '待审批'}）`).join('、') }}</p>
            <fieldset class="cancellation-options"><legend>选择处理方式</legend>
              <label><input v-model="audienceResolution" type="radio" value="CANCEL" /><span><strong>取消这些请假</strong><small>清除对应待入账分值，队员可重新申请。</small></span></label>
              <label><input v-model="audienceResolution" type="radio" value="TRANSFER" /><span><strong>转移到已有训练</strong><small>保留审批状态，按新场次更新日期、训练类型和待入账分值。</small></span></label>
            </fieldset>
            <label v-if="audienceResolution === 'TRANSFER'" class="field-label"><span>转入场次</span><select v-model="transferSessionId" :disabled="editingAudience"><option value="">请选择训练场次</option><option v-for="item in audiencePreview.transferOptions" :key="item.id" :value="item.id">{{ formatChineseDate(item.sessionDate) }} · {{ item.name }} · {{ item.targetGroupName || item.targetSquadronName || '全队' }} · {{ trainingPeriodLabels[item.trainingPeriod] }}</option></select></label>
            <p v-if="audienceResolution === 'TRANSFER' && !audiencePreview.transferOptions.length" class="form-note warning-note">没有同时包含所有受影响队员、且没有重复请假或考勤的可转入场次。</p>
          </div>
          <p v-else class="form-note">本次调整未影响请假记录。</p>
        </template>
        <p v-if="editError" class="form-note warning-note" role="alert">{{ editError }}</p>
        <div class="modal-actions"><button class="secondary-button" type="button" :disabled="editingSession || editingAudience" @click="closeEditSession">关闭</button><button v-if="audienceChanged" class="primary-button" type="button" :disabled="!audiencePreview || audiencePreviewLoading || editingAudience || editingSession || (audiencePreview.affectedLeaves.length > 0 && (!audienceResolution || (audienceResolution === 'TRANSFER' && !transferSessionId)))" @click="saveAudienceEdit">{{ editingAudience ? '保存中…' : '保存人员范围' }}</button></div>
      </section>
      <p v-else-if="editError" class="form-note warning-note" role="alert">{{ editError }}</p>
      <div v-if="selected?.sessionType !== 'TRAINING'" class="modal-actions"><button class="secondary-button" type="button" @click="closeEditSession">关闭</button></div>
    </div>
  </div>

  <div v-if="showCancelForm" class="modal-backdrop" @click.self="!cancellingSession && (showCancelForm = false)" @keydown.esc="!cancellingSession && (showCancelForm = false)">
    <form class="modal-card cancel-session-modal" role="dialog" aria-modal="true" aria-labelledby="cancel-session-title" @submit.prevent="cancelSession">
      <div class="modal-heading"><div><h3 id="cancel-session-title">取消“{{ selected?.name }}”</h3><p class="modal-subtitle">{{ formatChineseDate(selected?.sessionDate) }}</p></div><button type="button" :aria-label="`关闭${cancelSessionLabel}弹窗`" :disabled="cancellingSession" @click="showCancelForm = false">×</button></div>
      <fieldset class="cancellation-options" :disabled="cancellingSession"><legend>处理方式</legend>
        <label><input v-model="cancelForm.mode" type="radio" value="CANCEL" :disabled="selected?.status === 'CANCELLED'" /><span><strong>常规取消</strong><small>记录取消原因，保留历史，清除待入账加减分。</small></span></label>
        <label><input v-model="cancelForm.mode" type="radio" value="ERASE" /><span><strong>彻底抹除</strong><small>{{ selected?.sessionType === 'TASK' ? '移除任务、发布名单和考勤记录，清除待入账加减分。' : '移除训练及关联请假、考勤记录，清除待入账加减分。' }}</small></span></label>
      </fieldset>
      <label v-if="cancelForm.mode === 'CANCEL'" class="field-label"><span>取消原因</span><textarea v-model="cancelForm.reason" rows="4" minlength="2" maxlength="300" :placeholder="selected?.sessionType === 'TASK' ? '例如：任务安排调整，本次任务取消' : '例如：极端天气，训练暂停'" required></textarea></label>
      <div class="form-note warning-note">{{ selected?.sessionType === 'TASK' ? '彻底抹除需继续预览并确认，操作日志会保留。' : '两种方式均清除本场待入账加减分并返还原有扣分。彻底抹除需继续预览并确认，计分冲销及操作日志会保留。' }}</div>
      <div class="modal-actions"><button class="secondary-button" type="button" :disabled="cancellingSession" @click="showCancelForm = false">返回</button><button class="secondary-button danger" type="submit" :disabled="cancellingSession">{{ cancellingSession ? '取消中…' : cancelForm.mode === 'ERASE' ? '预览抹除记录' : `确认${cancelSessionLabel}` }}</button></div>
    </form>
  </div>

</template>

<style scoped>
.attendance-toolbar,
.group-roster-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 16px;
}
.attendance-toolbar { margin-bottom: 0; }
.group-roster-tools span { margin-right: auto; color: var(--muted); font-size: 14px; }
.session-layout > * { min-width: 0; }
.attendance-filter-panel { margin-bottom: 16px; }
.session-layout .panel.session-list-panel { padding: 20px 14px 14px; }
.session-list-panel .panel-heading { align-items: center; margin-bottom: 4px; }
.session-list-empty { margin: 0; padding: 12px 6px; color: var(--muted); font-size: 14px; text-align: center; }
.closed-sessions-toggle {
  display: flex;
  margin: 0 0 12px;
  padding: 0 7px 6px;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
}
.closed-sessions-toggle .setting-toggle-track { flex-basis: 44px; width: 44px; height: 26px; }
.closed-sessions-toggle .setting-toggle-track::before { top: 2px; left: 2px; width: 22px; height: 22px; }
.closed-sessions-toggle input:checked + .setting-toggle-track::before { transform: translateX(18px); }
.session-list-panel .session-card {
  position: relative;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  gap: 4px 9px;
  padding: 12px 10px 12px 19px;
  color: var(--ink);
  background: var(--surface);
  border-color: var(--line);
}
.session-list-panel .session-card:hover { border-color: var(--control-border); }
.session-list-panel .session-card.active {
  background: var(--action-tint);
  border-color: color-mix(in srgb, var(--navy-900) 48%, var(--line));
}
.session-card .session-date { grid-row: 1 / 3; width: auto; font-variant-numeric: tabular-nums; }
.session-card .session-date strong { font-family: inherit; font-size: 20px; }
.session-card .session-date small { color: var(--muted); font-size: var(--text-list-detail); }
.session-card .session-name { font-size: var(--text-list-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-card .status-pill { font-size: 12px; padding: 3px 7px; }
.session-meta { grid-column: 2 / -1; color: var(--muted); font-size: var(--text-list-detail); line-height: 1.5; overflow-wrap: anywhere; text-wrap: pretty; }
.mobile-session-value { position: relative; min-width: 0; }
.mobile-session-picker .mobile-session-value .next-session-dot + select { padding-left: 29px; }
.next-session-dot {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  width: 8px;
  height: 8px;
  border-radius: 50%;
  color: var(--brand-highlight, var(--action-accent));
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 14%, transparent);
}
.mobile-session-value .next-session-dot { left: 12px; pointer-events: none; }
html[data-theme='dawn-formation'] .next-session-dot { color: var(--navy-900); }
.register-heading { flex-wrap: wrap; align-items: center; gap: 12px 16px; margin-bottom: 16px; }
.register-title { display: flex; flex-wrap: wrap; align-items: center; flex: 1 1 280px; min-width: 0; gap: 6px 10px; }
.register-title h3 { margin: 0; font-family: inherit; font-size: 20px; font-weight: 600; overflow-wrap: anywhere; }
.register-heading .register-title > p:last-child { flex-basis: 100%; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.session-heading-actions { gap: 6px; }
.session-heading-actions .text-button { min-height: var(--control-compact-height); font-size: 13px; }
:deep(.attendance-summary) { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
:deep(.attendance-summary > :is(div, .attendance-stat)) {
  position: relative;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-muted, var(--page-background));
}
:deep(.attendance-summary span) { font-size: 13px; color: var(--muted); line-height: 1.5; }
:deep(.attendance-summary strong) { font-family: inherit; font-size: calc(22px + 4px * var(--font-offset)); line-height: 1.2; font-variant-numeric: tabular-nums; }
:deep(.attendance-summary .attendance-stat svg) { position: absolute; top: 13px; right: 12px; color: var(--muted); }
:deep(.attendance-summary .attendance-stat:hover) { border-color: var(--control-border); }
:deep(.attendance-summary .attendance-stat[aria-pressed="true"]) {
  border-color: var(--navy-900);
  box-shadow: inset 0 0 0 1px var(--navy-900);
  background: var(--action-tint);
}
:deep(.attendance-summary .attendance-stat[aria-pressed="true"] svg) { color: var(--navy-900); }
.attendance-member-tools { align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-bottom: 16px; }
.attendance-member-tools .search-box { min-width: 0; flex: 1 1 180px; max-width: 380px; }
.attendance-member-tools .search-box svg { flex-shrink: 0; color: var(--muted); }
.attendance-member-tools .search-box input { min-width: 0; }
.attendance-member-tools > span { font-size: 13px; padding: 0; }
.attendance-member-tools > button { margin-left: auto; }
.attendance-table .status-pill { margin-top: 5px; }
.register-actions { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line); }
html[data-theme='dawn-formation'] .register-actions .draft-action {
  color: #fff; background: var(--action-accent); border-color: var(--action-accent);
}
html[data-theme='dawn-formation'] .register-actions .draft-action:hover:not(:disabled) {
  color: #fff; background: var(--action-accent-hover); border-color: var(--action-accent-hover);
}
.registration-info { flex: 1 1 300px; min-width: 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
.registration-info:empty { display: none; }
.registration-info p { margin: 0; }
.registration-times { display: flex; flex-wrap: wrap; gap: 2px 20px; }
.registration-times + p { margin-top: 4px; }
.registration-times time { color: var(--ink); font-variant-numeric: tabular-nums; font-weight: 600; }
.task-scoring { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 16px 0; }
.task-attendance-notes { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--muted); font-size: 14px; line-height: 1.6; }
.cancellation-options { border: 0; padding: 0; margin: 16px 0; display: grid; gap: 12px; }
.cancellation-options legend { margin-bottom: 10px; font-weight: 600; }
.cancellation-options label { display: flex; gap: 12px; align-items: flex-start; border: 1px solid var(--line); padding: 14px; border-radius: 10px; cursor: pointer; }
.cancellation-options input { width: 18px; height: 18px; flex: 0 0 auto; margin-top: 3px; }
.cancellation-options label:has(:checked) { border-color: var(--navy-900); background: var(--action-tint); }
.cancellation-options small { display: block; color: var(--muted); margin-top: 5px; font-size: 13px; line-height: 1.6; }
.audience-edit-modal { max-height: min(90vh, 880px); overflow-y: auto; }
.edit-section { border: 0; padding: 0; margin: 14px 0; min-width: 0; }
.edit-section .form-columns > :last-child { grid-column: 1 / -1; }
.edit-section legend, .edit-section h4 { font-size: 1rem; font-weight: 700; margin: 0 0 12px; }
.audience-edit-section { border-top: 1px solid var(--line); padding-top: 20px; }
.audience-impact { margin-top: 16px; }
.audience-impact > p { margin: 0; line-height: 1.6; }
@media (max-width: 680px) {
  .attendance-toolbar { width: 100%; }
  .attendance-toolbar > .secondary-button { flex: 1 0 auto; padding-inline: 8px; min-height: 44px; font-size: 13px; }
  .attendance-toolbar > .secondary-button svg { display: none; }
  .attendance-register .register-title { flex-basis: auto; width: 100%; }
  .attendance-register .session-heading-actions { justify-content: flex-start; }
  .attendance-register .session-heading-actions :is(.secondary-button, .text-button) { padding-inline: 8px; min-height: 44px; font-size: 13px; }
  :deep(.training-attendance-categories) { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  :deep(.attendance-summary) { gap: 8px; }
  :deep(.attendance-summary > :is(div, .attendance-stat)) { padding: 10px 8px; }
  :deep(.attendance-summary span) { font-size: 12px; }
  :deep(.attendance-summary .attendance-stat svg) { top: auto; right: 8px; bottom: 14px; width: 14px; height: 14px; }
  .attendance-member-tools { flex-direction: row; }
  .attendance-member-tools .search-box { max-width: none; }
  .attendance-member-tools > button { width: 100%; }
  .registration-info { flex-basis: 100%; }
  .audience-edit-modal { padding: 18px; max-height: calc(100dvh - 28px); }
  .audience-edit-modal input, .audience-edit-modal select { min-width: 0; font-size: 16px; min-height: 44px; }
  .audience-edit-modal .modal-actions { flex-wrap: wrap; }
}
.seal-countdown { position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 16px; min-height: 44px; padding: 12px 18px; border: 0; border-radius: 8px; background: #e5e7eb; color: #374151; white-space: nowrap; }
.seal-countdown > span:not(.seal-progress) { position: relative; z-index: 1; }
.seal-progress { position: absolute; inset: 0; background: #b6bdc8; transform-origin: left; pointer-events: none; }
.seal-undo-label { color: #163c58; text-decoration: underline; font-weight: 700; }
</style>
