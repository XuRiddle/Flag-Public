<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate } from '../date-display';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import type { MemberType, UserRole } from '../types';

import { registrationPositionDisabled, presidiumPositions, type RegistrationDutyGroup as DutyGroup, type RegistrationPosition as PositionCode } from '../registration';
import MemberTypeSelect from '../components/MemberTypeSelect.vue';
import GradeSelect from '../components/GradeSelect.vue';
import { defaultMemberType } from '../member-profile';
type TransitionKind = 'CONTINUE' | 'PROMOTE' | 'DEMOTE' | 'RETAIN' | 'RETIRE';

interface SourceSemester {
  id: string; name: string; startsOn: string; endsOn: string; baseHours: number;
  status: 'ACTIVE' | 'REVIEW' | 'CLOSED'; isActive: boolean; memberCount: number;
}

interface SourceMember {
  id: string; username: string; displayName: string; studentNo: string | null;
  sourceRole: UserRole; memberType: MemberType; gradeLabel: string | null;
  dutyGroup: DutyGroup | null; orgUnit: string | null; positionCodes: PositionCode[];
  squadronName: string | null; openLoanCount: number; pendingLeaveCount: number;
  pendingAssetRequestCount: number;
}

interface TransitionContext {
  sources: SourceSemester[];
  source: SourceSemester;
  suggestion: { name: string; startsOn: string; endsOn: string; baseHours: number };
  positions: Array<{ code: PositionCode; name: string }>;
  members: SourceMember[];
}

interface TransitionDraft {
  userId: string;
  source: SourceMember;
  targetMemberType: MemberType;
  targetRole: UserRole;
  targetDutyGroup: DutyGroup | null;
  targetGradeLabel: string | null;
  positionCodes: PositionCode[];
  isActive: boolean;
}

interface PreviewResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  summary: Record<TransitionKind | 'roleChanges' | 'positionAssignments' | 'positionRemovals' | 'total', number>;
  source: { id: string; name: string; status: string };
  target: { name: string; startsOn: string; endsOn: string; baseHours: number };
  changes: Array<{
    userId: string; username: string; displayName: string; kind: TransitionKind;
    sourceMemberType: MemberType; targetMemberType: MemberType;
    sourceRole: UserRole; targetRole: UserRole; targetDutyGroup: DutyGroup | null;
    targetGradeLabel: string | null; positionCodes: PositionCode[]; isActive: boolean;
    changedFields: string[]; warnings: string[];
  }>;
  previewToken: string | null;
}

const context = ref<TransitionContext | null>(null);
const drafts = ref<TransitionDraft[]>([]);
const selectedIds = ref<string[]>([]);
const step = ref(1);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const preview = ref<PreviewResult | null>(null);
const confirmation = ref('');
const completed = ref<{ id: string; message: string } | null>(null);
const positionEditorId = ref<string | null>(null);
const bulkDutyGroup = ref<DutyGroup>('TRAINING');
const bulkRole = ref<UserRole>('member');
const form = reactive({
  sourceSemesterId: '', targetName: '', targetStartsOn: '', targetEndsOn: '', targetBaseHours: 20,
});

const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役',
  formal: '正式役', retained: '留队', retired: '已退队',
};
const roleLabels: Record<UserRole, string> = { observer: '参观者', member: '普通账号', leader: '历史角色（已停用）', admin: '主席团级系统管理员' };
const assignableRoles: UserRole[] = ['member', 'admin'];
const dutyGroupLabels: Record<DutyGroup, string> = { TRAINING: '训练组', LOGISTICS: '后勤组', PUBLICITY: '活动宣教组', PRESIDIUM:'主席团' };
const kindLabels: Record<TransitionKind, string> = {
  CONTINUE: '延续', PROMOTE: '晋升', DEMOTE: '降职', RETAIN: '留队', RETIRE: '退队',
};
const statusLabels: Record<SourceSemester['status'], string> = { ACTIVE: '进行中', REVIEW: '结算复核', CLOSED: '已封账' };
const allSelected = computed(() => Boolean(drafts.value.length) && selectedIds.value.length === drafts.value.length);
const positionEditor = computed(() => drafts.value.find((item) => item.userId === positionEditorId.value) ?? null);
const changedCount = computed(() => preview.value?.changes.filter((item) => item.changedFields.length).length ?? 0);

function sourceProfile(member: SourceMember) {
  return [memberTypeLabels[member.memberType], member.orgUnit, member.gradeLabel].filter(Boolean).join(' · ');
}

function transitionKindOf(item: TransitionDraft): TransitionKind {
  if (!item.isActive || item.targetMemberType === 'retired') return 'RETIRE';
  if (item.targetMemberType === 'retained' && item.source.memberType !== 'retained') return 'RETAIN';
  if (item.targetMemberType === item.source.memberType) return 'CONTINUE';
  const rank: Record<MemberType, number> = { retired: 0, reserve_first: 1, reserve_second: 2, formal: 3, retained: 4 };
  return rank[item.targetMemberType] > rank[item.source.memberType] ? 'PROMOTE' : 'DEMOTE';
}

function resetPreview() {
  preview.value = null;
  confirmation.value = '';
  completed.value = null;
}

async function loadContext(sourceSemesterId?: string) {
  loading.value = true;
  error.value = '';
  try {
    const query = sourceSemesterId ? `?sourceSemesterId=${encodeURIComponent(sourceSemesterId)}` : '';
    const data = await api<TransitionContext>(`/semester-transitions/context${query}`);
    context.value = data;
    form.sourceSemesterId = data.source.id;
    form.targetName = data.suggestion.name;
    form.targetStartsOn = data.suggestion.startsOn;
    form.targetEndsOn = data.suggestion.endsOn;
    form.targetBaseHours = data.suggestion.baseHours;
    drafts.value = data.members.map((member) => ({
      userId: member.id,
      source: member,
      targetMemberType: member.memberType,
      targetRole: member.sourceRole,
      targetDutyGroup: member.dutyGroup,
      targetGradeLabel: member.gradeLabel,
      positionCodes: [...member.positionCodes],
      isActive: true,
    }));
    selectedIds.value = [];
    step.value = 1;
    resetPreview();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '换届数据加载失败';
  } finally {
    loading.value = false;
  }
}

function toggleAll() {
  selectedIds.value = allSelected.value ? [] : drafts.value.map((item) => item.userId);
}

function normalizeDraft(item: TransitionDraft) {
  if (item.targetMemberType === 'retired') {
    item.isActive = false;
    item.targetRole = 'member';
    item.targetDutyGroup = null;
    item.positionCodes = [];
    return;
  }
  item.isActive = true;
  item.positionCodes=item.positionCodes.filter((code)=>!registrationPositionDisabled(code,{ memberType:item.targetMemberType,dutyGroup:item.targetDutyGroup }));
  if (item.positionCodes.some((code)=>presidiumPositions.includes(code))) item.targetRole='admin';
}

function restoreItem(item: TransitionDraft) {
  item.targetMemberType = item.source.memberType;
  item.targetRole = item.source.sourceRole;
  item.targetDutyGroup = item.source.dutyGroup;
  item.targetGradeLabel = item.source.gradeLabel;
  item.positionCodes = [...item.source.positionCodes];
  item.isActive = true;
}

function selectedDrafts() {
  return drafts.value.filter((item) => selectedIds.value.includes(item.userId));
}

function bulkTransition(action: 'PROMOTE' | 'DEMOTE' | 'RETAIN' | 'RETIRE' | 'RESTORE' | 'CLEAR_POSITIONS') {
  for (const item of selectedDrafts()) {
    if (action === 'PROMOTE') {
      if (item.targetMemberType.startsWith('reserve')) item.targetMemberType = 'formal';
    } else if (action === 'DEMOTE') {
      if (item.targetMemberType === 'retained') item.targetMemberType = 'formal';
      else if (item.targetMemberType === 'formal') item.targetMemberType = 'reserve_first';
    } else if (action === 'RETAIN') item.targetMemberType = 'retained';
    else if (action === 'RETIRE') item.targetMemberType = 'retired';
    else if (action === 'RESTORE') restoreItem(item);
    else item.positionCodes = [];
    normalizeDraft(item);
  }
}

function applyBulkGroup() {
  for (const item of selectedDrafts()) {
    item.targetDutyGroup = bulkDutyGroup.value;
    item.isActive = true;
    if (bulkDutyGroup.value !== 'PUBLICITY') item.positionCodes = item.positionCodes.filter((code) => !['PUBLICITY_LEAD','PUBLICITY_MEMBER'].includes(code));
    if (bulkDutyGroup.value !== 'LOGISTICS') item.positionCodes = item.positionCodes.filter((code) => !['LOGISTICS_LEAD','LOGISTICS_MEMBER'].includes(code));
  }
}

function applyBulkRole() {
  for (const item of selectedDrafts()) {
    item.targetRole = bulkRole.value;
    if (bulkRole.value !== 'admin') item.positionCodes = item.positionCodes.filter((code) => !presidiumPositions.includes(code));
  }
}

function togglePosition(item: TransitionDraft, code: PositionCode) {
  if (item.positionCodes.includes(code)) item.positionCodes = item.positionCodes.filter((itemCode) => itemCode !== code);
  else item.positionCodes = [...item.positionCodes, code];
  if ((code === 'SQUAD_CAPTAIN' || code === 'SABER_BEARER') && item.positionCodes.includes(code)) {
    item.targetMemberType = 'formal'; item.targetDutyGroup = 'TRAINING'; item.isActive = true;
  }
  if (['LOGISTICS_LEAD','LOGISTICS_MEMBER'].includes(code) && item.positionCodes.includes(code)) {
    item.targetMemberType = 'formal'; item.targetDutyGroup = 'LOGISTICS'; item.isActive = true;
  }
  if (['PUBLICITY_LEAD','PUBLICITY_MEMBER'].includes(code) && item.positionCodes.includes(code)) { item.targetMemberType='formal'; item.targetDutyGroup='PUBLICITY'; }
  const pair: Partial<Record<PositionCode,PositionCode>> = { LOGISTICS_LEAD:'LOGISTICS_MEMBER', LOGISTICS_MEMBER:'LOGISTICS_LEAD', PUBLICITY_LEAD:'PUBLICITY_MEMBER', PUBLICITY_MEMBER:'PUBLICITY_LEAD' };
  if (pair[code] && item.positionCodes.includes(code)) item.positionCodes=item.positionCodes.filter((p)=>p!==pair[code]);
  if (presidiumPositions.includes(code) && item.positionCodes.includes(code)) {
    item.targetRole = 'admin'; item.targetDutyGroup='PRESIDIUM'; item.isActive = true;
  }
  normalizeDraft(item);
}

function payload() {
  return {
    sourceSemesterId: form.sourceSemesterId,
    targetName: form.targetName,
    targetStartsOn: form.targetStartsOn,
    targetEndsOn: form.targetEndsOn,
    targetBaseHours: form.targetBaseHours,
    items: drafts.value.map((item) => ({
      userId: item.userId,
      targetMemberType: item.targetMemberType,
      targetRole: item.targetRole,
      targetDutyGroup: item.targetDutyGroup,
      targetGradeLabel: item.targetGradeLabel,
      positionCodes: item.positionCodes,
      isActive: item.isActive,
    })),
  };
}

async function generatePreview() {
  saving.value = true;
  error.value = '';
  try {
    preview.value = await api<PreviewResult>('/semester-transitions/preview', {
      method: 'POST', body: JSON.stringify(payload()),
    });
    confirmation.value = '';
    step.value = 3;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '换届预览生成失败';
  } finally {
    saving.value = false;
  }
}

async function applyTransition() {
  if (!preview.value?.previewToken) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ id: string; message: string }>('/semester-transitions/apply', {
      method: 'POST',
      body: JSON.stringify({ ...payload(), previewToken: preview.value.previewToken, confirmation: confirmation.value }),
    });
    completed.value = result;
    step.value = 4;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '换届方案执行失败';
  } finally {
    saving.value = false;
  }
}

watch([drafts, () => ({ ...form })], () => {
  if (step.value < 3) resetPreview();
}, { deep: true });

onMounted(() => loadContext());
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">学年换届</p><h2>换届与新学年初始化向导</h2><p>先编排下一学期身份和岗位，再生成完整预览；执行后只创建待启用档案，不改动当前学期。</p></div>
  </section>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在读取换届基础数据…</div>
  <template v-else-if="context">
    <ol class="transition-steps" aria-label="换届步骤">
      <li :class="{ active: step === 1, done: step > 1 }"><span>1</span><strong>新学期</strong><small>来源与日期</small></li>
      <li :class="{ active: step === 2, done: step > 2 }"><span>2</span><strong>人员编排</strong><small>晋升与岗位</small></li>
      <li :class="{ active: step === 3, done: step > 3 }"><span>3</span><strong>安全预览</strong><small>风险与确认</small></li>
      <li :class="{ active: step === 4 }"><span>4</span><strong>创建完成</strong><small>等待启用</small></li>
    </ol>

    <section v-if="step === 1" class="panel transition-setup-panel">
      <div class="panel-heading"><div><p class="eyebrow">第一步</p><h3>确定来源与新学期</h3></div><span class="status-pill approved">当前数据不会改变</span></div>
      <div class="transition-source-card">
        <label class="field-label"><span>换届来源学期</span><select :value="form.sourceSemesterId" @change="loadContext(($event.target as HTMLSelectElement).value)"><option v-for="semester in context.sources" :key="semester.id" :value="semester.id">{{ semester.name }} · {{ statusLabels[semester.status] }} · {{ semester.memberCount }} 人</option></select></label>
        <div><span>来源状态</span><strong>{{ statusLabels[context.source.status] }}</strong><small>{{ formatChineseDate(context.source.startsOn) }} 至 {{ formatChineseDate(context.source.endsOn) }}</small></div>
        <div><span>纳入编排</span><strong>{{ drafts.length }} 人</strong><small>已退队或已停用人员不会重复带入</small></div>
      </div>
      <div class="transition-target-grid">
        <label class="field-label"><span>新学期名称</span><input v-model="form.targetName" minlength="4" maxlength="80" required /></label>
        <label class="field-label"><span>开始日期</span><ChineseDateInput v-model="form.targetStartsOn" type="date" required /></label>
        <label class="field-label"><span>结束日期</span><ChineseDateInput v-model="form.targetEndsOn" type="date" required /></label>
        <label class="field-label"><span>书院满志愿时长</span><input v-model.number="form.targetBaseHours" type="number" min="0" max="500" step="0.5" required /></label>
      </div>
      <div class="transition-safety-note"><strong>安全机制</strong><span>换届结果会保存为独立的新学期快照。只有旧学期完成封账且管理员手动启用新学期后，新身份、账号启停状态和岗位权限才会生效。</span></div>
      <div class="transition-footer"><span></span><button class="primary-button" type="button" :disabled="!drafts.length" @click="step = 2">下一步：编排人员</button></div>
    </section>

    <section v-else-if="step === 2" class="panel transition-roster-panel">
      <div class="panel-heading"><div><p class="eyebrow">第二步</p><h3>编排下一学期人员身份</h3><p>勾选队员后可批量晋升、降职、留任、退队或分配组别；岗位可逐人设置。</p></div><span class="muted">已选择 {{ selectedIds.length }} / {{ drafts.length }} 人</span></div>
      <div class="transition-bulk-toolbar">
        <button class="secondary-button" type="button" @click="toggleAll">{{ allSelected ? '取消全选' : '全选' }}</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('PROMOTE')">晋升一级</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('DEMOTE')">降职一级</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('RETAIN')">设为留任</button>
        <button class="danger" type="button" :disabled="!selectedIds.length" @click="bulkTransition('RETIRE')">办理退队</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('CLEAR_POSITIONS')">清空岗位</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('RESTORE')">恢复原值</button>
      </div>
      <div class="transition-bulk-assign">
        <label><span>批量设置组别</span><select v-model="bulkDutyGroup"><option v-for="(label, value) in dutyGroupLabels" :key="value" :value="value">{{ label }}</option></select><button type="button" :disabled="!selectedIds.length" @click="applyBulkGroup">应用组别</button></label>
        <label><span>批量账号类别</span><select v-model="bulkRole"><option v-for="value in assignableRoles" :key="value" :value="value">{{ roleLabels[value] }}</option></select><button type="button" :disabled="!selectedIds.length" @click="applyBulkRole">应用类别</button></label>
      </div>
      <EmptyState v-if="!drafts.length" title="来源学期没有在队人员" description="请先返回并选择其他来源学期。" />
      <div v-else class="data-table-wrap transition-table-wrap"><table class="data-table transition-table">
        <thead><tr><th>选择</th><th>队员 / 原身份</th><th>下一学期身份</th><th>所属组别</th><th>账号角色</th><th>年级</th><th>岗位</th><th>变化</th></tr></thead>
        <tbody><tr v-for="item in drafts" :key="item.userId" :class="{ retiring: !item.isActive }">
          <td><input v-model="selectedIds" type="checkbox" :value="item.userId" :aria-label="`选择${item.source.displayName}`" /></td>
          <td><strong>{{ item.source.displayName }}</strong><small>{{ displayAccountId(item.source.username) }} · {{ sourceProfile(item.source) }}</small><small v-if="item.source.squadronName">{{ item.source.squadronName }}</small></td>
          <td><MemberTypeSelect v-model="item.targetMemberType" allow-retired class="table-select" @change="normalizeDraft(item)" /></td>
          <td><select v-model="item.targetDutyGroup" class="table-select" :disabled="!item.isActive" @change="normalizeDraft(item)"><option :value="null">未分组</option><option v-for="(label, value) in dutyGroupLabels" :key="value" :value="value">{{ label }}</option></select></td>
          <td><select v-model="item.targetRole" class="table-select"><option v-for="value in assignableRoles" :key="value" :value="value">{{ roleLabels[value] }}</option></select></td>
          <td><GradeSelect :model-value="item.targetGradeLabel || ''" class="transition-grade-input" @update:model-value="item.targetGradeLabel=$event" @change="value=>{if(value){item.targetMemberType=defaultMemberType(value);normalizeDraft(item)}}" /></td>
          <td><button class="text-button transition-position-button" type="button" @click="positionEditorId = item.userId">配置岗位 <span v-if="item.positionCodes.length">{{ item.positionCodes.length }}</span></button></td>
          <td><span class="transition-kind" :class="transitionKindOf(item).toLowerCase()">{{ kindLabels[transitionKindOf(item)] }}</span><small v-if="item.source.openLoanCount">{{ item.source.openLoanCount }} 笔未还</small></td>
        </tr></tbody>
      </table></div>
      <div class="transition-footer"><button class="secondary-button" type="button" @click="step = 1">上一步</button><button class="primary-button" type="button" :disabled="saving" @click="generatePreview">{{ saving ? '正在校验…' : '生成安全预览' }}</button></div>
    </section>

    <section v-else-if="step === 3 && preview" class="transition-preview-layout">
      <div class="panel transition-preview-main">
        <div class="panel-heading"><div><p class="eyebrow">第三步</p><h3>换届执行预览</h3><p>{{ preview.source.name }} → {{ preview.target.name }}</p></div><span class="status-pill" :class="preview.valid ? 'approved' : 'rejected'">{{ preview.valid ? '校验通过' : '需要修改' }}</span></div>
        <div class="transition-summary-grid">
          <article><span>晋升</span><strong>{{ preview.summary.PROMOTE }}</strong></article>
          <article><span>降职</span><strong>{{ preview.summary.DEMOTE }}</strong></article>
          <article><span>留任</span><strong>{{ preview.summary.RETAIN }}</strong></article>
          <article><span>退队</span><strong>{{ preview.summary.RETIRE }}</strong></article>
          <article><span>角色变化</span><strong>{{ preview.summary.roleChanges }}</strong></article>
          <article><span>岗位新增 / 卸任</span><strong>{{ preview.summary.positionAssignments }} / {{ preview.summary.positionRemovals }}</strong></article>
        </div>
        <div v-if="preview.errors.length" class="transition-issue-list errors"><strong>必须修正</strong><ul><li v-for="message in preview.errors" :key="message">{{ message }}</li></ul></div>
        <div v-if="preview.warnings.length" class="transition-issue-list warnings"><strong>执行前提示</strong><ul><li v-for="message in preview.warnings" :key="message">{{ message }}</li></ul></div>
        <div class="panel-heading transition-change-heading"><div><p class="eyebrow">变更明细</p><h3>人员变化明细</h3></div><span class="muted">{{ changedCount }} 人发生变化</span></div>
        <div class="data-table-wrap"><table class="data-table transition-preview-table"><thead><tr><th>队员</th><th>动作</th><th>身份变化</th><th>新组别 / 角色</th><th>新岗位</th><th>变更字段</th></tr></thead><tbody><tr v-for="item in preview.changes" :key="item.userId"><td><strong>{{ item.displayName }}</strong><small>{{ displayAccountId(item.username) }}</small></td><td><span class="transition-kind" :class="item.kind.toLowerCase()">{{ kindLabels[item.kind] }}</span></td><td>{{ memberTypeLabels[item.sourceMemberType] }}<small>→ {{ memberTypeLabels[item.targetMemberType] }}</small></td><td>{{ item.targetDutyGroup ? dutyGroupLabels[item.targetDutyGroup] : '—' }}<small>{{ roleLabels[item.targetRole] }}</small></td><td>{{ item.positionCodes.map(code => context?.positions.find(position => position.code === code)?.name).join('、') || '无' }}</td><td>{{ item.changedFields.join('、') || '无变化' }}<small v-if="item.warnings.length">{{ item.warnings.join('；') }}</small></td></tr></tbody></table></div>
      </div>
      <aside class="panel transition-confirm-card">
        <p class="eyebrow">最终确认</p><h3>创建待启用学期</h3><p>执行后将新增 {{ preview.target.name }}，但不会切换当前学期，也不会立即停用退队账号。</p>
        <dl><div><dt>时间</dt><dd>{{ formatChineseDate(preview.target.startsOn) }} 至 {{ formatChineseDate(preview.target.endsOn) }}</dd></div><div><dt>编排人数</dt><dd>{{ preview.summary.total }} 人</dd></div><div><dt>当前学期</dt><dd>保持不变</dd></div></dl>
        <label class="field-label"><span>输入“确认创建新学期”</span><input v-model="confirmation" autocomplete="off" /></label>
        <button class="primary-button" type="button" :disabled="saving || !preview.valid || confirmation !== '确认创建新学期'" @click="applyTransition">{{ saving ? '正在原子写入…' : '确认执行换届方案' }}</button>
        <button class="secondary-button" type="button" :disabled="saving" @click="step = 2">返回修改</button>
      </aside>
    </section>

    <section v-else-if="step === 4 && completed" class="panel transition-complete-panel">
      <div class="transition-complete-mark">✓</div><p class="eyebrow">换届草案已就绪</p><h2>新学期换届档案已创建</h2><p>{{ completed.message }}</p>
      <div class="transition-safety-note"><strong>接下来</strong><span>请先完成旧学期结算复核与封账，再到“系统设置”启用新学期。启用时新身份、账号状态与岗位权限会一次性生效。</span></div>
      <div class="transition-complete-actions"><RouterLink class="primary-button" to="/settings">前往系统设置</RouterLink><button class="secondary-button" type="button" @click="loadContext(form.sourceSemesterId)">重新读取数据</button></div>
    </section>
  </template>

  <div v-if="positionEditor" class="modal-backdrop" @click.self="positionEditorId = null">
    <div class="modal-card transition-position-modal">
      <div class="modal-heading"><div><p class="eyebrow">岗位分配</p><h3>配置 {{ positionEditor.source.displayName }} 的下一学期岗位</h3></div><button type="button" @click="positionEditorId = null">×</button></div>
      <p class="form-note">岗位按学期独立保存。未勾选的原岗位会在新学期自动卸任，不影响来源学期记录。</p>
      <label v-for="position in context?.positions" :key="position.code" class="transition-position-option"><input type="checkbox" :checked="positionEditor.positionCodes.includes(position.code)" @change="togglePosition(positionEditor, position.code)" /><span><strong>{{ position.name }}</strong><small>{{ position.code === 'SABER_BEARER' ? '正式役；可参与正式役请假审批' : position.code === 'LOGISTICS_LEAD' ? '后勤组正式役；可登记礼服出库' : ['LOGISTICS_MEMBER','PUBLICITY_LEAD','PUBLICITY_MEMBER'].includes(position.code) ? '组内身份；沿用所属组别业务权限' : '训练或主席团职务' }}</small></span></label>
      <div class="modal-actions"><button class="primary-button" type="button" @click="positionEditorId = null">完成岗位配置</button></div>
    </div>
  </div>
</template>
