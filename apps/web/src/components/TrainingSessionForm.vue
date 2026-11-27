<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { formatChineseDate, formatChineseMonthDay } from '../date-display';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api } from '../api';
import { IconUsersGroup } from '@tabler/icons-vue';
import WeekdayBar from './WeekdayBar.vue';
import TrainingGroupsDialog from './TrainingGroupsDialog.vue';
import TrainingMemberPicker from './TrainingMemberPicker.vue';
import PublicationRoster from './PublicationRoster.vue';
import type { PublicationRosterData } from '../publication-roster';
import { defaultTaskRewards, recommendTaskDate, taskDateSuggestions, taskSizeLabels, type TaskSize } from '../task-planner';
import type { TrainingGroupMember } from '../training-group-types';
import { currentWeekRange, defaultWeekdayPlans, selectTrainingPeriod, suggestedEndTime, validTimeRange, trainingPeriodLabels, trainingPeriods, weekdayForDate, weekdayLabel, type TrainingDefaults, type TrainingPeriod, type WeekdayPlan } from '../training-planner';

const emit = defineEmits<{ cancel: []; created: [id: string | undefined, message: string, count?: number]; busyChange: [busy: string] }>();
const props = defineProps<{
  initialGroupId?: string;
  initialDate?: string;
  initialTime?: string;
  initialSessionType?: 'TRAINING' | 'TASK';
  lockSessionType?: boolean;
  cancelLabel?: string;
}>();
interface Semester { id: string; name: string; startsOn: string; endsOn: string }
interface Squadron { id: string; name: string }
interface Preview {
  createCount: number; skippedCount: number; policyVersion: string;
  priorityRevision?: string; audienceRevision?: string; groupName?: string; members?: TrainingGroupMember[];
  taskSize?: TaskSize; taskRule?: { version: string; points: number };
  items: Array<{ sessionDate: string; dayOfWeek: number; trainingPeriod: TrainingPeriod | 'TASK'; scheduledTime: string; endTime?: string | null; conflict: boolean; existingNames: string[]; roster?: PublicationRosterData }>;
}
const formElement = ref<HTMLFormElement | null>(null);
const semester = ref<Semester | null>(null);
const defaults = ref<TrainingDefaults | null>(null);
const squadrons = ref<Squadron[]>([]);
const groups = ref<Array<{ id: string; name: string; memberCount: number }>>([]);
const audienceKind = ref<'ALL' | 'SQUADRON' | 'GROUP'>('ALL');
const showGroupManager = ref(false);
const batch = ref(true);
const busy = ref('loading');
const error = ref('');
const preview = ref<Preview | null>(null);
const today = ref('');
const task = reactive({ size: 'LARGE' as TaskSize, participantIds: [] as string[], notes: '' });
const taskRewards = ref(defaultTaskRewards());
const taskCandidates = ref<TrainingGroupMember[]>([]);
const taskCandidatesLoading = ref(false);
const taskCandidatesError = ref('');
const taskDates = computed(() => semester.value ? taskDateSuggestions(task.size, today.value, semester.value) : []);
const requiresPreview = computed(() => true);
const rosterSelections = ref<Record<string,string[]>>({});
const previewDirty = ref(false);
const activeRosterKey = ref('');
const rosterKey = (item: { sessionDate:string;trainingPeriod:string;scheduledTime:string }) => [item.sessionDate,item.trainingPeriod,item.scheduledTime].join('|');
const activeRosterItem = computed(() => preview.value?.items.find(item=>rosterKey(item)===activeRosterKey.value) ?? preview.value?.items[0]);
function selectedRosterIds(item: Preview['items'][number]) {
  const ids = rosterSelections.value[rosterKey(item)] ?? item.roster?.participantIds ?? [];
  return ids.filter(id => item.roster?.members.some(member => member.id === id && member.selectable));
}
function updateRoster(ids:string[]) {
  if (!activeRosterItem.value || busy.value) return;
  rosterSelections.value[rosterKey(activeRosterItem.value)] = ids; previewDirty.value = true; revision++;
}
const form = reactive({ name: '日常训练', sessionType: 'TRAINING' as 'TRAINING' | 'TASK', targetSquadronId: '', targetGroupId: '', location: '', startDate: '', endDate: '', sessionDate: '', weekdays: [] as number[], taskTime: '', taskEndTime: '' });
const isTaskPublication = computed(() => (props.lockSessionType ? props.initialSessionType ?? form.sessionType : form.sessionType) === 'TASK');
const plans = ref<WeekdayPlan[]>([]);
const specialTimes = reactive<Record<number, Array<{ scheduledTime: string; endTime: string }>>>({});
const single = reactive<WeekdayPlan>({ weekday: 0, trainingPeriod: '', scheduledTime: '', endTime: '' });
const audienceValue = computed({
  get: () => form.targetGroupId ? `group:${form.targetGroupId}` : form.targetSquadronId,
  set: (value: string) => {
    if (value.startsWith('group:')) chooseGroup(value.slice(6));
    else { form.targetGroupId = ''; form.targetSquadronId = value; }
  },
});
const activePlans = computed(() => plans.value.filter((plan) => form.weekdays.includes(plan.weekday)));
const displayedPlans = computed(() => batch.value ? activePlans.value : [single]);
const validPlans = computed(() => {
  if (form.sessionType === 'TASK') return !form.taskEndTime || validTimeRange(form.taskTime, form.taskEndTime);
  const valid = (plan: WeekdayPlan) => Boolean(plan.trainingPeriod && defaults.value?.enabledPeriods.includes(plan.trainingPeriod)
    && validTimeRange(plan.scheduledTime, plan.endTime));
  if (!batch.value) return valid(single);
  return activePlans.value.length > 0 && activePlans.value.every((plan) => {
    const times = specialTimes[plan.weekday] ?? [];
    return (plan.trainingPeriod ? valid(plan) : times.length > 0)
      && new Set(times.map(time => time.scheduledTime)).size === times.length
      && times.every((time) => valid({ weekday: plan.weekday, trainingPeriod: 'SPECIAL', ...time }));
  });
});
let revision = 0;
let groupsRevision = 0;
let taskCandidatesRevision = 0;
let contextRevision = 0;
let disposed = false;

function choose(plan: WeekdayPlan, period: TrainingPeriod) {
  if (form.targetGroupId && period !== 'SPECIAL') return;
  const calendarTime = props.initialDate && plan === single ? single.scheduledTime || form.taskTime || props.initialTime : '';
  if (defaults.value) {
    selectTrainingPeriod(plan, period, defaults.value);
    if (calendarTime) { plan.scheduledTime = calendarTime; plan.endTime = suggestedEndTime(calendarTime); }
  }
}
function fillEnd(plan: { scheduledTime: string; endTime: string }) {
  if (!validTimeRange(plan.scheduledTime, plan.endTime)) plan.endTime = suggestedEndTime(plan.scheduledTime);
}
function toggleSpecial(weekday: number) {
  if (!defaults.value?.enabledPeriods.includes('SPECIAL')) return;
  specialTimes[weekday] = specialTimes[weekday]?.length ? [] : [{ scheduledTime: '', endTime: '' }];
}
function cancel() { if (!busy.value) emit('cancel'); }
function batchBody() {
  return { name: form.name, location: form.location, targetSquadronId: form.targetSquadronId || null, targetGroupId: form.targetGroupId || null,
    rosterSelections: Object.entries(rosterSelections.value).map(([key,participantIds])=>{const [sessionDate,trainingPeriod,scheduledTime]=key.split('|');return {sessionDate,trainingPeriod,scheduledTime,participantIds};}),
    startDate: form.startDate, endDate: form.endDate, weekdays: [...form.weekdays], weekdayPlans: activePlans.value.flatMap((plan) => [
    ...(plan.trainingPeriod ? [{ ...plan }] : []),
    ...(specialTimes[plan.weekday] ?? []).map((time) => ({ weekday: plan.weekday, trainingPeriod: 'SPECIAL', ...time })),
  ]) };
}
function singleBody() {
  return { name: form.name, location: form.location, sessionType: form.sessionType, sessionDate: form.sessionDate,
    scheduledTime: form.sessionType === 'TASK' ? form.taskTime : single.scheduledTime,
    endTime: form.sessionType === 'TASK' ? form.taskEndTime || undefined : single.endTime,
    ...(form.sessionType === 'TRAINING' ? { trainingPeriod: single.trainingPeriod,
      targetSquadronId: form.targetSquadronId || null, targetGroupId: form.targetGroupId || null,
      participantIds: rosterSelections.value[[form.sessionDate,single.trainingPeriod,single.scheduledTime].join('|')] }
      : { taskSize: task.size, participantIds: rosterSelections.value[[form.sessionDate,'TASK',form.taskTime].join('|')] ?? [...task.participantIds], taskNotes: task.notes }) };
}
function chooseTaskSize(size: TaskSize) {
  if (busy.value || task.size === size) return;
  task.size = size;
  if (['日常训练', '大任务', '小任务'].includes(form.name)) form.name = taskSizeLabels[size];
  if (!props.initialDate) useRecommendedTaskDate();
}
function useRecommendedTaskDate() {
  if (semester.value) form.sessionDate = recommendTaskDate(task.size, today.value, semester.value);
}
async function loadTaskCandidates() {
  const request = ++taskCandidatesRevision;
  taskCandidatesLoading.value = true; taskCandidatesError.value = '';
  try {
    const result = await api<TrainingGroupMember[]>('/attendance/task-candidates');
    if (request !== taskCandidatesRevision) return;
    taskCandidates.value = result;
    const allowed = new Set(result.map((item) => item.id));
    const valid = task.participantIds.filter((id) => allowed.has(id));
    if (valid.length !== task.participantIds.length) taskCandidatesError.value = '已移除当前不再可选的队员，请重新核对名单。';
    task.participantIds = valid;
  } catch (reason) { if (request === taskCandidatesRevision) taskCandidatesError.value = reason instanceof Error ? reason.message : '出任务人员读取失败'; }
  finally { if (request === taskCandidatesRevision) taskCandidatesLoading.value = false; }
}
function chooseGroup(id: string) {
  audienceKind.value = 'GROUP';
  form.targetGroupId = id; form.targetSquadronId = '';
  if (form.name === '日常训练') form.name = groups.value.find((item) => item.id === id)?.name || '备赛训练';
  single.trainingPeriod = 'SPECIAL';
  single.scheduledTime = props.initialDate ? single.scheduledTime || form.taskTime || props.initialTime || '' : '';
  if (!validTimeRange(single.scheduledTime, single.endTime)) single.endTime = suggestedEndTime(single.scheduledTime);
  for (const plan of plans.value) {
    plan.trainingPeriod = ''; plan.scheduledTime = ''; plan.endTime = '';
    if (!specialTimes[plan.weekday]?.length) specialTimes[plan.weekday] = [{ scheduledTime: '', endTime: '' }];
  }
}
function selectAudienceKind(kind: 'ALL' | 'SQUADRON' | 'GROUP') {
  if (busy.value || audienceKind.value === kind) return;
  audienceKind.value = kind;
  form.targetGroupId = ''; form.targetSquadronId = '';
}
async function refreshGroups(id?: string) {
  const currentGroupsRevision = ++groupsRevision; preview.value = null;
  await nextTick();
  const currentRevision = revision;
  try {
    const context = await api<{ groups: typeof groups.value }>('/attendance/scheduling-context');
    if (currentGroupsRevision !== groupsRevision) return;
    groups.value = context.groups ?? [];
    if (id && currentRevision === revision && groups.value.some((item) => item.id === id)) chooseGroup(id);
    if (form.targetGroupId && !groups.value.some((item) => item.id === form.targetGroupId)) form.targetGroupId = '';
  } catch (reason) { if (currentGroupsRevision === groupsRevision) error.value = reason instanceof Error ? reason.message : '小组列表刷新失败'; }
}
async function publishSingle() {
  busy.value = 'create'; error.value = '';
  try {
    const result = await api<{ id: string; message: string }>('/attendance/sessions', {
      method: 'POST', body: JSON.stringify({ ...singleBody(), expectedPolicyVersion: preview.value?.policyVersion,
        expectedAudienceRevision: preview.value?.audienceRevision, expectedPriorityRevision: preview.value?.priorityRevision }),
    });
    emit('created', result.id, result.message);
  } catch (reason) { preview.value = null; error.value = reason instanceof Error ? reason.message : '发布失败，请重新预览'; }
  finally { busy.value = ''; }
}
async function submit() {
  if (busy.value || !formElement.value?.reportValidity()) return;
  if (form.sessionType === 'TASK' && (taskCandidatesLoading.value || !task.participantIds.length)) { error.value = '请勾选至少一名出任务人员'; return; }
  if (audienceKind.value === 'SQUADRON' && !form.targetSquadronId) { error.value = '请选择参训中队'; return; }
  if (audienceKind.value === 'GROUP' && !form.targetGroupId) { error.value = '请选择使用中的备赛小组'; return; }
  if (!validPlans.value) { error.value = form.sessionType === 'TASK' ? '结束时间须晚于开始时间，并安排在同一天内' : '请为每个训练日选择已启用的类型，填写同一天内的开始、结束时间；结束须晚于开始，特殊训练的开始时间不能重复'; return; }
  if (requiresPreview.value && preview.value && !previewDirty.value) {
    if (!preview.value.createCount) return;
    if (batch.value) await publishBatch(); else await publishSingle();
    return;
  }
  error.value = '';
  const currentRevision = revision;
  if (requiresPreview.value) {
    busy.value = 'preview';
    try {
      const result = await api<Preview>(batch.value ? '/attendance/sessions/batch-preview' : '/attendance/sessions/preview', {
        method: 'POST', body: JSON.stringify(batch.value ? batchBody() : singleBody()) });
      if (!disposed && currentRevision === revision) {
        preview.value = result; previewDirty.value = false;
        if (!result.items.some(item=>rosterKey(item)===activeRosterKey.value)) activeRosterKey.value = result.items[0] ? rosterKey(result.items[0]) : '';
      }
    } catch (reason) { error.value = reason instanceof Error ? reason.message : '排期预览失败'; }
    finally { busy.value = ''; }
    return;
  }
  await publishSingle();
}
async function publishBatch() {
  if (busy.value || !preview.value?.createCount || !validPlans.value || !formElement.value?.reportValidity()) return;
  busy.value = 'create'; error.value = '';
  try {
    const result = await api<{ firstId: string | null; message: string; created: number }>('/attendance/sessions/batch', {
      method: 'POST', body: JSON.stringify({ ...batchBody(), expectedPolicyVersion: preview.value.policyVersion,
        expectedAudienceRevision: preview.value.audienceRevision, expectedPriorityRevision: preview.value.priorityRevision }),
    });
    emit('created', result.firstId ?? undefined, result.message, result.created);
  } catch (reason) { preview.value = null; error.value = reason instanceof Error ? reason.message : '批量发布失败，请重新预览'; }
  finally { busy.value = ''; }
}
watch([form, plans, single, batch, specialTimes, audienceKind, task], () => { revision++; preview.value = null; previewDirty.value=false; rosterSelections.value={}; }, { deep: true, flush: 'sync' });
watch(() => form.sessionDate, (date) => { single.weekday = weekdayForDate(date); });
watch(() => form.sessionType, (type) => {
  batch.value = type === 'TRAINING' && !props.initialDate;
  if (props.initialDate) {
    if (type === 'TRAINING' && form.taskTime) { single.scheduledTime = form.taskTime; single.endTime = form.taskEndTime || suggestedEndTime(form.taskTime); }
    else if (type === 'TASK' && single.scheduledTime) { form.taskTime = single.scheduledTime; form.taskEndTime = single.endTime; }
  }
  if (type === 'TASK') {
    audienceKind.value = 'ALL'; form.targetGroupId = ''; form.targetSquadronId = '';
    if (form.name === '日常训练') form.name = taskSizeLabels[task.size];
    if (!props.initialDate) useRecommendedTaskDate();
    void loadTaskCandidates();
  } else if (form.name === '大任务' || form.name === '小任务') form.name = '日常训练';
});
async function loadDefaults() {
  const currentContextRevision = ++contextRevision;
  busy.value = 'loading'; error.value = '';
  try {
    const context = await api<{ semester: Semester | null; defaults: TrainingDefaults | null; squadrons: Squadron[]; groups: typeof groups.value; taskRewards: typeof taskRewards.value }>('/attendance/scheduling-context');
    if (disposed || currentContextRevision !== contextRevision) return;
    if (!context.semester || !context.defaults) throw new Error('当前没有开放排期的进行中学期');
    semester.value = context.semester; defaults.value = context.defaults; squadrons.value = context.squadrons; groups.value = context.groups ?? [];
    taskRewards.value = context.taskRewards ?? defaultTaskRewards();
    today.value = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const range = currentWeekRange(today.value, context.semester);
    Object.assign(form, range, { sessionDate: range.startDate, location: context.defaults.location, weekdays: [...context.defaults.weekdays] });
    plans.value = defaultWeekdayPlans(context.defaults);
    if (props.initialGroupId && props.initialSessionType !== 'TASK') {
      audienceKind.value = 'GROUP';
      if (groups.value.some((item) => item.id === props.initialGroupId)) chooseGroup(props.initialGroupId);
      else error.value = '所选备赛小组已归档、封存、删除或不属于当前学期，请重新选择发布对象';
    }
    if (props.initialDate || props.initialSessionType) {
      form.sessionType = props.initialSessionType ?? 'TASK';
      // Type changes apply their normal recommendations first; the calendar's chosen slot takes precedence.
      await nextTick();
      if (disposed || currentContextRevision !== contextRevision) return;
    }
    if (props.initialDate) {
      batch.value = false;
      form.sessionDate = props.initialDate;
      if (props.initialTime) {
        if (form.sessionType === 'TASK') form.taskTime = props.initialTime;
        else { single.scheduledTime = props.initialTime; single.endTime = suggestedEndTime(props.initialTime); }
      }
    }
  } catch (reason) {
    if (!disposed && currentContextRevision === contextRevision) error.value = reason instanceof Error ? reason.message : '训练默认信息读取失败';
  } finally { if (!disposed && currentContextRevision === contextRevision) busy.value = ''; }
}
watch(busy, (value) => emit('busyChange', value), { immediate: true });
onMounted(loadDefaults);
onBeforeUnmount(() => { disposed = true; contextRevision++; taskCandidatesRevision++; groupsRevision++; revision++; });
</script>

<template>
    <form ref="formElement" class="panel training-publish-form" aria-labelledby="training-publish-heading" data-tutorial="training-publish" @submit.prevent="submit">
      <div class="modal-heading"><div><p class="eyebrow">{{ isTaskPublication ? '任务发布' : '训练发布' }}</p><h3 id="training-publish-heading">{{ isTaskPublication ? '安排出队任务' : '安排训练场次' }}</h3><p class="modal-subtitle"><template v-if="semester">{{ semester.name }} · </template>{{ isTaskPublication ? '安排任务、勾选人员，核对后发布' : '按训练类型确定时间与请假扣分' }}</p></div></div>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <div v-if="busy === 'loading'" class="loading-panel compact">{{ isTaskPublication ? '正在读取任务发布信息…' : '正在读取训练默认信息…' }}</div>
      <button v-else-if="!defaults || !semester" class="secondary-button" type="button" @click="loadDefaults">重新加载发布信息</button>
      <fieldset v-if="defaults && semester" class="training-fields" :disabled="Boolean(busy)">
        <div class="training-basics" :class="{ 'training-basics-locked': props.lockSessionType }">
          <label class="field-label"><span>{{ form.sessionType === 'TASK' ? '任务名称' : '场次名称' }}</span><input v-model="form.name" minlength="2" maxlength="120" required /></label>
          <label class="field-label"><span>集合地点</span><input v-model="form.location" maxlength="120" required /></label>
          <label v-if="!props.lockSessionType" class="field-label"><span>场次类别</span><select v-model="form.sessionType"><option value="TRAINING">训练</option><option value="TASK">升旗 / 保障任务</option></select></label>
        </div>
        <template v-if="form.sessionType === 'TASK'">
          <section class="task-publish-section" aria-labelledby="task-kind-heading">
            <div class="task-section-heading"><span class="task-step" aria-hidden="true">01</span><div><h4 id="task-kind-heading">任务类型</h4><p>日期为默认推荐，可以按实际安排手动修改。</p></div></div>
            <div class="task-kind-options" role="group" aria-label="任务类型">
              <label v-for="size in (['LARGE', 'SMALL'] as const)" :key="size" :class="{ selected: task.size === size }"><input type="radio" name="task-size" :checked="task.size === size" @change="chooseTaskSize(size)" /><span><strong>{{ taskSizeLabels[size] }}</strong><small>{{ size === 'LARGE' ? '默认下一个周一' : '默认下一个周二至周五' }}</small></span><b>+{{ taskRewards[size] }} 分</b></label>
            </div>
            <p class="task-rule-note">正常出任务 +{{ taskRewards[task.size] }} 分；迟到、早退或缺勤不加分，扣 {{ taskRewards[task.size] }} 分。发布后保留本场分值，封账时正式入账。</p>
          </section>
          <section class="task-publish-section" aria-labelledby="task-schedule-heading">
            <div class="task-section-heading"><span class="task-step" aria-hidden="true">02</span><div><h4 id="task-schedule-heading">时间与任务说明</h4><p>填写集合安排，补充本次任务的要求。</p></div></div>
            <div class="task-schedule-grid"><label class="field-label"><span>任务日期 · {{ weekdayLabel(weekdayForDate(form.sessionDate)) }}</span><ChineseDateInput v-model="form.sessionDate" type="date" :min="semester.startsOn" :max="semester.endsOn" required /></label><label class="field-label"><span>任务开始 / 集合时间</span><input v-model="form.taskTime" type="time" required /></label><label class="field-label"><span>任务结束时间（选填）</span><input v-model="form.taskEndTime" type="time" :min="form.taskTime" /></label></div>
            <div class="task-date-suggestions" aria-label="推荐任务日期"><span>快捷日期</span><button v-for="date in taskDates" :key="date" type="button" class="secondary-button" :class="{ selected: form.sessionDate === date }" @click="form.sessionDate = date">{{ formatChineseMonthDay(date) }} · {{ weekdayLabel(weekdayForDate(date)) }}</button></div>
            <p v-if="!taskDates.length" class="form-note">当前学期内没有之后可推荐的日期，请手动选择学期范围内的任务日期。</p>
            <label class="field-label task-notes"><span>任务说明（选填）</span><textarea v-model="task.notes" rows="3" maxlength="1000" placeholder="例如：任务内容、着装要求、需携带的物资和其他注意事项" /></label>
          </section>
          <section class="task-publish-section task-roster-section" aria-labelledby="task-roster-heading">
            <div class="task-section-heading"><span class="task-step" aria-hidden="true">03</span><div><h4 id="task-roster-heading">勾选出任务人员</h4><p>每次发布都需选择人员；只有勾选的队员进入本场任务考勤名单。</p></div><button class="secondary-button" type="button" :disabled="taskCandidatesLoading" @click="loadTaskCandidates">刷新人员</button></div>
            <p v-if="taskCandidatesError" class="alert error" role="alert">{{ taskCandidatesError }}</p><p v-if="taskCandidatesLoading" class="form-note" role="status">正在读取可选队员…</p>
            <TrainingMemberPicker v-else :members="taskCandidates" v-model="task.participantIds" :disabled="Boolean(busy)" />
            <p v-if="!taskCandidatesLoading && !taskCandidates.length" class="form-note">暂无符合条件的队员，可重试刷新人员或检查当前学期的队员状态。</p>
          </section>
        </template>
        <section v-if="form.sessionType === 'TRAINING'" class="training-audience-field" aria-labelledby="training-audience-heading">
          <div class="training-audience-heading"><div><h4 id="training-audience-heading">发布对象</h4><p>先选择参训范围，再选择具体中队或备赛小组。</p></div><button class="secondary-button training-group-manager" type="button" @click="showGroupManager = true"><IconUsersGroup :size="17" aria-hidden="true" />管理 / 新建备赛小组</button></div>
          <div class="audience-kind-options" role="group" aria-label="发布对象分类">
            <label :class="{ selected: audienceKind === 'ALL' }"><input type="radio" name="training-audience-kind" :checked="audienceKind === 'ALL'" @change="selectAudienceKind('ALL')" /><span><strong>全队</strong><small>面向全队统一发布</small></span></label>
            <label :class="{ selected: audienceKind === 'SQUADRON' }"><input type="radio" name="training-audience-kind" :checked="audienceKind === 'SQUADRON'" @change="selectAudienceKind('SQUADRON')" /><span><strong>按中队</strong><small>仅选定中队参加</small></span></label>
            <label :class="{ selected: audienceKind === 'GROUP' }"><input type="radio" name="training-audience-kind" :checked="audienceKind === 'GROUP'" @change="selectAudienceKind('GROUP')" /><span><strong>备赛小组</strong><small>跨中队选人 · 特殊训练</small></span></label>
          </div>
          <div class="audience-selection">
            <div v-if="audienceKind === 'ALL'"><h5>全队训练</h5><p>全队符合参训条件的队员进入本场考勤名单，并可提交本场请假。</p></div>
            <template v-else-if="audienceKind === 'SQUADRON'"><label class="field-label"><span>选择参训中队</span><select v-model="audienceValue" required><option value="" disabled>请选择中队</option><option v-for="squadron in squadrons" :key="squadron.id" :value="squadron.id">{{ squadron.name }}</option></select></label><p>仅选定中队的队员进入本场考勤名单，并可提交本场请假。</p></template>
            <template v-else><label class="field-label"><span>选择备赛小组 · 仅发布特殊训练</span><select v-model="audienceValue" required><option value="" disabled>请选择备赛小组</option><option v-for="group in groups" :key="group.id" :value="`group:${group.id}`">{{ group.name }}（{{ group.memberCount }} 人）</option></select></label><p v-if="!groups.length">暂无使用中的备赛小组，可点击上方“管理 / 新建备赛小组”创建。</p><p>发布前预览参训名单；发布后保存当场名单，后续调整小组成员不会改动已有场次。</p><p v-if="!defaults.enabledPeriods.includes('SPECIAL')" class="training-audience-alert" role="alert">特殊训练尚未启用，请由管理员在“系统设置 → 训练默认信息”启用。</p></template>
          </div>
        </section>
        <label v-if="form.sessionType === 'TRAINING'" class="training-batch-toggle"><input v-model="batch" type="checkbox" /><span><strong>批量新建训练</strong><small>按日期范围与星期安排，取消勾选可发布单日训练</small></span></label>
        <div v-if="batch" class="training-date-range">
          <label class="field-label"><span>起始日期</span><ChineseDateInput v-model="form.startDate" type="date" :min="semester.startsOn" :max="semester.endsOn" required /></label><span class="date-divider" aria-hidden="true">—</span>
          <label class="field-label"><span>截止日期</span><ChineseDateInput v-model="form.endDate" type="date" :min="form.startDate" :max="semester.endsOn" required /></label>
        </div>
        <label v-else-if="form.sessionType === 'TRAINING'" class="field-label"><span>训练日期 · {{ weekdayLabel(weekdayForDate(form.sessionDate)) }}</span><ChineseDateInput v-model="form.sessionDate" type="date" :min="semester.startsOn" :max="semester.endsOn" required /></label>
        <template v-if="form.sessionType === 'TRAINING'">
          <template v-if="batch"><h4 class="training-step-title">选择每周训练日</h4><WeekdayBar v-model="form.weekdays" :disabled="Boolean(busy)" /></template>
          <p class="training-hint">{{ form.targetGroupId ? '为备赛小组安排特殊训练，可在每个训练日添加多个时段。' : '小训练和大训练每天二选一；批量排期可同时安排多场特殊训练。' }}开始时间同时作为集合时间；结束时间须在同一天内，初填的一小时时段可按实际调整。红叉表示管理员尚未启用。</p>
          <TransitionGroup name="training-reveal" tag="div" class="training-day-plans">
            <section v-for="plan in displayedPlans" :key="batch ? plan.weekday : 'single'" class="training-day-plan">
              <h4>{{ batch ? weekdayLabel(plan.weekday) : `${formatChineseDate(form.sessionDate)} · ${weekdayLabel(plan.weekday)}` }}</h4>
              <div class="training-kind-options" role="group" :aria-label="`${weekdayLabel(plan.weekday)}训练类型`">
                <label v-for="period in trainingPeriods.filter((period) => (!form.targetGroupId || period === 'SPECIAL') && (!batch || period !== 'SPECIAL'))" :key="period" :class="{ selected: plan.trainingPeriod === period, unavailable: !defaults.enabledPeriods.includes(period) }">
                  <span v-if="!defaults.enabledPeriods.includes(period)" class="training-disabled-mark" aria-hidden="true">✕</span>
                  <input type="radio" :name="`training-kind-${batch ? plan.weekday : 'single'}`" :checked="plan.trainingPeriod === period" :value="period" :disabled="!defaults.enabledPeriods.includes(period)" @change="choose(plan, period)" />
                  <span>{{ trainingPeriodLabels[period] }}</span><span v-if="!defaults.enabledPeriods.includes(period)" class="visually-hidden">（未启用）</span>
                </label>
                <label v-if="batch && !form.targetGroupId" :class="{ selected: !plan.trainingPeriod }"><input type="radio" :name="`training-kind-${plan.weekday}`" :checked="!plan.trainingPeriod" @change="plan.trainingPeriod = ''; plan.scheduledTime = ''" /><span>不安排日常训练</span></label>
                <label v-if="batch" :class="{ selected: specialTimes[plan.weekday]?.length, unavailable: !defaults.enabledPeriods.includes('SPECIAL') }">
                  <span v-if="!defaults.enabledPeriods.includes('SPECIAL')" class="training-disabled-mark" aria-hidden="true">✕</span>
                  <input type="checkbox" :checked="Boolean(specialTimes[plan.weekday]?.length)" :disabled="!defaults.enabledPeriods.includes('SPECIAL')" @change="toggleSpecial(plan.weekday)" />
                  <span>特殊训练</span><span v-if="!defaults.enabledPeriods.includes('SPECIAL')" class="visually-hidden">（未启用）</span>
                </label>
              </div>
              <Transition name="training-reveal"><div v-if="plan.trainingPeriod" class="training-time-range"><label class="field-label training-time"><span>{{ weekdayLabel(plan.weekday) }}开始时间</span><input v-model="plan.scheduledTime" type="time" required @change="fillEnd(plan)" /></label><label class="field-label training-time"><span>{{ weekdayLabel(plan.weekday) }}结束时间</span><input v-model="plan.endTime" type="time" :min="plan.scheduledTime" required /></label></div></Transition>
              <template v-if="batch && specialTimes[plan.weekday]?.length">
                <div v-for="(_, index) in specialTimes[plan.weekday]" :key="index" class="special-training-time">
                  <div class="training-time-range"><label class="field-label training-time"><span>特殊训练 {{ index + 1 }} 开始</span><input v-model="specialTimes[plan.weekday][index]!.scheduledTime" type="time" required @change="fillEnd(specialTimes[plan.weekday][index]!)" /></label><label class="field-label training-time"><span>特殊训练 {{ index + 1 }} 结束</span><input v-model="specialTimes[plan.weekday][index]!.endTime" type="time" :min="specialTimes[plan.weekday][index]!.scheduledTime" required /></label></div>
                  <button type="button" class="text-button" :aria-label="`移除${weekdayLabel(plan.weekday)}特殊训练 ${index + 1}`" @click="specialTimes[plan.weekday].splice(index, 1)">移除</button>
                </div>
                <button type="button" class="text-button" @click="specialTimes[plan.weekday].push({ scheduledTime: '', endTime: '' })">＋ 添加一场特殊训练</button>
                <p v-if="new Set(specialTimes[plan.weekday].map(time => time.scheduledTime)).size !== specialTimes[plan.weekday].length" class="training-hint" role="alert">同一天的特殊训练请选择不同开始时间。</p>
              </template>
              <p v-if="!plan.trainingPeriod && (!batch || !specialTimes[plan.weekday]?.length)" class="training-hint">请至少选择一种已启用的训练类型。</p>
            </section>
          </TransitionGroup>
          <p v-if="batch && !activePlans.length" class="training-hint">至少选择一个训练日。</p>
        </template>
        <div v-if="batch" class="form-note">同一对象当天的小训练与大训练仍二选一。预览按每场集合时间分配人员：任务优先，其次备赛小组训练，再次普通训练；每场可单独核对勾选。</div>
        <section v-if="preview" class="batch-session-preview" :aria-label="form.sessionType === 'TASK' ? '任务发布预览' : '训练排期预览'">
          <template v-if="form.sessionType === 'TASK'"><div class="batch-preview-summary"><strong>{{ taskSizeLabels[task.size] }} · {{ form.name }} · {{ preview.members?.length || 0 }} 人</strong><span>{{ preview.createCount ? '可以发布' : '请处理冲突' }}</span></div><p class="form-note">{{ form.location }} · 正常出任务 +{{ preview.taskRule?.points }} 分，异常 −{{ preview.taskRule?.points }} 分</p><p class="form-note"><strong>出任务人员：</strong>{{ preview.members?.map((item) => item.displayName).join('、') }}</p><p v-if="task.notes.trim()" class="task-preview-notes">{{ task.notes }}</p></template>
          <div v-else class="batch-preview-summary"><strong>将向{{ preview.groupName || squadrons.find((item) => item.id === form.targetSquadronId)?.name || '全队' }}发布 {{ preview.createCount }} 场</strong><span>跳过 {{ preview.skippedCount }} 场</span></div>
          <p v-if="form.targetGroupId && preview.members" class="form-note"><strong>参训 {{ preview.members.length }} 人：</strong>{{ preview.members.map((item) => item.displayName).join('、') }}</p>
          <div class="batch-preview-list"><div v-for="item in preview.items" :key="`${item.sessionDate}-${item.trainingPeriod}-${item.scheduledTime}`" class="batch-preview-row" :class="{ conflict: item.conflict }"><div><strong>{{ formatChineseDate(item.sessionDate) }} · {{ weekdayLabel(item.dayOfWeek) }}</strong><small>{{ item.trainingPeriod === 'TASK' ? taskSizeLabels[task.size] : trainingPeriodLabels[item.trainingPeriod] }} · {{ item.scheduledTime || '时间待定' }}{{ item.endTime ? `–${item.endTime}` : '' }}</small></div><span>{{ item.conflict ? item.existingNames.length ? `已有：${item.existingNames.join('、')}` : item.roster?.messages.join('；') || '请调整名单或时间' : '可以发布' }}</span></div></div>
          <label v-if="preview.items.length > 1" class="field-label roster-session-selector"><span>选择要核对名单的场次</span><select v-model="activeRosterKey" :disabled="Boolean(busy)"><option v-for="item in preview.items" :key="rosterKey(item)" :value="rosterKey(item)">{{ formatChineseDate(item.sessionDate) }} · {{ item.scheduledTime }} · {{ item.trainingPeriod === 'TASK' ? '任务' : trainingPeriodLabels[item.trainingPeriod] }}</option></select></label>
          <PublicationRoster v-if="activeRosterItem?.roster" :roster="activeRosterItem.roster" :model-value="selectedRosterIds(activeRosterItem)" :dirty="previewDirty" :disabled="Boolean(busy)" @update:model-value="updateRoster" />
        </section>
        <div class="modal-actions">
          <button class="secondary-button" type="button" @click="cancel">{{ props.cancelLabel || '返回考勤统计' }}</button>
          <button class="primary-button" type="submit" :disabled="preview !== null && !previewDirty && !preview.createCount" aria-live="polite">{{ busy === 'preview' ? '正在预览…' : busy === 'create' ? '正在发布…' : previewDirty ? '重新核对名单与排期' : form.sessionType === 'TASK' ? preview ? '确认发布任务' : '预览任务' : requiresPreview ? preview ? `确认发布 ${preview.createCount} 场` : '预览排期' : '发布场次' }}</button>
        </div>
      </fieldset>
    </form>
  <TrainingGroupsDialog v-if="showGroupManager" @close="showGroupManager = false" @changed="refreshGroups" @publish="showGroupManager = false; refreshGroups($event)" />
</template>
<style scoped>
.training-publish-form { width:100%;min-width:0;padding:28px; }
.training-fields { min-width:0;border:0;padding:0;margin:0; }
.training-basics { display:grid;grid-template-columns:1fr 1fr 180px;gap:18px; }
.training-basics-locked { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.task-publish-section { padding:20px; margin-bottom:18px; border:1px solid var(--line); border-radius:10px; min-width:0; }
.task-section-heading { display:flex; gap:12px; align-items:flex-start; margin-bottom:16px; }
.task-step { display:grid; place-items:center; width:30px; height:30px; flex-shrink:0; background:var(--navy-100); color:var(--navy-900); border-radius:8px; font-size:12px; font-weight:700; }
.task-section-heading > div { flex:1; min-width:0; }.task-section-heading h4 { margin:0 0 5px; font-size:15px; }.task-section-heading p { margin:0; color:var(--muted); font-size:12px; line-height:1.7; }
.task-section-heading > button { min-height:36px; padding:0 12px; flex-shrink:0; font-size:12px; }
.task-kind-options { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; }.task-kind-options label { display:flex; gap:12px; align-items:center; padding:18px; border:1px solid var(--line); border-radius:9px; cursor:pointer; }.task-kind-options label.selected { border-color:var(--navy-900); background:var(--navy-100); }.task-kind-options input { width:17px; height:17px; margin:0; flex-shrink:0; }.task-kind-options span { flex:1; }.task-kind-options strong { display:block; font-size:16px; }.task-kind-options small { display:block; margin-top:6px; font-size:12px; color:var(--muted); }.task-kind-options b { color:var(--navy-900); font-size:17px; white-space:nowrap; }
.task-rule-note { margin:14px 0 0; padding:12px 14px; background:var(--paper); color:var(--muted); border-radius:8px; font-size:12px; line-height:1.8; }
.task-schedule-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }.task-schedule-grid > * { min-width:0; }.task-date-suggestions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:0 0 18px; }.task-date-suggestions > span { color:var(--muted); font-size:12px; }.task-date-suggestions button { min-height:34px; padding:0 12px; font-size:12px; }.task-date-suggestions button.selected { border-color:var(--navy-900); background:var(--navy-100); }.task-notes { margin-bottom:0; }.task-notes textarea { width:100%; resize:vertical; }.task-preview-notes { white-space:pre-wrap; overflow-wrap:anywhere; color:var(--muted); font-size:13px; }
.training-audience-field { margin:12px 0 24px; padding:20px; border:1px solid var(--line); border-radius:10px; }
.training-audience-heading { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:16px; }
.training-audience-heading h4 { margin:0 0 5px; font-size:15px; }
.training-audience-heading p, .audience-selection p { margin:0; color:var(--muted); font-size:12px; line-height:1.8; }
.training-group-manager { min-height:38px; padding:0 13px; font-size:12px; gap:7px; }
.audience-kind-options { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
.audience-kind-options label { display:flex; align-items:center; gap:12px; border:1px solid var(--line); border-radius:8px; padding:15px; cursor:pointer; }
.audience-kind-options label.selected { color:var(--navy-900); border-color:var(--navy-900); background:var(--navy-100); }
.audience-kind-options input { margin:0; width:16px; height:16px; flex-shrink:0; }
.audience-kind-options strong { display:block; font-size:14px; }
.audience-kind-options small { display:block; margin-top:5px; color:var(--muted); font-size:12px; line-height:1.6; }
.audience-selection { margin-top:16px; border-top:1px solid var(--line); padding-top:16px; }
.audience-selection h5 { font-size:13px; margin:0 0 5px; }
.audience-selection .field-label { max-width:480px; margin-bottom:8px; }
.audience-selection p + p { margin-top:6px; }
.audience-selection p.training-audience-alert { color:var(--red-700); }
.training-basics > *, .training-date-range > * { min-width:0; }
.training-batch-toggle { display:flex;align-items:center;gap:12px;margin:2px 0 22px;padding:16px;background:var(--paper);border:1px solid var(--line);border-radius:9px;cursor:pointer; }
.training-batch-toggle input { width:20px;height:20px;flex-shrink:0; }
.training-batch-toggle strong,.training-batch-toggle small { display:block; }.training-batch-toggle small { margin-top:5px;color:var(--muted);font-size:12px; }
.training-date-range { display:grid;grid-template-columns:1fr 24px 1fr;align-items:center;gap:12px; }.date-divider{text-align:center;}
.training-step-title { margin:2px 0 10px;font-size:15px; }.training-hint { color:var(--muted);font-size:12px;line-height:1.8;margin:10px 0 16px; }
.training-day-plans { display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:14px;margin:16px 0 22px; }
.training-day-plan { min-width:0;padding:18px;background:var(--paper);border:1px solid var(--line);border-radius:10px; }.training-day-plan h4 { margin:0 0 16px; }
.training-kind-options { display:flex;flex-wrap:wrap;gap:8px; }.training-kind-options label { display:flex;align-items:center;gap:6px;min-height:42px;padding:6px 9px;border:1px solid var(--line);border-radius:7px;font-size:13px;cursor:pointer; }
.training-kind-options label.selected { border-color:var(--navy-900);color:var(--navy-900);background:var(--navy-100);font-weight:600; }
.training-kind-options input { margin:0; }.training-kind-options label.unavailable { color:var(--muted);background:rgba(128,128,128,.07);cursor:not-allowed; }.training-disabled-mark { color:#b42332;font-weight:700; }
.training-kind-options .unavailable input { position:absolute;opacity:0;pointer-events:none; }
.special-training-time { display:flex;gap:8px;align-items:flex-end; }.special-training-time > .training-time-range { flex:1;min-width:0; }.special-training-time > button { margin-bottom:8px; }
.training-time-range { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;min-width:0; }
.training-time-range input { width:100%;min-width:0; }
.training-time { margin:18px 0 0; }.training-time input { max-width:240px; }.batch-preview-row { gap:10px; }.batch-preview-row > span { font-size:12px;overflow-wrap:anywhere; }
.batch-session-preview { background:var(--surface);border-color:var(--line); }
.batch-preview-summary { color:var(--muted);background:var(--paper);font-size:12px; }
.batch-preview-summary strong { color:var(--ink);font-size:14px; }
.batch-session-preview > .form-note { margin:0;padding:12px 16px;background:var(--paper);color:var(--muted);font-size:12px;line-height:1.7;border-radius:0; }
.batch-preview-list { padding:0 16px; }.batch-preview-row { min-height:64px;padding:12px 0;border-color:var(--line); }
.batch-preview-row > div strong { color:var(--ink);font-size:13px; }.batch-preview-row > div small { color:var(--muted);font-size:12px; }
.batch-session-preview :deep(.publication-roster) { margin-top:0;padding:20px 16px;border-color:var(--line); }
.roster-session-selector { margin:16px; }
.training-reveal-enter-active,.training-reveal-leave-active { transition:opacity .2s,transform .2s; }.training-reveal-enter-from,.training-reveal-leave-to { opacity:0;transform:translateY(-8px); }
@media(prefers-reduced-motion:reduce) { .training-reveal-enter-active,.training-reveal-leave-active { transition:none; } }
@media(max-width:680px) {
  .task-publish-section { padding:14px; }.task-kind-options,.task-schedule-grid { grid-template-columns:minmax(0,1fr); gap:10px; }.task-kind-options label { padding:14px; }.task-section-heading { flex-wrap:wrap; }.task-section-heading > button { margin-left:42px; min-height:40px; }.task-date-suggestions button { min-height:40px; }.task-notes textarea { font-size:16px; min-width:0; }
  .training-audience-field { padding:14px; }.training-audience-heading { align-items:flex-start; flex-direction:column; gap:10px; }
  .audience-kind-options { grid-template-columns:minmax(0,1fr); gap:8px; }.audience-kind-options label { min-height:58px; padding:10px 12px; }
  .training-group-manager { min-height:44px; font-size:13px; }
  .training-publish-form { padding:18px 14px; }
  .training-basics { grid-template-columns:minmax(0,1fr);gap:0; }.training-day-plans { grid-template-columns:minmax(0,1fr); }.training-day-plan { padding:14px; }
  .training-date-range { grid-template-columns:minmax(0,1fr) 12px minmax(0,1fr);gap:6px; }
  .training-publish-form .field-label :deep(input),.training-publish-form .field-label select { min-width:0;width:100%;min-height:44px;font-size:16px; }
  .modal-actions { flex-wrap:wrap;gap:8px; }.modal-actions button { min-height:44px;padding:0 12px;font-size:13px; }
}
@media(max-width:380px) {
  .training-date-range { grid-template-columns:minmax(0,1fr);gap:0; }
  .date-divider { display:none; }
}
</style>
