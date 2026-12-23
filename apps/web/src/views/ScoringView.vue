<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { displayAccountId } from '../account-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconChevronRight, IconPlus } from '@tabler/icons-vue';
import { api, session } from '../api';
import DeductionForm from '../components/DeductionForm.vue';
import EmptyState from '../components/EmptyState.vue';
import ScoreLedgerDialog from '../components/ScoreLedgerDialog.vue';
import ScoreInput from '../components/ScoreInput.vue';
import type { MemberType } from '../types';

interface ScoreMember {
  id: string;
  username: string;
  displayName: string;
  memberType: MemberType;
  gradeLabel: string | null;
  orgUnit: string | null;
  score: number;
  pendingDeduction: number;
  pendingAddition: number;
  addition: number;
  deduction: number;
  eventCount: number;
  coefficient: number;
  baseScore: number; baseHours: number; college: string | null; collegeMultiplier: number; identityCoefficient: number; fixedHours: boolean; canDeduct: boolean;
  volunteerHours: number;
}
interface Choice { value: string; label: string; factor?: number }
interface ScorePair { reserve: number; other: number }
interface EventChoice extends Choice { points?: ScorePair; pointsByLevel?: Record<string, ScorePair> }

const members = ref<ScoreMember[]>([]);
const semester = ref<{ id: string; name: string; baseHours: number } | null>(null);
const policyVersion = ref('');
const eventTypes = ref<EventChoice[]>([]);
const achievementLevels = ref<Choice[]>([]);
const selectedId = ref('');
const loading = ref(true);
const loadingOptions = ref(false);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const showEventForm = ref(false);
const showDeduction = ref(false);
const showLedger = ref(false);
const canDeduct = computed(() => members.value.some((m) => m.canDeduct));
async function deductionSaved(userId: string, message: string) {
  showDeduction.value=false; notice.value=message; selectedId.value=userId; await loadSummary(); openLedger(userId);
}
const form = reactive({
  userId: '', eventType: 'UNIVERSITY_FLAG_TASK', occurredOn: new Date().toLocaleDateString('sv-SE'),
  achievementLevel: 'FIRST', customPoints: null as number | null, description: '',
});

const canManage = computed(() => session.user?.role === 'admin');
const selectedMember = computed(() => members.value.find((item) => item.id === selectedId.value) ?? null);
const isCompetition = computed(() => form.eventType.includes('COMPETITION'));
const isManual = computed(() => form.eventType === 'MANUAL_ADJUSTMENT');
const formMember = computed(() => members.value.find(member => member.id === form.userId));
const eventPoints = computed(() => {
  if (isManual.value) return form.customPoints;
  const choice = eventTypes.value.find(item => item.value === form.eventType);
  const pair = isCompetition.value ? choice?.pointsByLevel?.[form.achievementLevel] : choice?.points;
  if (!pair || !formMember.value) return null;
  return formMember.value.memberType.startsWith('reserve_') ? pair.reserve : pair.other;
});
const deductionDenied = computed(() => (eventPoints.value ?? 0) < 0 && !formMember.value?.canDeduct);
const canSubmit = computed(() => !!formMember.value && !!eventPoints.value && !deductionDenied.value && !saving.value);
const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役',
};

async function loadSummary() {
  loading.value = true;
  error.value = '';
  try {
    const summary = await api<{ semester: { id: string; name: string; baseHours: number } | null; members: ScoreMember[] }>('/scoring/summary');
    semester.value = summary.semester;
    members.value = summary.members;
    if (!members.value.some((item) => item.id === selectedId.value)) selectedId.value = members.value[0]?.id ?? '';
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '志愿时长数据加载失败';
  } finally {
    loading.value = false;
  }
}

function openLedger(id: string) {
  if (!members.value.some((member) => member.id === id)) return;
  selectedId.value = id;
  showLedger.value = true;
}

async function ledgerChanged(message: string) {
  notice.value = message;
  await loadSummary();
}

async function openEventForm() {
  if (loadingOptions.value || saving.value) return;
  loadingOptions.value = true;
  error.value = '';
  try {
    const options = await api<{ eventTypes: EventChoice[]; achievementLevels: Choice[]; policyVersion: string }>('/scoring/options');
    policyVersion.value = options.policyVersion;
    eventTypes.value = options.eventTypes;
    achievementLevels.value = options.achievementLevels;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '计分选项读取失败';
    return;
  } finally { loadingOptions.value = false; }
  form.userId = selectedId.value || members.value[0]?.id || '';
  form.eventType = 'UNIVERSITY_FLAG_TASK';
  form.occurredOn = new Date().toLocaleDateString('sv-SE');
  form.achievementLevel = 'FIRST';
  form.customPoints = null;
  form.description = '';
  showEventForm.value = true;
}

async function createEvent() {
  if (!canSubmit.value) return;
  saving.value = true;
  error.value = '';
  try {
    const payload: Record<string, unknown> = {
      userId: form.userId, eventType: form.eventType, occurredOn: form.occurredOn,
      description: form.description || undefined, expectedVersion: policyVersion.value,
    };
    if (isCompetition.value) payload.achievementLevel = form.achievementLevel;
    if (isManual.value) payload.customPoints = form.customPoints;
    const result = await api<{ message: string }>('/scoring/events', { method: 'POST', body: JSON.stringify(payload) });
    notice.value = result.message;
    showEventForm.value = false;
    selectedId.value = form.userId;
    await loadSummary();
    openLedger(form.userId);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '计分记录添加失败';
  } finally {
    saving.value = false;
  }
}

onMounted(loadSummary);
</script>

<template>
  <h2 class="visually-hidden">计分明细</h2>

  <div v-if="notice" class="alert success" role="status">{{ notice }}<button aria-label="关闭提示" @click="notice = ''">×</button></div>
  <div v-if="error && !showEventForm" class="alert error" role="alert">{{ error }}<button aria-label="关闭提示" @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在计算本学期计分…</div>

  <template v-else>
    <section class="score-overview" aria-label="本学期计分汇总">
      <article><span>统计人数</span><strong>{{ members.length }}<small>人</small></strong></article>
      <article><span>平均得分</span><strong>{{ members.length ? Math.round(members.reduce((sum, item) => sum + item.score, 0) / members.length) : 0 }}<small>分</small></strong></article>
      <article><span>全队满时长</span><strong>{{ semester?.baseHours ?? 0 }}<small>小时</small></strong></article>
      <article><span>预计总时长</span><strong>{{ members.reduce((sum, item) => sum + item.volunteerHours, 0) }}<small>小时</small></strong></article>
    </section>

    <section class="panel score-directory">
      <div class="panel-heading">
        <div class="score-heading">
          <h3>队员计分</h3>
          <span>{{ semester?.name || '未启用学期' }}</span>
        </div>
        <div v-if="canManage" class="panel-heading-actions">
          <RouterLink class="secondary-button" :to="{ name: 'settings-volunteer-policy' }">配置制度</RouterLink>
          <button v-if="canDeduct" class="secondary-button" type="button" :disabled="loadingOptions" @click="showDeduction = true">登记预设计分</button>
          <button class="primary-button featured-action" type="button" :disabled="!members.length || loadingOptions" @click="openEventForm">
            <IconPlus :size="17" aria-hidden="true" />{{ loadingOptions ? '读取中…' : '添加计分事项' }}
          </button>
        </div>
      </div>
      <EmptyState v-if="!members.length" title="暂无可查看的队员" :description="canManage ? '请先在队员管理中建立并启用账号。' : '当前职责范围内暂无队员。'" />
      <div v-else class="score-member-list">
        <button v-for="member in members" :key="member.id" type="button" class="score-member"
          aria-haspopup="dialog" :aria-label="`查看${member.displayName}的计分流水`" @click="openLedger(member.id)">
          <span class="avatar small">{{ member.displayName.slice(-2) }}</span>
          <span class="score-member-copy">
            <strong>{{ member.displayName }}</strong>
            <small>{{ memberTypeLabels[member.memberType] }} · {{ displayAccountId(member.username) }}</small>
            <small v-if="member.pendingAddition" class="positive">待加 {{ member.pendingAddition }} 分</small>
            <small v-if="member.pendingDeduction" class="negative">预扣 {{ member.pendingDeduction }} 分</small>
          </span>
          <span class="score-value">
            <strong>{{ member.score }}<small>分</small></strong>
            <small>预计 {{ member.volunteerHours }} 小时</small>
          </span>
          <IconChevronRight :size="18" :stroke-width="1.7" aria-hidden="true" />
        </button>
      </div>
    </section>
  </template>

  <ScoreLedgerDialog v-if="showLedger && selectedMember" :key="selectedMember.id" :member="selectedMember" :semester-name="semester?.name" :can-manage="canManage" @close="showLedger = false" @changed="ledgerChanged">
    <template #summary>
      <dl class="ledger-totals">
        <div><dt>预扣分 · 未入账</dt><dd class="negative">{{ selectedMember.pendingDeduction ? -selectedMember.pendingDeduction : 0 }}<small>分</small></dd></div>
        <div><dt>待加分 · 未入账</dt><dd class="positive">+{{ selectedMember.pendingAddition || 0 }}<small>分</small></dd></div>
        <div><dt>正式扣分 · 已入账</dt><dd class="negative">{{ selectedMember.deduction }}<small>分</small></dd></div>
        <div><dt>正式加分 / 返分</dt><dd class="positive">{{ selectedMember.addition > 0 ? '+' : '' }}{{ selectedMember.addition }}<small>分</small></dd></div>
      </dl>
      <p class="ledger-summary-note">预扣分和待加分在封账后入账。当前得分已计入冲销记录。</p>
      <details class="ledger-policy-details">
        <summary>当前得分 {{ selectedMember.score }} · 预计 {{ selectedMember.volunteerHours }} 小时<span>查看制度说明</span></summary>
        <div class="score-formula-strip">
          <span>{{ selectedMember.college || '书院未填写' }} · 满时长 {{ selectedMember.baseHours }}h</span><span>得分 {{ selectedMember.score }} / 基础 {{ selectedMember.baseScore }}</span><span>身份系数 {{ selectedMember.identityCoefficient }} × 书院系数 {{ selectedMember.collegeMultiplier }}</span><span v-if="selectedMember.fixedHours">按固定比例发放</span>
        </div>
      </details>
    </template>
  </ScoreLedgerDialog>

  <DeductionForm v-if="canManage && showDeduction" :initial-user-id="selectedId" @close="showDeduction = false" @saved="deductionSaved" />
  <div v-if="canManage && showEventForm" class="modal-backdrop" @click.self="!saving && (showEventForm = false)">
    <form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="score-event-title" @submit.prevent="createEvent">
      <div class="modal-heading"><h3 id="score-event-title">添加计分事项</h3><button type="button" aria-label="关闭添加计分事项" :disabled="saving" @click="showEventForm = false">×</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}</div>
      <fieldset class="observer-fieldset" :disabled="saving">
        <label class="field-label"><span>队员</span><select v-model="form.userId" required><option v-for="member in members" :key="member.id" :value="member.id">{{ member.displayName }}（{{ displayAccountId(member.username) }}）</option></select></label>
        <label class="field-label"><span>计分事项</span><select v-model="form.eventType"><option v-for="choice in eventTypes" :key="choice.value" :value="choice.value">{{ choice.label }}</option></select></label>
        <div class="form-columns">
          <label class="field-label"><span>发生日期</span><ChineseDateInput v-model="form.occurredOn" type="date" required /></label>
          <label v-if="isCompetition" class="field-label"><span>竞赛结果</span><select v-model="form.achievementLevel"><option v-for="choice in achievementLevels" :key="choice.value" :value="choice.value">{{ choice.label }}（×{{ choice.factor }}）</option></select></label>
          <div v-if="isManual" class="field-label"><span>调整分值</span><ScoreInput v-model="form.customPoints" :min="-100" :max="100" label="调整分值" /></div>
        </div>
        <label class="field-label"><span>{{ isManual ? '调整原因（必填）' : '补充说明（选填）' }}</span><textarea v-model="form.description" rows="3" maxlength="240" :required="isManual"></textarea></label>
        <div v-if="eventPoints !== null" class="form-note" role="status">
          <template v-if="deductionDenied">该队员不在你的扣分范围内。</template>
          <template v-else-if="eventPoints">本次计分 <strong :class="eventPoints > 0 ? 'positive' : 'negative'">{{ eventPoints > 0 ? '+' : '' }}{{ eventPoints }} 分</strong></template>
          <template v-else>此项为 0 分，无需登记。</template>
        </div>
        <div class="modal-actions"><button class="secondary-button" type="button" @click="showEventForm = false">取消</button><button class="primary-button" type="submit" :disabled="!canSubmit">{{ saving ? '记录中…' : '确认添加' }}</button></div>
      </fieldset>
    </form>
  </div>
</template>

<style scoped>
.score-overview, .score-member-list, .ledger-totals { font-variant-numeric: tabular-nums; }
.score-overview { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.score-overview > article { min-width: 0; overflow-wrap: anywhere; }
.score-overview > article:last-child > strong { color: var(--accent-text); }
.score-overview strong small, .score-value strong small { display: inline-block; margin-left: 4px; font-size: var(--text-caption); font-weight: 400; color: var(--muted); }
.score-directory .panel-heading { padding: 0; align-items: center; }
.score-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.score-heading span { color: var(--muted); font-size: var(--text-small); }
.score-member-list { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; }
.score-member { min-width: 0; padding: 12px 8px; gap: 12px; color: var(--ink); border-radius: 0; border: 0; border-top: 1px solid var(--line); }
.score-member:hover, .score-member:focus-visible { background: var(--action-tint); }
.score-member > svg { flex: none; color: var(--muted); }
.score-member-copy strong { font-size: calc(15px + 4px * var(--font-offset)); color: var(--ink); overflow-wrap: anywhere; }
.score-member-copy small, .score-value small { color: var(--muted); font-size: var(--text-list-detail); line-height: 1.5; }
.score-member-copy small { white-space: normal; overflow-wrap: anywhere; }
.score-value strong { font-family: inherit; font-size: 19px; font-weight: 600; }
.score-value { flex: none; }
.ledger-totals { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 0; }
.ledger-totals > div { padding: 14px 12px; background: var(--navy-100); border-radius: 8px; }
.ledger-totals dt { color: var(--muted); font-size: 12px; line-height: 1.5; }
.ledger-totals dd { margin: 8px 0 0; font-size: 25px; font-weight: 600; overflow-wrap: anywhere; }
.ledger-totals dd small { margin-left: 4px; font-size: 12px; font-weight: 400; }
.ledger-summary-note { margin: 10px 0 16px; color: var(--muted); font-size: 12px; line-height: 1.7; }
.ledger-policy-details { margin-bottom: 20px; border: 1px solid var(--line); border-radius: 8px; }
.ledger-policy-details summary { padding: 13px; color: var(--navy-900); font-size: 13px; line-height: 1.7; cursor: pointer; }
.ledger-policy-details summary span { display: inline-block; margin-left: 12px; color: var(--muted); font-size: 12px; }
.ledger-policy-details .score-formula-strip { flex-wrap: wrap; margin: 0; border-radius: 0 0 8px 8px; font-size: 12px; }
@media (max-width: 920px) {
  .score-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
}
@media (max-width: 760px) {
  .score-member-list { grid-template-columns: minmax(0, 1fr); }
  .ledger-totals { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .ledger-totals > div { padding: 12px; }
  .ledger-totals dd { font-size: 22px; }
}
@media (max-width: 600px) {
  .score-overview > article { padding: 14px; min-height: 84px; }
  .score-overview > article > strong { font-size: 22px; }
  .score-member { gap: 8px; padding-inline: 0; }
  .score-directory .panel-heading-actions { width: 100%; }
  .score-directory .panel-heading-actions > * { flex: 1 1 auto; padding-inline: 10px; }
}
</style>
