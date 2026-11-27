<script setup lang="ts">
import { formatChineseDateTime } from '../date-display';
import { displayAccountId } from '../account-display';
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue';
import { api } from '../api';
import EmptyState from './EmptyState.vue';

interface Captain {
  id: string;
  username: string;
  displayName: string;
}

interface SquadMember {
  membershipId: string;
  id: string;
  username: string;
  displayName: string;
  memberType: string;
  joinedAt: string;
}

interface JoinRequest {
  id: string;
  requestType: 'INVITATION' | 'APPLICATION';
  note: string | null;
  createdAt: string;
  userId: string;
  username: string;
  displayName: string;
  createdByName: string;
}

interface ExitRequest {
  id: string;
  reason: string;
  createdAt: string;
  userId: string;
  username: string;
  displayName: string;
}

interface ManagedSquad {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  traineeSquadronCode: string;
  traineeSquadronName: string;
  captains: Captain[];
  members: SquadMember[];
  joinRequests: JoinRequest[];
  exitRequests: ExitRequest[];
}

interface MyMembership {
  membershipId: string;
  joinedAt: string;
  id: string;
  name: string;
  traineeSquadronCode: string;
  traineeSquadronName: string;
  captains: Captain[];
  pendingExitRequestId: string | null;
  pendingExitReason: string | null;
}

interface Invitation {
  id: string;
  note: string | null;
  createdAt: string;
  squadId: string;
  squadName: string;
  traineeSquadronName: string;
  invitedByName: string;
}

interface Application {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
  squadId: string;
  squadName: string;
  traineeSquadronName: string;
}

interface AvailableSquad {
  id: string;
  name: string;
  traineeSquadronCode: string;
  traineeSquadronName: string;
  captains: Captain[];
  hasPendingApplication: boolean;
}

interface MembershipContext {
  semester: { id: string; name: string; status: string } | null;
  canConfigure: boolean;
  canReadManaged: boolean;
  canManage: boolean;
  canJoin: boolean;
  managedSquads: ManagedSquad[];
  myMembership: MyMembership | null;
  myInvitations: Invitation[];
  myApplications: Application[];
  availableSquads: AvailableSquad[];
}

interface Candidate {
  id: string;
  username: string;
  displayName: string;
  memberType: string;
  squadronName: string | null;
  currentSquadId: string | null;
  currentSquadName: string | null;
}

interface TimedAction {
  remaining: number;
  timer: number;
}

const emit = defineEmits<{ changed: [] }>();
const context = ref<MembershipContext | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const assignmentSquad = ref<ManagedSquad | null>(null);
const assignmentSearch = ref('');
const assignmentNote = ref('');
const assignmentDialog = ref<HTMLElement | null>(null);
const candidates = ref<Candidate[]>([]);
const candidateLoading = ref(false);
const applicationSquad = ref<AvailableSquad | null>(null);
const applicationNote = ref('');
const exitFormOpen = ref(false);
const exitReason = ref('');
const timedActions = reactive<Record<string, TimedAction>>({});
let candidateRevision = 0;
let disposed = false;
let assignmentReturnFocus: HTMLElement | null = null;

const hasManagedSquads = computed(() => Boolean(context.value?.managedSquads.length));
const pendingApplications = computed(() => context.value?.myApplications.filter((item) => item.status === 'PENDING') ?? []);

function formatDate(value: string) {
  return formatChineseDateTime(value, { seconds: false });
}

function statusLabel(status: Application['status']) {
  return ({ PENDING: '待处理', ACCEPTED: '已通过', REJECTED: '已驳回', CANCELLED: '已结束' })[status];
}

function statusClass(status: Application['status']) {
  return ({ PENDING: 'pending', ACCEPTED: 'approved', REJECTED: 'rejected', CANCELLED: 'cancelled' })[status];
}

function timedKey(type: string, id: string) {
  return `${type}:${id}`;
}

function timedStyle(key: string) {
  const remaining = timedActions[key]?.remaining ?? 5;
  return { '--undo-progress': `${(5 - remaining) * 20}%` };
}

function scheduleAction(key: string, action: () => Promise<void>) {
  if (timedActions[key]) return;
  const state: TimedAction = { remaining: 5, timer: 0 };
  timedActions[key] = state;
  state.timer = window.setInterval(() => {
    const current = timedActions[key];
    if (!current) return;
    current.remaining -= 1;
    if (current.remaining <= 0) {
      window.clearInterval(current.timer);
      delete timedActions[key];
      void action();
    }
  }, 1_000);
}

function undoAction(key: string) {
  const current = timedActions[key];
  if (!current) return;
  window.clearInterval(current.timer);
  delete timedActions[key];
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    context.value = await api<MembershipContext>('/squad-memberships/context');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '分队成员信息加载失败';
  } finally {
    loading.value = false;
  }
}

async function refresh(message?: string) {
  if (message) notice.value = message;
  await load();
  emit('changed');
}

async function reviewJoin(id: string, decision: 'ACCEPT' | 'REJECT') {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/join-requests/${id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ decision }),
    });
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '入队请求处理失败';
  } finally {
    saving.value = false;
  }
}

async function cancelJoin(id: string) {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/join-requests/${id}/cancel`, { method: 'PATCH' });
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '请求撤回失败';
  } finally {
    saving.value = false;
  }
}

async function openAssignment(squad: ManagedSquad) {
  if (saving.value) return;
  assignmentSquad.value = squad;
  assignmentSearch.value = '';
  assignmentNote.value = '';
  notice.value = '';
  candidates.value = [];
  assignmentReturnFocus = document.activeElement as HTMLElement | null;
  const searching = searchCandidates();
  await nextTick();
  if (assignmentSquad.value?.id === squad.id) assignmentDialog.value?.focus();
  await searching;
}

function closeAssignment() {
  if (saving.value) return;
  candidateRevision++;
  assignmentSquad.value = null;
  assignmentReturnFocus?.focus();
}

function assignmentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeAssignment(); return; }
  if (event.key !== 'Tab' || !assignmentDialog.value) return;
  const controls = [...assignmentDialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')];
  if (!controls.length) { event.preventDefault(); return; }
  if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === assignmentDialog.value)) {
    event.preventDefault(); controls.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
}

async function searchCandidates() {
  if (!assignmentSquad.value) return;
  const squadId = assignmentSquad.value.id;
  const revision = ++candidateRevision;
  candidateLoading.value = true;
  error.value = '';
  try {
    const result = await api<Candidate[]>(
      `/squad-memberships/squads/${squadId}/candidates?search=${encodeURIComponent(assignmentSearch.value.trim())}`,
    );
    if (!disposed && revision === candidateRevision && assignmentSquad.value?.id === squadId) candidates.value = result;
  } catch (reason) {
    if (!disposed && revision === candidateRevision) error.value = reason instanceof Error ? reason.message : '候选队员搜索失败';
  } finally {
    if (!disposed && revision === candidateRevision) candidateLoading.value = false;
  }
}

async function assignMember(candidate: Pick<Candidate, 'id'>, squad = assignmentSquad.value) {
  if (!squad || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/squads/${squad.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId: candidate.id, note: assignmentNote.value.trim() || undefined }),
    });
    notice.value = result.message;
    candidates.value = candidates.value.map(item => item.id === candidate.id ? { ...item, currentSquadId: squad.id, currentSquadName: squad.name } : item);
    if (assignmentSquad.value?.id === squad.id) await searchCandidates();
    await load();
    emit('changed');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '直接配置分队成员失败';
  } finally {
    saving.value = false;
    await nextTick();
    if (assignmentDialog.value && !assignmentDialog.value.contains(document.activeElement)) assignmentDialog.value.focus();
  }
}

function openApplication(squad: AvailableSquad) {
  applicationSquad.value = squad;
  applicationNote.value = '';
}

async function submitApplication() {
  if (!applicationSquad.value) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/squads/${applicationSquad.value.id}/applications`, {
      method: 'POST',
      body: JSON.stringify({ note: applicationNote.value.trim() || undefined }),
    });
    applicationSquad.value = null;
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '入队申请提交失败';
  } finally {
    saving.value = false;
  }
}

async function submitExit() {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/squad-memberships/exit-requests', {
      method: 'POST',
      body: JSON.stringify({ reason: exitReason.value.trim() }),
    });
    exitFormOpen.value = false;
    exitReason.value = '';
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '退队申请提交失败';
  } finally {
    saving.value = false;
  }
}

async function cancelExit(id: string) {
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/squad-memberships/exit-requests/${id}/cancel`, { method: 'PATCH' });
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '退队申请撤回失败';
  } finally {
    saving.value = false;
  }
}

async function reviewExit(id: string, decision: 'ACCEPT' | 'REJECT') {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/exit-requests/${id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ decision }),
    });
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '退队申请处理失败';
  } finally {
    saving.value = false;
  }
}

async function kickMember(squad: ManagedSquad, member: SquadMember) {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squad-memberships/squads/${squad.id}/members/${member.id}/kick`, {
      method: 'POST',
      body: JSON.stringify({ reason: '分队长移出队员' }),
    });
    await refresh(result.message);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '移出队员失败';
  } finally {
    saving.value = false;
  }
}

onMounted(load);
onUnmounted(() => {
  disposed = true;
  candidateRevision++;
  Object.values(timedActions).forEach((action) => window.clearInterval(action.timer));
});
</script>

<template>
  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在同步分队成员与待办请求……</div>

  <template v-else-if="context">
    <section v-if="context.canReadManaged || context.canConfigure" class="panel membership-workbench">
      <div class="panel-heading">
        <div><p class="eyebrow">成员配置</p><h3>分队成员配置</h3><p>直接拉人立即入队，相关待处理申请自动结束；人员调整与退队、移出均保留记录。</p></div>
        <span class="status-pill pending">{{ context.managedSquads.reduce((sum, squad) => sum + squad.joinRequests.length + squad.exitRequests.length, 0) }} 项待办</span>
      </div>

      <EmptyState v-if="!hasManagedSquads" title="暂时没有可管理的分队" description="成为分队长后，可以直接添加预备役并处理入队、退队申请。" />
      <div v-else class="membership-squad-list">
        <article v-for="squad in context.managedSquads" :key="squad.id" class="membership-squad-card">
          <div class="membership-squad-title">
            <div><span class="status-pill" :class="squad.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ squad.status === 'ACTIVE' ? '使用中' : '已归档' }}</span><h3>{{ squad.name }}</h3><p>{{ squad.traineeSquadronName }} · {{ squad.captains.map((item) => item.displayName).join('、') }}</p></div>
            <button v-if="context.canManage && squad.status === 'ACTIVE'" class="primary-button compact" type="button" :disabled="saving" @click="openAssignment(squad)">＋ 添加预备役</button>
          </div>

          <div v-if="squad.joinRequests.length" class="workflow-block">
            <h4>入队请求</h4>
            <div v-for="request in squad.joinRequests" :key="request.id" class="workflow-row" :class="{ 'pending-removal': timedActions[timedKey('join-reject', request.id)] }" :style="timedStyle(timedKey('join-reject', request.id))">
              <span class="avatar small">{{ request.displayName.slice(-2) }}</span>
              <div class="workflow-main"><strong>{{ request.displayName }}</strong><small>{{ displayAccountId(request.username) }} · {{ request.requestType === 'APPLICATION' ? '申请加入' : `已由${request.createdByName}邀请` }} · {{ formatDate(request.createdAt) }}</small><p v-if="request.note">{{ request.note }}</p></div>
              <div class="workflow-actions" v-if="context.canManage && request.requestType === 'APPLICATION'">
                <button class="secondary-button compact" type="button" :disabled="saving" @click="reviewJoin(request.id, 'ACCEPT')">同意</button>
                <button v-if="!timedActions[timedKey('join-reject', request.id)]" class="danger-button compact" type="button" @click="scheduleAction(timedKey('join-reject', request.id), () => reviewJoin(request.id, 'REJECT'))">驳回</button>
                <button v-else class="secondary-button compact undo-button" type="button" @click="undoAction(timedKey('join-reject', request.id))">撤销驳回（{{ timedActions[timedKey('join-reject', request.id)].remaining }}）</button>
              </div>
              <div v-else-if="context.canManage" class="workflow-actions"><span class="status-pill pending">历史邀请</span><button class="secondary-button compact" type="button" :disabled="saving || squad.status !== 'ACTIVE'" @click="assignMember({ id: request.userId }, squad)">直接拉入</button><button class="text-button" type="button" @click="cancelJoin(request.id)">撤回邀请</button></div>
            </div>
          </div>

          <div v-if="squad.exitRequests.length" class="workflow-block">
            <h4>退队申请</h4>
            <div v-for="request in squad.exitRequests" :key="request.id" class="workflow-row" :class="{ 'pending-removal': timedActions[timedKey('exit-reject', request.id)] }" :style="timedStyle(timedKey('exit-reject', request.id))">
              <span class="avatar small">{{ request.displayName.slice(-2) }}</span>
              <div class="workflow-main"><strong>{{ request.displayName }}</strong><small>{{ displayAccountId(request.username) }} · {{ formatDate(request.createdAt) }}</small><p>{{ request.reason }}</p></div>
              <div v-if="context.canManage" class="workflow-actions">
                <button class="secondary-button compact" type="button" @click="reviewExit(request.id, 'ACCEPT')">同意退队</button>
                <button v-if="!timedActions[timedKey('exit-reject', request.id)]" class="danger-button compact" type="button" @click="scheduleAction(timedKey('exit-reject', request.id), () => reviewExit(request.id, 'REJECT'))">驳回</button>
                <button v-else class="secondary-button compact undo-button" type="button" @click="undoAction(timedKey('exit-reject', request.id))">撤销驳回（{{ timedActions[timedKey('exit-reject', request.id)].remaining }}）</button>
              </div>
            </div>
          </div>

          <div class="workflow-block member-roster">
            <h4>当前队员 <span>{{ squad.members.length }} 人</span></h4>
            <EmptyState v-if="!squad.members.length" title="暂无预备役队员" description="可以搜索已注册的预备役账号并直接添加，无需对方确认。" />
            <div v-else>
              <div v-for="member in squad.members" :key="member.id" class="workflow-row" :class="{ 'pending-removal': timedActions[timedKey('kick', member.id)] }" :style="timedStyle(timedKey('kick', member.id))">
                <span class="avatar small">{{ member.displayName.slice(-2) }}</span>
                <div class="workflow-main"><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }} · {{ formatDate(member.joinedAt) }} 入队</small></div>
                <div v-if="context.canManage" class="workflow-actions">
                  <button v-if="!timedActions[timedKey('kick', member.id)]" class="danger-button compact" type="button" @click="scheduleAction(timedKey('kick', member.id), () => kickMember(squad, member))">移出分队</button>
                  <button v-else class="secondary-button compact undo-button" type="button" @click="undoAction(timedKey('kick', member.id))">撤销移出（{{ timedActions[timedKey('kick', member.id)].remaining }}）</button>
                </div>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>

    <template v-if="context.canJoin">
      <section v-if="context.myMembership" class="panel my-squad-card">
        <div><p class="eyebrow">我的分队</p><span class="status-pill approved">已加入</span><h3>{{ context.myMembership.name }}</h3><p>{{ context.myMembership.traineeSquadronName }} · 分队长：{{ context.myMembership.captains.map((item) => item.displayName).join('、') }}</p><small>{{ formatDate(context.myMembership.joinedAt) }} 加入</small></div>
        <div v-if="context.myMembership.pendingExitRequestId" class="my-squad-exit-state"><span class="status-pill pending">退队审批中</span><p>{{ context.myMembership.pendingExitReason }}</p><button class="text-button" type="button" @click="cancelExit(context.myMembership.pendingExitRequestId)">撤回退队申请</button></div>
        <button v-else class="secondary-button" type="button" @click="exitFormOpen = true">申请退出分队</button>
      </section>

      <section v-if="context.myInvitations.length && !context.myMembership" class="panel reserve-request-panel">
        <div class="panel-heading"><div><p class="eyebrow">历史邀请</p><h3>之前收到的入队邀请</h3><p>之前发送的邀请仍可处理；新的队长配置直接生效，无需本人确认。</p></div></div>
        <div v-for="invite in context.myInvitations" :key="invite.id" class="workflow-row" :class="{ 'pending-removal': timedActions[timedKey('invite-reject', invite.id)] }" :style="timedStyle(timedKey('invite-reject', invite.id))">
          <span class="avatar small">邀</span><div class="workflow-main"><strong>{{ invite.squadName }}</strong><small>{{ invite.traineeSquadronName }} · {{ invite.invitedByName }}邀请 · {{ formatDate(invite.createdAt) }}</small><p v-if="invite.note">{{ invite.note }}</p></div>
          <div class="workflow-actions"><button class="primary-button compact" type="button" @click="reviewJoin(invite.id, 'ACCEPT')">确认加入</button><button v-if="!timedActions[timedKey('invite-reject', invite.id)]" class="danger-button compact" type="button" @click="scheduleAction(timedKey('invite-reject', invite.id), () => reviewJoin(invite.id, 'REJECT'))">拒绝</button><button v-else class="secondary-button compact undo-button" type="button" @click="undoAction(timedKey('invite-reject', invite.id))">撤销拒绝（{{ timedActions[timedKey('invite-reject', invite.id)].remaining }}）</button></div>
        </div>
      </section>

      <section v-if="!context.myMembership" class="panel squad-directory-join">
        <div class="panel-heading"><div><p class="eyebrow">加入分队</p><h3>申请加入分队</h3><p>可主动申请；队长直接配置后立即入队，所有待处理入队申请自动结束。同一学期只保留一个有效分队。</p></div><span v-if="pendingApplications.length" class="status-pill pending">{{ pendingApplications.length }} 项申请待处理</span></div>
        <EmptyState v-if="!context.availableSquads.length" title="暂时没有可申请的分队" description="管理员建立与你所在中队对应的分队后，会显示在这里。" />
        <div v-else class="join-squad-grid">
          <article v-for="squad in context.availableSquads" :key="squad.id"><span class="squad-cohort-mark">{{ squad.traineeSquadronCode }}</span><h4>{{ squad.name }}</h4><p>{{ squad.traineeSquadronName }}</p><small>分队长：{{ squad.captains.map((item) => item.displayName).join('、') || '待设置' }}</small><button class="primary-button compact" type="button" :disabled="squad.hasPendingApplication" @click="openApplication(squad)">{{ squad.hasPendingApplication ? '申请待处理' : '申请加入' }}</button></article>
        </div>
      </section>

      <section v-if="context.myApplications.length" class="panel application-history-panel">
        <div class="panel-heading"><div><p class="eyebrow">我的申请</p><h3>我的入队申请</h3></div></div>
        <div v-for="application in context.myApplications" :key="application.id" class="application-history-row"><div><strong>{{ application.squadName }}</strong><small>{{ application.traineeSquadronName }} · {{ formatDate(application.createdAt) }}</small></div><span class="status-pill" :class="statusClass(application.status)">{{ statusLabel(application.status) }}</span><button v-if="application.status === 'PENDING'" class="text-button" type="button" @click="cancelJoin(application.id)">撤回申请</button></div>
      </section>
    </template>
  </template>

  <div v-if="assignmentSquad" class="modal-backdrop" @click.self="closeAssignment">
    <section ref="assignmentDialog" class="modal-card wide invite-reserve-modal" role="dialog" aria-modal="true" aria-labelledby="squad-assignment-title" tabindex="-1" @keydown="assignmentKeydown">
      <div class="modal-heading"><div><p class="eyebrow">直接配置队员</p><h3 id="squad-assignment-title">添加预备役到 {{ assignmentSquad.name }}</h3><p class="modal-subtitle">中队匹配的预备役可直接加入，无需邀请或确认；已有分队的队员将调整到本分队，相关待处理申请自动结束。</p></div><button type="button" :disabled="saving" aria-label="关闭成员配置" @click="closeAssignment">×</button></div>
      <p v-if="notice" class="alert success" role="status">{{ notice }}</p><p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <form class="candidate-search-row" @submit.prevent="searchCandidates"><input v-model="assignmentSearch" aria-label="搜索预备役队员" placeholder="输入姓名或学号搜索" :disabled="saving" /><button class="secondary-button" type="submit" :disabled="saving">搜索</button></form>
      <label class="field-label"><span>配置说明（选填）</span><input v-model="assignmentNote" maxlength="300" placeholder="例如：本次分队人员安排" :disabled="saving" /></label>
      <div v-if="candidateLoading" class="loading-panel">正在搜索预备役账号……</div>
      <EmptyState v-else-if="!candidates.length" title="没有符合条件的预备役" description="请检查账号是否有效、是否为当前学期预备役，以及中队归属是否匹配。" />
      <div v-else class="candidate-list">
        <div v-for="candidate in candidates" :key="candidate.id" class="workflow-row"><span class="avatar small">{{ candidate.displayName.slice(-2) }}</span><div class="workflow-main"><strong>{{ candidate.displayName }}</strong><small>{{ displayAccountId(candidate.username) }} · {{ candidate.squadronName || '未分配中队' }}</small><small>{{ candidate.currentSquadName ? `当前分队：${candidate.currentSquadName}` : '尚未加入分队' }}</small></div><button class="primary-button compact" type="button" :disabled="candidate.currentSquadId === assignmentSquad.id || saving" @click="assignMember(candidate)">{{ candidate.currentSquadId === assignmentSquad.id ? '已在本分队' : candidate.currentSquadId ? '调整到本分队' : '直接加入' }}</button></div>
      </div>
    </section>
  </div>

  <div v-if="applicationSquad" class="modal-backdrop" @click.self="applicationSquad = null">
    <form class="modal-card" @submit.prevent="submitApplication"><div class="modal-heading"><div><p class="eyebrow">入队申请</p><h3>申请加入 {{ applicationSquad.name }}</h3></div><button type="button" @click="applicationSquad = null">×</button></div><label class="field-label"><span>申请说明（选填）</span><textarea v-model="applicationNote" maxlength="300" placeholder="可以简要说明申请原因"></textarea></label><div class="form-note">分队长同意后立即入队；若你先加入其他分队，本申请会自动取消。</div><div class="modal-actions"><button class="secondary-button" type="button" @click="applicationSquad = null">取消</button><button class="primary-button" type="submit" :disabled="saving">提交申请</button></div></form>
  </div>

  <div v-if="exitFormOpen" class="modal-backdrop" @click.self="exitFormOpen = false">
    <form class="modal-card" @submit.prevent="submitExit"><div class="modal-heading"><div><p class="eyebrow">退队申请</p><h3>申请退出当前分队</h3></div><button type="button" @click="exitFormOpen = false">×</button></div><label class="field-label"><span>退队原因</span><textarea v-model="exitReason" minlength="2" maxlength="300" required placeholder="请填写退队原因"></textarea></label><div class="form-note">提交后由本分队任一分队长处理；审批通过前你的分队归属仍然有效。</div><div class="modal-actions"><button class="secondary-button" type="button" @click="exitFormOpen = false">取消</button><button class="primary-button" type="submit" :disabled="saving">提交退队申请</button></div></form>
  </div>
</template>
