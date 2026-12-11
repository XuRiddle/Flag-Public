<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { displayAccountId } from '../account-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { api, session } from '../api';
import DeductionForm from '../components/DeductionForm.vue';
import EmptyState from '../components/EmptyState.vue';
import ScoreLedgerDialog from '../components/ScoreLedgerDialog.vue';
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

const members = ref<ScoreMember[]>([]);
const semester = ref<{ id: string; name: string; baseHours: number } | null>(null);
const policyVersion = ref('');
const eventTypes = ref<Choice[]>([]);
const achievementLevels = ref<Choice[]>([]);
const selectedId = ref('');
const loading = ref(true);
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
  achievementLevel: 'FIRST', customPoints: 0, description: '',
});

const canManage = computed(() => session.user?.role === 'admin');
const selectedMember = computed(() => members.value.find((item) => item.id === selectedId.value) ?? null);
const isCompetition = computed(() => form.eventType.includes('COMPETITION'));
const isManual = computed(() => form.eventType === 'MANUAL_ADJUSTMENT');
const memberTypeLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役',
};

async function loadSummary() {
  loading.value = true;
  error.value = '';
  try {
    const [summary, options] = await Promise.all([
      api<{ semester: { id: string; name: string; baseHours: number } | null; policyVersion: string; members: ScoreMember[] }>('/scoring/summary'),
      canManage.value ? api<{ eventTypes: Choice[]; achievementLevels: Choice[]; policyVersion: string }>('/scoring/options') : null,
    ]);
    semester.value = summary.semester;
    members.value = summary.members;
    policyVersion.value = summary.policyVersion || options?.policyVersion || '';
    eventTypes.value = options?.eventTypes ?? [];
    achievementLevels.value = options?.achievementLevels ?? [];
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

function openEventForm() {
  form.userId = selectedId.value || members.value[0]?.id || '';
  form.eventType = 'UNIVERSITY_FLAG_TASK';
  form.occurredOn = new Date().toLocaleDateString('sv-SE');
  form.achievementLevel = 'FIRST';
  form.customPoints = 0;
  form.description = '';
  showEventForm.value = true;
}

async function createEvent() {
  saving.value = true;
  error.value = '';
  try {
    const payload: Record<string, unknown> = {
      userId: form.userId, eventType: form.eventType, occurredOn: form.occurredOn,
      description: form.description || undefined,
    };
    if (isCompetition.value) payload.achievementLevel = form.achievementLevel;
    if (isManual.value) payload.customPoints = Number(form.customPoints);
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
  <section class="page-heading-row">
    <div><p class="eyebrow">志愿时长</p><h2>完整计分与志愿时长</h2><p>基础分、请假、训练考勤、任务和竞赛统一进入可追溯流水，按书院和身份配置计算预计时长。</p></div>
    <div v-if="canManage" class="page-heading-actions"><RouterLink class="secondary-button" :to="{ name: 'settings-volunteer-policy' }">配置制度</RouterLink><button v-if="canDeduct" class="primary-button" type="button" @click="showDeduction = true">登记扣分</button><button class="secondary-button" type="button" :disabled="!members.length" @click="openEventForm">＋ 添加计分事项</button></div>
  </section>

  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在计算本学期计分…</div>

  <template v-else>
    <section class="score-overview">
      <article class="score-policy-card"><p class="eyebrow">当前规则</p><strong>当前学期制度</strong><span>{{ semester?.name || '未启用学期' }} · 满时长 {{ semester?.baseHours ?? 0 }} 小时</span></article>
      <article><span>统计人数</span><strong>{{ members.length }}</strong><small>当前可查看范围</small></article>
      <article><span>平均得分</span><strong>{{ members.length ? Math.round(members.reduce((sum, item) => sum + item.score, 0) / members.length) : 0 }}</strong><small>按本学期配置计算</small></article>
      <article><span>预计总时长</span><strong>{{ members.reduce((sum, item) => sum + item.volunteerHours, 0) }}</strong><small>小时，按各自书院规则计算</small></article>
    </section>

    <section class="score-layout">
      <article class="panel score-directory">
        <div class="panel-heading"><div><p class="eyebrow">计分汇总</p><h3>队员计分汇总</h3></div><span class="muted">点击队员查看流水</span></div>
        <EmptyState v-if="!members.length" title="暂无可查看的队员" :description="canManage ? '请先在队员管理中建立并启用账号。' : '当前职责范围内暂无队员。'" />
        <div v-else class="score-member-list">
          <button v-for="member in members" :key="member.id" type="button" class="score-member" :class="{ active: selectedId === member.id }" aria-haspopup="dialog" :aria-label="`查看${member.displayName}的计分流水`" @click="openLedger(member.id)">
            <span class="avatar small">{{ member.displayName.slice(-2) }}</span>
            <span class="score-member-copy"><strong>{{ member.displayName }}</strong><small>{{ memberTypeLabels[member.memberType] }} · {{ displayAccountId(member.username) }}</small></span>
            <span class="score-value"><strong>{{ member.score }}</strong><small v-if="member.pendingAddition" class="positive">待加 {{ member.pendingAddition }} 分</small><small v-if="member.pendingDeduction" class="negative">预扣 {{ member.pendingDeduction }} 分</small><small>预计 {{ member.volunteerHours }}h</small></span>
          </button>
        </div>
      </article>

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
      <p class="ledger-summary-note">待加分与预扣分在场次封账后入账；正式加减分包含冲销流水，当前得分已计入冲销影响。</p>
      <details class="ledger-policy-details">
        <summary>当前得分 {{ selectedMember.score }} · 预计 {{ selectedMember.volunteerHours }} 小时<span>查看制度说明</span></summary>
        <div class="score-formula-strip">
          <span>{{ selectedMember.college || '书院未填写' }} · 满时长 {{ selectedMember.baseHours }}h</span><span>得分 {{ selectedMember.score }} / 基础 {{ selectedMember.baseScore }}</span><span>身份系数 {{ selectedMember.identityCoefficient }} × 书院系数 {{ selectedMember.collegeMultiplier }}</span><span v-if="selectedMember.fixedHours">按固定比例发放</span>
        </div>
      </details>
    </template>
  </ScoreLedgerDialog>

  <DeductionForm v-if="canManage && showDeduction" :initial-user-id="selectedId" @close="showDeduction = false" @saved="deductionSaved" />
  <div v-if="canManage && showEventForm" class="modal-backdrop" @click.self="showEventForm = false">
    <form class="modal-card" @submit.prevent="createEvent">
      <div class="modal-heading"><div><p class="eyebrow">计分事项</p><h3>添加任务、竞赛或调整</h3></div><button type="button" @click="showEventForm = false">×</button></div>
      <label class="field-label"><span>队员</span><select v-model="form.userId" required><option v-for="member in members" :key="member.id" :value="member.id">{{ member.displayName }}（{{ displayAccountId(member.username) }}）</option></select></label>
      <label class="field-label"><span>计分事项</span><select v-model="form.eventType"><option v-for="choice in eventTypes" :key="choice.value" :value="choice.value">{{ choice.label }}</option></select></label>
      <div class="form-columns">
        <label class="field-label"><span>发生日期</span><ChineseDateInput v-model="form.occurredOn" type="date" required /></label>
        <label v-if="isCompetition" class="field-label"><span>竞赛结果</span><select v-model="form.achievementLevel"><option v-for="choice in achievementLevels" :key="choice.value" :value="choice.value">{{ choice.label }}</option></select></label>
        <label v-if="isManual" class="field-label"><span>调整分值</span><input v-model.number="form.customPoints" type="number" min="-100" max="100" step="0.5" required /></label>
      </div>
      <label class="field-label"><span>{{ isManual ? '调整原因（必填）' : '补充说明（选填）' }}</span><textarea v-model="form.description" rows="3" maxlength="240" :required="isManual"></textarea></label>
      <div class="form-note">任务与竞赛按现行奖励规则计分；人工调整会记录操作者，登记扣分可使用单独的扣分入口。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showEventForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '记录中…' : '确认添加' }}</button></div>
    </form>
  </div>
</template>

<style scoped>
.score-layout { grid-template-columns: minmax(0, 1fr); }
.score-member-list { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 20px; }
.ledger-totals { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin: 0; }
.ledger-totals > div { padding: 14px 12px; background: var(--navy-100); border-radius: 8px; }
.ledger-totals dt { color: var(--muted); font-size: 12px; line-height: 1.5; }
.ledger-totals dd { margin: 8px 0 0; font-size: 25px; font-weight: 600; overflow-wrap: anywhere; }
.ledger-totals dd small { margin-left: 4px; font-size: 12px; font-weight: 400; }
.ledger-summary-note { margin: 10px 0 16px; color: var(--muted); font-size: 12px; line-height: 1.7; }
.ledger-policy-details { margin-bottom: 20px; border: 1px solid var(--line); border-radius: 8px; }
.ledger-policy-details summary { padding: 13px; color: var(--navy-900); font-size: 13px; line-height: 1.7; cursor: pointer; }
.ledger-policy-details summary span { display: inline-block; margin-left: 12px; color: var(--muted); font-size: 12px; }
.ledger-policy-details .score-formula-strip { flex-wrap: wrap; margin: 0; border-radius: 0 0 8px 8px; font-size: 12px; }
@media (max-width: 600px) {
  .score-member-list { grid-template-columns: minmax(0, 1fr); }
  .ledger-totals { gap: 7px; }
  .ledger-totals > div { padding: 12px 8px; }
  .ledger-totals dt { font-size: 11px; }
  .ledger-totals dd { font-size: 22px; }
}
</style>
