<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate } from '../date-display';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import type { MemberType, UserRole } from '../types';

import type { RegistrationDutyGroup as DutyGroup, RegistrationPosition as PositionCode } from '../registration';
import MemberTypeSelect from '../components/MemberTypeSelect.vue';
import GradeSelect from '../components/GradeSelect.vue';
type TransitionKind = 'CONTINUE' | 'PROMOTE' | 'DEMOTE' | 'RETAIN' | 'RETIRE';

interface SourceSemester {
  id: string; name: string; startsOn: string; endsOn: string; baseHours: number;
  status: 'ACTIVE' | 'REVIEW' | 'CLOSED'; isActive: boolean; memberCount: number;
}

interface SourceMember {
  id: string; username: string; displayName: string; studentNo: string | null;
  sourceRole: UserRole; memberType: MemberType; gradeLabel: string | null;
  dutyGroup: DutyGroup | null; primaryDepartmentId?: string | null; orgUnit: string | null; positionCodes: PositionCode[];
  permanentPositions: PositionCode[];
  squadronName: string | null; openLoanCount: number; pendingLeaveCount: number;
  pendingAssetRequestCount: number;
}

interface TransitionContext {
  sources: SourceSemester[];
  source: SourceSemester;
  suggestion: { name: string; startsOn: string; endsOn: string; baseHours: number };
  departments: Array<{ id: string; name: string; code: string; parentId: string | null; legacyDutyGroup: DutyGroup | null }>;
  positions: Array<{ code: PositionCode; name: string; departmentId: string }>;
  members: SourceMember[];
}

interface TransitionDraft {
  userId: string;
  source: SourceMember;
  targetMemberType: MemberType;
  targetRole: UserRole;
  targetDepartmentId: string | null;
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
    sourceRole: UserRole; targetRole: UserRole; targetDepartmentId: string | null;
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
const bulkDepartmentId = ref('');
const memberSearch = ref('');
const visibleDrafts = computed(() => {
  const search = memberSearch.value.trim().toLowerCase();
  return search ? drafts.value.filter(({ source }) =>
    [source.displayName, source.username, source.studentNo, source.squadronName]
      .some(value => value?.toLowerCase().includes(search))) : drafts.value;
});
const form = reactive({
  sourceSemesterId: '', targetName: '', targetStartsOn: '', targetEndsOn: '', targetBaseHours: 20,
});

const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役（首学期）', reserve_second: '预备役（后续学期）',
  formal: '正式役', retained: '留队', retired: '已退队',
};
const roleLabels: Record<UserRole, string> = { observer: '参观者', member: '普通账号', leader: '历史账号', admin: '管理员账号' };
const departmentNames = computed(() => {
  const catalog = new Map(context.value?.departments.map(d => [d.id, d]));
  const names = new Map<string, string>();
  for (const department of catalog.values()) {
    let current = department;
    const path = [current.name];
    for (let depth=0; current.parentId && depth<12; depth++) {
      const parent = catalog.get(current.parentId);
      if (!parent || parent.code === 'TEAM') break;
      current = parent;
      path.unshift(parent.name);
    }
    names.set(department.id, path.join(' / '));
  }
  return names;
});
function initialDepartment(member: SourceMember) {
  if (member.primaryDepartmentId && departmentNames.value.has(member.primaryDepartmentId)) return member.primaryDepartmentId;
  const code = member.dutyGroup || (member.memberType === 'formal' ? null : 'TEAM');
  return context.value?.departments.find(d => d.code === code)?.id ?? null;
}
function positionName(code: string) {
  return context.value?.positions.find(p => p.code === code)?.name ?? code;
}
const kindLabels: Record<TransitionKind, string> = {
  CONTINUE: '延续', PROMOTE: '晋升', DEMOTE: '降职', RETAIN: '留队', RETIRE: '退队',
};
const statusLabels: Record<SourceSemester['status'], string> = { ACTIVE: '进行中', REVIEW: '结算复核', CLOSED: '已封账' };
const allSelected = computed(() => visibleDrafts.value.length > 0 && visibleDrafts.value.every(item => selectedIds.value.includes(item.userId)));
const positionEditor = computed(() => drafts.value.find((item) => item.userId === positionEditorId.value) ?? null);
const changedOnly = ref(false);
const changedRows = computed(() => preview.value?.changes.filter(item => item.changedFields.length) ?? []);
const previewRows = computed(() => changedOnly.value ? changedRows.value : preview.value?.changes ?? []);

function sourceProfile(member: SourceMember) {
  return [memberTypeLabels[member.memberType], (member.primaryDepartmentId ? departmentNames.value.get(member.primaryDepartmentId) ?? member.orgUnit : member.orgUnit), member.gradeLabel].filter(Boolean).join(' · ');
}

function transitionKindOf(item: TransitionDraft): TransitionKind {
  if (!item.isActive || item.targetMemberType === 'retired') return 'RETIRE';
  if (item.targetMemberType === 'retained' && item.source.memberType !== 'retained') return 'RETAIN';
  if (item.targetMemberType === item.source.memberType
    || (item.targetMemberType.startsWith('reserve') && item.source.memberType.startsWith('reserve'))) return 'CONTINUE';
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
    bulkDepartmentId.value = '';
    memberSearch.value = '';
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
      targetDepartmentId: initialDepartment(member),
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
  selectedIds.value = allSelected.value ? [] : visibleDrafts.value.map((item) => item.userId);
}

function normalizeDraft(item: TransitionDraft) {
  if (item.targetMemberType === 'retired') {
    item.isActive = false;
    item.targetRole = 'member';
    item.targetDepartmentId = null;
    item.positionCodes = [];
    return;
  }
  item.targetRole = item.source.sourceRole;
  item.isActive = true;
}

function restoreItem(item: TransitionDraft) {
  item.targetMemberType = item.source.memberType;
  item.targetRole = item.source.sourceRole;
  item.targetDepartmentId = initialDepartment(item.source);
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

function applyBulkDepartment() {
  if (!bulkDepartmentId.value) return;
  for (const item of selectedDrafts()) if (item.isActive) item.targetDepartmentId = bulkDepartmentId.value;
}

watch(memberSearch, () => { selectedIds.value = []; });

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
      targetDepartmentId: item.targetDepartmentId,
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
    changedOnly.value = false;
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

const stepper = ref<HTMLOListElement>();
watch(step, () => {
  stepper.value?.scrollIntoView({ block: 'start' });
  stepper.value?.focus({ preventScroll: true });
}, { flush: 'post' });
watch([drafts, () => ({ ...form })], () => {
  if (step.value < 3) resetPreview();
}, { deep: true });

onMounted(() => { void loadContext(); });
</script>

<template>
  <PageHeading eyebrow="新学年筹备" title="换届向导" />
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在读取换届基础数据…</div>
  <template v-else-if="context">
    <ol ref="stepper" class="transition-steps" aria-label="换届步骤" tabindex="-1">
      <li :class="{ active: step === 1, done: step > 1 }"><span>1</span><strong>新学期</strong><small>来源与日期</small></li>
      <li :class="{ active: step === 2, done: step > 2 }"><span>2</span><strong>人员编排</strong><small>晋升与岗位</small></li>
      <li :class="{ active: step === 3, done: step > 3 }"><span>3</span><strong>安全预览</strong><small>风险与确认</small></li>
      <li :class="{ active: step === 4 }"><span>4</span><strong>创建完成</strong><small>等待启用</small></li>
    </ol>

    <section v-if="step === 1" class="panel transition-setup-panel">
      <div class="panel-heading"><div><h3>确定来源与新学期</h3></div><span class="status-pill approved">当前数据不会改变</span></div>
      <div class="transition-source-card">
        <label class="field-label"><span>换届来源学期</span><select :value="form.sourceSemesterId" @change="loadContext(($event.target as HTMLSelectElement).value)"><option v-for="semester in context.sources" :key="semester.id" :value="semester.id">{{ semester.name }} · {{ statusLabels[semester.status] }} · {{ semester.memberCount }} 人</option></select></label>
        <div><span>来源状态</span><strong>{{ statusLabels[context.source.status] }}</strong><small>{{ formatChineseDate(context.source.startsOn) }} 至 {{ formatChineseDate(context.source.endsOn) }}</small></div>
        <div><span>纳入编排</span><strong>{{ drafts.length }} 人</strong><small>已退队或已停用人员不会重复带入</small></div>
      </div>
      <div class="transition-target-grid">
        <label class="field-label"><span>新学期名称</span><input v-model="form.targetName" minlength="4" maxlength="80" required /></label>
        <label class="field-label"><span>开始日期</span><ChineseDateInput v-model="form.targetStartsOn" type="date" required /></label>
        <label class="field-label"><span>结束日期</span><ChineseDateInput v-model="form.targetEndsOn" type="date" required /></label>
        <label class="field-label"><span>全队默认满志愿时长（小时）</span><input v-model.number="form.targetBaseHours" type="number" min="0" max="500" step="0.5" required /></label>
      </div>
      <div class="transition-safety-note"><strong>沿用来源学期的计分规则和训练默认安排</strong><span>当前学期结算并手动启用后，新名单和学期任职才会生效。长期任职请在架构设置中维护。</span></div>
      <div class="transition-footer"><span></span><button class="primary-button" type="button" :disabled="!drafts.length || form.targetName.trim().length < 4 || !form.targetStartsOn || !form.targetEndsOn || form.targetBaseHours == null" @click="step = 2">下一步：编排人员</button></div>
    </section>

    <section v-else-if="step === 2" class="panel transition-roster-panel">
      <div class="panel-heading"><div><h3>编排下一学期人员身份</h3></div><span class="muted">已选择 {{ selectedIds.length }} / {{ drafts.length }} 人</span></div>
      <div class="transition-bulk-toolbar">
        <button class="secondary-button" type="button" @click="toggleAll">{{ allSelected ? '取消全选' : memberSearch ? '全选匹配队员' : '全选' }}</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('PROMOTE')">晋升一级</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('DEMOTE')">降职一级</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('RETAIN')">设为留任</button>
        <button class="danger" type="button" :disabled="!selectedIds.length" @click="bulkTransition('RETIRE')">办理退队</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('CLEAR_POSITIONS')">清空岗位</button>
        <button type="button" :disabled="!selectedIds.length" @click="bulkTransition('RESTORE')">恢复原值</button>
      </div>
      <div class="transition-bulk-assign">
        <label><span>查找队员</span><input v-model="memberSearch" type="search" placeholder="姓名、账号、学号或中队" /></label>
        <label><span>批量设置主部门</span><select v-model="bulkDepartmentId"><option value="">选择部门</option><option v-for="[id, name] in departmentNames" :key="id" :value="id">{{ name }}</option></select><button type="button" :disabled="!selectedIds.length || !bulkDepartmentId" @click="applyBulkDepartment">应用部门</button></label>
      </div>
      <EmptyState v-if="!drafts.length" title="来源学期没有在队人员" description="请先返回并选择其他来源学期。" />
      <EmptyState v-else-if="!visibleDrafts.length" title="未找到匹配的队员" description="请调整搜索条件。" />
      <div v-else class="data-table-wrap transition-table-wrap"><table class="data-table transition-table">
        <thead><tr><th>选择</th><th>队员 / 原身份</th><th>下一学期身份</th><th>主部门</th><th>账号 / 长期职务</th><th>年级</th><th>学期职务</th><th>变化</th></tr></thead>
        <tbody><tr v-for="item in visibleDrafts" :key="item.userId" :class="{ retiring: !item.isActive }">
          <td><input v-model="selectedIds" type="checkbox" :value="item.userId" :aria-label="`选择${item.source.displayName}`" /></td>
          <td><strong>{{ item.source.displayName }}</strong><small>{{ displayAccountId(item.source.username) }} · {{ sourceProfile(item.source) }}</small><small v-if="item.source.squadronName">{{ item.source.squadronName }}</small></td>
          <td data-label="下一学期身份"><MemberTypeSelect v-model="item.targetMemberType" allow-retired class="table-select" :aria-label="`${item.source.displayName}的下一学期身份`" @change="normalizeDraft(item)" /></td>
          <td data-label="主部门"><select v-model="item.targetDepartmentId" class="table-select" :disabled="!item.isActive" :aria-label="`${item.source.displayName}的主部门`"><option :value="null">选择部门</option><option v-for="[id, name] in departmentNames" :key="id" :value="id">{{ name }}</option></select></td>
          <td data-label="账号 / 长期职务">{{ item.isActive ? roleLabels[item.targetRole] : '退队停用' }}<small>{{ item.source.permanentPositions.map(positionName).join('、') }}</small></td>
          <td data-label="年级"><GradeSelect :model-value="item.targetGradeLabel || ''" :aria-label="`${item.source.displayName}的年级`" class="transition-grade-input" @update:model-value="item.targetGradeLabel=$event" /></td>
          <td data-label="学期职务"><button class="text-button transition-position-button" type="button" :disabled="!item.isActive" @click="positionEditorId = item.userId">配置职务 <span v-if="item.positionCodes.length">{{ item.positionCodes.length }}</span></button><small>{{ item.positionCodes.map(positionName).join('、') }}</small></td>
          <td><span class="transition-kind" :class="transitionKindOf(item).toLowerCase()">{{ kindLabels[transitionKindOf(item)] }}</span><small v-if="item.source.openLoanCount">{{ item.source.openLoanCount }} 笔未还</small></td>
        </tr></tbody>
      </table></div>
      <div class="transition-footer"><button class="secondary-button" type="button" @click="step = 1">上一步</button><button class="primary-button" type="button" :disabled="saving" @click="generatePreview">{{ saving ? '正在校验…' : '生成安全预览' }}</button></div>
    </section>

    <section v-else-if="step === 3 && preview" class="transition-preview-layout">
      <div class="panel transition-preview-main">
        <div class="panel-heading"><div><h3>换届执行预览</h3><p>{{ preview.source.name }} → {{ preview.target.name }}</p></div><span class="status-pill" :class="preview.valid ? 'approved' : 'rejected'">{{ preview.valid ? '校验通过' : '需要修改' }}</span></div>
        <div class="transition-summary-grid">
          <article><span>晋升</span><strong>{{ preview.summary.PROMOTE }}</strong></article>
          <article><span>降职</span><strong>{{ preview.summary.DEMOTE }}</strong></article>
          <article><span>留任</span><strong>{{ preview.summary.RETAIN }}</strong></article>
          <article><span>退队</span><strong>{{ preview.summary.RETIRE }}</strong></article>
          <article><span>延续</span><strong>{{ preview.summary.CONTINUE }}</strong></article>
          <article><span>岗位新增 / 卸任</span><strong>{{ preview.summary.positionAssignments }} / {{ preview.summary.positionRemovals }}</strong></article>
        </div>
        <div v-if="preview.errors.length" class="transition-issue-list errors"><strong>必须修正</strong><ul><li v-for="message in preview.errors" :key="message">{{ message }}</li></ul></div>
        <div v-if="preview.warnings.length" class="transition-issue-list warnings"><strong>执行前提示</strong><ul><li v-for="message in preview.warnings" :key="message">{{ message }}</li></ul></div>
        <div class="panel-heading transition-change-heading">
          <h3>人员变化明细</h3>
          <label class="check-label"><input v-model="changedOnly" type="checkbox" :disabled="!changedRows.length" />只看有变化的 {{ changedRows.length }} 人</label>
        </div>
        <div class="data-table-wrap transition-table-wrap">
          <table class="data-table transition-preview-table">
            <thead><tr><th>队员</th><th>动作</th><th>身份变化</th><th>主部门 / 账号</th><th>学期职务</th><th>变更字段</th></tr></thead>
            <tbody>
              <tr v-for="item in previewRows" :key="item.userId">
                <td><strong>{{ item.displayName }}</strong><small>{{ displayAccountId(item.username) }}</small></td>
                <td><span class="transition-kind" :class="item.kind.toLowerCase()">{{ kindLabels[item.kind] }}</span></td>
                <td data-label="身份变化">{{ memberTypeLabels[item.sourceMemberType] }}<small>→ {{ memberTypeLabels[item.targetMemberType] }}</small></td>
                <td data-label="主部门 / 账号">{{ departmentNames.get(item.targetDepartmentId || '') || '—' }}<small>{{ item.isActive ? roleLabels[item.targetRole] : '退队停用' }}</small></td>
                <td data-label="学期职务">{{ item.positionCodes.map(positionName).join('、') || '无' }}</td>
                <td data-label="变更字段">{{ item.changedFields.join('、') || '无变化' }}<small v-if="item.warnings.length">{{ item.warnings.join('。') }}</small></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <aside class="panel transition-confirm-card">
        <h3>创建待启用学期</h3><p>执行后将新增 {{ preview.target.name }}，但不会切换当前学期，也不会立即停用退队账号。</p>
        <dl><div><dt>时间</dt><dd>{{ formatChineseDate(preview.target.startsOn) }} 至 {{ formatChineseDate(preview.target.endsOn) }}</dd></div><div><dt>编排人数</dt><dd>{{ preview.summary.total }} 人</dd></div><div><dt>当前学期</dt><dd>保持不变</dd></div></dl>
        <label class="field-label"><span>输入“确认创建新学期”</span><input v-model="confirmation" autocomplete="off" /></label>
        <button class="primary-button" type="button" :disabled="saving || !preview.valid || confirmation !== '确认创建新学期'" @click="applyTransition">{{ saving ? '正在创建…' : '创建待启用学期' }}</button>
        <button class="secondary-button" type="button" :disabled="saving" @click="step = 2">返回修改</button>
      </aside>
    </section>

    <section v-else-if="step === 4 && completed" class="panel transition-complete-panel">
      <div class="transition-complete-mark">✓</div><h2>新学期换届档案已创建</h2><p>{{ completed.message }}</p>
      <div class="transition-safety-note"><strong>接下来</strong><span>请先完成旧学期结算复核与封账，再到“系统设置”启用新学期。启用时新身份、账号状态与岗位权限会一次性生效。</span></div>
      <div class="transition-complete-actions"><RouterLink class="primary-button" to="/settings">前往学期档案</RouterLink><button class="secondary-button" type="button" @click="loadContext(form.sourceSemesterId)">重新读取数据</button></div>
    </section>
  </template>

  <div v-if="positionEditor" class="modal-backdrop" @click.self="positionEditorId = null">
    <div class="modal-card transition-position-modal">
      <div class="modal-heading"><div><h3>配置 {{ positionEditor.source.displayName }} 的下一学期岗位</h3></div><button type="button" @click="positionEditorId = null">×</button></div>
      <p v-if="positionEditor.source.permanentPositions.length" class="form-note">长期职务 · {{ positionEditor.source.permanentPositions.map(positionName).join('、') }}</p>
      <div class="term-positions">
        <label v-for="position in context?.positions.filter(p => !positionEditor?.source.permanentPositions.includes(p.code))" :key="position.code">
          <input v-model="positionEditor.positionCodes" type="checkbox" :value="position.code" />
          <span>{{ position.name }}<small>{{ departmentNames.get(position.departmentId) }}</small></span>
        </label>
      </div>
      <div class="modal-actions"><button class="primary-button" type="button" @click="positionEditorId = null">完成岗位配置</button></div>
    </div>
  </div>
</template>

<style scoped>
.term-positions { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.term-positions label { display: flex; align-items: center; gap: 10px; border: 1px solid var(--line); border-radius: var(--control-radius); padding: 10px; cursor: pointer; }
.term-positions label:has(:checked) { background: var(--action-tint); border-color: var(--action-accent); }
.term-positions input { width: 18px; height: 18px; accent-color: var(--action-accent); }
.term-positions small { display: block; color: var(--muted); }
.transition-steps { scroll-margin-top: 6rem; }
.transition-bulk-assign input {
  min-width: 0;
  width: min(100%, 19rem);
  min-height: 36px;
  padding: 0 10px;
  border-radius: var(--control-radius);
  border: 1px solid var(--control-border);
  color: var(--ink);
  background: var(--surface);
  font-size: var(--text-small);
}
.transition-bulk-assign label > span { flex-shrink: 0; }
.transition-bulk-assign label:first-child { margin-inline-end: auto; }
@media (max-width: 760px) {
  .transition-bulk-assign label:first-child, .transition-bulk-assign input { width: 100%; }
}
.transition-bulk-assign select { max-width: 100%; }
.transition-table-wrap { max-height: 55vh; overflow: auto; }
.transition-table-wrap th { position: sticky; top: 0; z-index: 1; background: var(--action-tint); }
.transition-table-wrap small { overflow-wrap: anywhere; white-space: normal; }
.transition-confirm-card { top: 5rem; }
.transition-table select { max-width: 13rem; }
.transition-position-modal { max-height: 85vh; overflow: auto; }
@media (max-width: 760px) {
  .transition-table-wrap .data-table, .transition-table-wrap tbody { display: block; min-width: 0; width: 100%; }
  .transition-table-wrap thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .transition-table-wrap tbody tr {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    padding: 12px;
    margin-bottom: 10px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
  }
  .transition-table-wrap .data-table td {
    min-width: 0; width: auto; padding: 0; border: 0; text-align: start;
    white-space: normal; overflow-wrap: anywhere;
  }
  .transition-table-wrap td[data-label]::before {
    content: attr(data-label); display: block; color: var(--muted); font-size: var(--text-caption); margin-bottom: 4px;
  }
  .transition-table-wrap .transition-table tr { grid-template-columns: 24px minmax(0, 1fr) minmax(0, 1fr) auto; }
  .transition-table tr td:nth-child(2) { grid-column: 2 / 4; }
  .transition-table tr td:last-child { grid-area: 1 / 4; }
  .transition-table tr td:nth-child(3), .transition-table tr td:nth-child(5) { grid-column: 1 / 3; }
  .transition-table tr td:nth-child(4), .transition-table tr td:nth-child(6) { grid-column: 3 / 5; }
  .transition-table tr td:nth-child(7) { grid-column: 1 / -1; }
  .transition-table-wrap .transition-table select { width: 100%; max-width: 100%; min-width: 0; min-height: 40px; }
  .transition-table-wrap .transition-table input[type=checkbox] { width: 20px; height: 20px; }
}
</style>
