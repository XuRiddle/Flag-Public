<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseMonthDay } from '../date-display';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { IconCalendar, IconChevronLeft, IconChevronRight, IconClock, IconFlag, IconMapPin, IconPlus, IconRefresh, IconSearch, IconX } from '@tabler/icons-vue';
import { api } from '../api';
import { attendanceLocation } from '../attendance-navigation';
import CalendarPublishDialog from '../components/CalendarPublishDialog.vue';
import SessionRosterDialog from '../components/SessionRosterDialog.vue';
import { scheduleTime, sessionTimeLabel } from '../training-schedule';
import { calendarAudience, calendarCategories, calendarCategory, calendarDateLabel, calendarMinutes, calendarRange, calendarStatus, calendarToday, calendarBlockStyle, calendarHourHeight, layoutCalendarDay,
  filterCalendar, groupCalendar, shiftDays, shiftMonths, type CalendarCategory, type CalendarData, type CalendarSession, type CalendarView } from '../calendar';

const route = useRoute(), router = useRouter();
const today = ref(calendarToday()), selectedDate = ref(today.value), view = ref<CalendarView>('month');
const data = ref<CalendarData>({ sessions: [], semesters: [], activeSemester: null });
const loading = ref(true), error = ref(''), selectedId = ref('');
type SessionType = CalendarSession['sessionType'];
interface PublicationOptions { sessionType?: SessionType; date?: string; time?: string; groupId?: string }
const publishing = ref<PublicationOptions | null>(null);
const publishingBusy = ref(''), publicationNumber = ref(0), publishNotice = ref('');
const rosterTarget = ref<{ id: string; sessionType: SessionType } | null>(null);
const rosterNotice = ref('');
const publication = ref<{ id?: string; message: string; count: number; sessionType: SessionType; groupId?: string } | null>(null);
const resultHeading = ref<HTMLElement | null>(null), timeline = ref<HTMLElement | null>(null);
const filters = reactive({ categories: ['training', 'special', 'task'] as CalendarCategory[], search: '', cancelled: false, semesterId: '' });
const range = computed(() => calendarRange(selectedDate.value, view.value));
const miniDays = computed(() => calendarRange(selectedDate.value, 'month').days);
const filtered = computed(() => filterCalendar(data.value.sessions, filters.categories, filters.search, filters.cancelled));
const byDate = computed(() => groupCalendar(filtered.value));
const timeBlocks = computed(() => new Map(range.value.days.map(date => [date, layoutCalendarDay(byDate.value.get(date) ?? [])])));
const dayEvents = computed(() => byDate.value.get(selectedDate.value) ?? []);
const selectedEvent = computed(() => filtered.value.find(item => item.id === selectedId.value) ?? null);
const monthTitle = computed(() => `${Number(selectedDate.value.slice(0, 4))}年 ${Number(selectedDate.value.slice(5, 7))}月`);
const periodTitle = computed(() => view.value === 'month' ? monthTitle.value : view.value === 'day' ? calendarDateLabel(selectedDate.value)
  : `${formatChineseMonthDay(range.value.from)} — ${formatChineseMonthDay(range.value.to)}`);
const periodEvents = computed(() => filtered.value.filter(item => item.sessionDate >= range.value.from && item.sessionDate <= range.value.to
  && (view.value !== 'month' || item.sessionDate.slice(0, 7) === selectedDate.value.slice(0, 7))));
const upcomingCount = computed(() => periodEvents.value.filter(item => item.sessionDate >= today.value && !['CLOSED', 'CANCELLED'].includes(item.status) && !item.finalizedAt).length);
const canPublish = computed(() => data.value.activeSemester?.status === 'ACTIVE');
const canOpenPublish = computed(() => !loading.value && !error.value && canPublish.value);
const canPublishSelected = computed(() => canPublishOn(selectedDate.value));
const notificationLocation = computed(() => ({ path: '/notifications', query: {
  sourceType: 'SESSION', ...(publication.value?.id && publication.value.count === 1 ? { sourceId: publication.value.id } : {}),
} }));
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
let disposed = false, revision = 0, clockTimer: number | undefined;
const eventsOn = (date: string) => byDate.value.get(date) ?? [];
const isWeekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const untimed = (date: string) => eventsOn(date).filter(item => calendarMinutes(item) === null);
const typeLabel = (item: CalendarSession) => item.sessionType === 'TASK' ? item.taskSize === 'LARGE' ? '大任务' : '小任务'
  : item.trainingPeriod === 'SPECIAL' ? '特殊训练' : item.trainingPeriod === 'WEEKEND' ? '大训练' : '小训练';

async function load() {
  const current = ++revision; loading.value = true; error.value = '';
  const query = new URLSearchParams({ from: range.value.from, to: range.value.to });
  if (filters.semesterId) query.set('semesterId', filters.semesterId);
  // Clear an old range immediately so a failed navigation never shows the wrong month's events.
  data.value = { ...data.value, sessions: [] }; selectedId.value = '';
  try {
    const result = await api<CalendarData>(`/calendar?${query}`);
    if (!disposed && current === revision) data.value = result;
  } catch (failure) {
    if (!disposed && current === revision) error.value = failure instanceof Error ? failure.message : '日程暂时无法读取，请重试';
  } finally { if (!disposed && current === revision) loading.value = false; }
}
function selectDate(date: string) { selectedDate.value = date; selectedId.value = ''; }
function navigate(direction: number) {
  selectDate(view.value === 'month' ? shiftMonths(selectedDate.value, direction) : shiftDays(selectedDate.value, direction * (view.value === 'week' ? 7 : 1)));
}
function openEvent(item: CalendarSession) { selectedId.value = item.id; }
function openRoster(id: string, sessionType: SessionType) {
  rosterNotice.value = '';
  rosterTarget.value = { id, sessionType };
}
function rosterSaved(message: string) {
  rosterTarget.value = null;
  rosterNotice.value = message;
}
function canPublishOn(date: string) {
  const semester = data.value.activeSemester;
  return semester?.status === 'ACTIVE' && date >= semester.startsOn && date <= semester.endsOn;
}
function openPublish(options: PublicationOptions) {
  if (!canOpenPublish.value || publishingBusy.value === 'create') return;
  if (options.date && !canPublishOn(options.date)) return;
  if (options.date) selectDate(options.date);
  publishNotice.value = '';
  publishing.value = options;
  publicationNumber.value++;
}
function selectPublishType(sessionType: SessionType) {
  if (publishing.value && !publishing.value.sessionType) publishing.value.sessionType = sessionType;
}
function closePublish() {
  publishing.value = null;
  publishingBusy.value = '';
}
function dateChanged(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) selectDate(value);
}
async function created(id: string | undefined, message: string, count = 1) {
  publication.value = { id, message, count, sessionType: publishing.value?.sessionType ?? 'TRAINING', groupId: publishing.value?.groupId };
  closePublish();
  await nextTick();
  resultHeading.value?.focus();
  filters.semesterId = ''; filters.categories = ['training', 'special', 'task']; filters.search = '';
  await nextTick(); await load();
  if (id && filtered.value.some(item => item.id === id)) selectedId.value = id;
}
async function scrollToEvents() {
  await nextTick();
  if (view.value === 'month' || !timeline.value) return;
  const earliest = Math.min(...filtered.value.map(item => Math.floor((calendarMinutes(item) ?? 480) / 60)), 8);
  timeline.value.scrollTop = Math.max(0, earliest - 1) * calendarHourHeight;
}
watch([() => range.value.from, () => range.value.to, () => filters.semesterId], load);
watch([view, loading], scrollToEvents);
watch([() => route.query.action, () => route.query.groupId, loading], ([action, groupId, fetching]) => {
  if ((action !== 'schedule' && action !== 'schedule-task') || fetching || error.value || publishingBusy.value === 'create') return;
  const sessionType = action === 'schedule-task' ? 'TASK' : 'TRAINING';
  if (canPublish.value) openPublish({ sessionType, groupId: sessionType === 'TRAINING' && typeof groupId === 'string' ? groupId : undefined });
  else publishNotice.value = '当前没有开放排期的进行中学期。';
  // Once opened, the shortcut is consumed so closing or refreshing does not reopen it.
  const { action: _action, groupId: _group, ...query } = route.query;
  void router.replace({ name: 'calendar', query, hash: route.hash });
});
onMounted(() => { void load(); clockTimer = window.setInterval(() => { today.value = calendarToday(); }, 60_000); });
onBeforeUnmount(() => { disposed = true; revision++; window.clearInterval(clockTimer); });
onBeforeRouteLeave(() => publishingBusy.value !== 'create');
onBeforeRouteUpdate(() => publishingBusy.value !== 'create');
</script>

<template>
  <section class="calendar-page">
    <PageHeading eyebrow="队务日程 · 北京时间" title="日程中心" english-title="Calendar" subtitle="从每一天，看见全队的安排。">
      <div class="calendar-create-actions" data-tutorial="calendar-new-publication">
        <button class="primary-button calendar-add" type="button" :disabled="!canOpenPublish" @click="openPublish({ sessionType: 'TRAINING' })"><IconPlus :size="19" aria-hidden="true" />新建训练</button>
        <button class="secondary-button calendar-add" type="button" :disabled="!canOpenPublish" @click="openPublish({ sessionType: 'TASK' })"><IconFlag :size="19" aria-hidden="true" />新建任务</button>
      </div>
    </PageHeading>
    <p v-if="publishNotice" class="alert error" role="status">{{ publishNotice }}<button type="button" aria-label="关闭提示" @click="publishNotice = ''">×</button></p>
    <p v-if="rosterNotice" class="alert success" role="status">{{ rosterNotice }}<button type="button" aria-label="关闭提示" @click="rosterNotice = ''">×</button></p>
    <section v-if="publication" class="panel calendar-publication-result" aria-labelledby="calendar-publication-title">
      <div class="panel-heading">
        <div><h3 id="calendar-publication-title" ref="resultHeading" tabindex="-1">发布完成</h3><p role="status">{{ publication.message }}</p></div>
        <button class="text-button" type="button" aria-label="关闭发布结果" @click="publication = null"><IconX :size="18" aria-hidden="true" /></button>
      </div>
      <div class="calendar-publication-actions">
        <button class="primary-button" type="button" :disabled="!canOpenPublish" @click="openPublish({ sessionType: publication.sessionType, groupId: publication.groupId })">{{ publication.sessionType === 'TASK' ? '继续发布任务' : '继续发布训练' }}</button>
        <button v-if="publication.count === 1 && publication.id" type="button" class="secondary-button" @click="openRoster(publication.id, publication.sessionType)">调整人员</button>
        <RouterLink v-if="publication.id" class="secondary-button" :to="notificationLocation">{{ publication.count > 1 ? '选择场次发邮件提醒' : '邮件提醒参加人员' }}</RouterLink>
        <RouterLink class="secondary-button" :to="attendanceLocation(publication.sessionType, publication.id)">{{ publication.count > 1 ? '查看考勤与逐场调整人员' : publication.id ? '查看本场考勤' : publication.sessionType === 'TASK' ? '查看任务考勤' : '查看训练考勤' }}</RouterLink>
      </div>
    </section>
    <div class="calendar-workspace" :class="{ 'time-mode': view !== 'month' }">
      <aside class="calendar-sidebar" aria-label="日历与筛选">
        <div class="mini-heading"><strong>{{ monthTitle }}</strong><div><button type="button" class="calendar-icon-button" aria-label="上一月" @click="selectDate(shiftMonths(selectedDate, -1))"><IconChevronLeft :size="16" /></button><button type="button" class="calendar-icon-button" aria-label="下一月" @click="selectDate(shiftMonths(selectedDate, 1))"><IconChevronRight :size="16" /></button></div></div>
        <div class="mini-calendar"><span v-for="day in weekdays" :key="day" class="mini-weekday">{{ day }}</span><button v-for="date in miniDays" :key="date" type="button" :class="{ chosen: date === selectedDate, today: date === today, outside: date.slice(0, 7) !== selectedDate.slice(0, 7) }" :aria-label="calendarDateLabel(date)" :aria-pressed="date === selectedDate" @click="selectDate(date)">{{ Number(date.slice(8)) }}</button></div>
        <div class="calendar-filter-section"><h3>我的日历</h3><label v-for="category in calendarCategories" :key="category.value" :class="['calendar-category-filter', category.value]"><input v-model="filters.categories" type="checkbox" :value="category.value" /><i aria-hidden="true"></i><span>{{ category.label }}</span></label></div>
        <label class="field-label calendar-semester"><span>学期范围</span><select v-model="filters.semesterId"><option value="">所有学期</option><option v-for="semester in data.semesters" :key="semester.id" :value="semester.id">{{ semester.name }}</option></select></label>
        <label class="calendar-cancelled-filter"><input v-model="filters.cancelled" type="checkbox" />显示已取消场次</label>
      </aside>

      <section class="calendar-main" aria-label="日程日历" :aria-busy="loading">
        <div class="calendar-toolbar"><div class="calendar-period"><div class="calendar-arrows"><button type="button" class="calendar-icon-button" aria-label="上一时段" @click="navigate(-1)"><IconChevronLeft :size="19" /></button><button type="button" class="calendar-icon-button" aria-label="下一时段" @click="navigate(1)"><IconChevronRight :size="19" /></button></div><h3 aria-live="polite">{{ periodTitle }}</h3><button type="button" class="calendar-today-button" @click="selectDate(today)">今天</button></div><div class="calendar-view-switch" role="group" aria-label="日历视图"><button v-for="option in ([['month', '月'], ['week', '周'], ['day', '日']] as const)" :key="option[0]" type="button" :aria-pressed="view === option[0]" @click="view = option[0]">{{ option[1] }}</button></div></div>
        <div class="calendar-subtoolbar"><label class="calendar-search"><IconSearch :size="17" aria-hidden="true" /><input v-model="filters.search" type="search" aria-label="搜索日程" placeholder="搜索日程、地点或组织" /></label><div class="calendar-jump"><ChineseDateInput type="date" :value="selectedDate" aria-label="跳转到日期" @change="dateChanged" /><button class="calendar-icon-button" type="button" aria-label="刷新日程" :disabled="loading" @click="load"><IconRefresh :size="17" :class="{ spinning: loading }" /></button></div></div>
        <div class="calendar-period-summary" aria-live="polite"><span>{{ loading ? '正在同步日程…' : `本${view === 'month' ? '月' : view === 'week' ? '周' : '日'} ${periodEvents.length} 项安排` }}</span><span v-if="!loading">{{ upcomingCount }} 项待进行</span></div>
        <div v-if="error" class="calendar-error" role="alert"><p>{{ error }}</p><button class="secondary-button" @click="load">重新加载</button></div>
        <template v-else>
          <div v-if="view === 'month'" class="calendar-month" aria-label="月日历"><div v-for="(day, index) in weekdays" :key="day" class="calendar-weekday" :class="{ weekend: index > 4 }">星期{{ day }}</div><div v-for="date in range.days" :key="date" class="calendar-month-day" :class="{ outside: date.slice(0, 7) !== selectedDate.slice(0, 7), selected: date === selectedDate, weekend: isWeekend(date) }"><button class="calendar-day-number" :class="{ today: date === today }" type="button" :aria-label="`${calendarDateLabel(date)}，${eventsOn(date).length} 项安排`" :aria-pressed="date === selectedDate" @click="selectDate(date)">{{ Number(date.slice(8)) }}<span v-if="date === today">今天</span></button><div class="calendar-month-events"><button v-for="item in eventsOn(date).slice(0, 3)" :key="item.id" type="button" :class="['calendar-event', calendarCategory(item), { cancelled: item.status === 'CANCELLED', past: item.sessionDate < today, active: selectedId === item.id }]" :aria-label="`${sessionTimeLabel(item)} ${item.name}，${calendarStatus(item)}`" @click="openEvent(item)"><span>{{ item.scheduledAt ? sessionTimeLabel(item) : '待定' }}</span><strong>{{ item.name }}</strong><i v-if="item.finalizedAt" aria-label="已封账">·</i></button><button v-if="eventsOn(date).length > 3" type="button" class="calendar-more" @click="selectDate(date)">另有 {{ eventsOn(date).length - 3 }} 项</button></div></div></div>

          <div v-else class="calendar-time-view" :class="{ 'single-day': view === 'day' }" :style="{ '--day-count': range.days.length, '--hour-height': `${calendarHourHeight}px` }">
            <div class="calendar-time-head"><span></span><button v-for="date in range.days" :key="date" type="button" :class="{ today: date === today, selected: date === selectedDate }" :aria-label="calendarDateLabel(date)" @click="selectDate(date)"><span>{{ weekdays[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] }}</span><strong>{{ Number(date.slice(8)) }}</strong></button></div>
            <div v-if="range.days.some(date => untimed(date).length)" class="calendar-untimed"><small>时间待定</small><div v-for="date in range.days" :key="date"><button v-for="item in untimed(date)" :key="item.id" :class="['calendar-event', calendarCategory(item)]" @click="openEvent(item)"><strong>{{ item.name }}</strong></button></div></div>
            <div ref="timeline" class="calendar-timeline"><div class="calendar-time-canvas">
              <div class="calendar-time-axis" aria-hidden="true"><time v-for="hour in hours" :key="hour">{{ String(hour).padStart(2, '0') }}:00</time></div>
              <div v-for="date in range.days" :key="date" class="calendar-day-column" :class="{ today: date === today }" :aria-label="calendarDateLabel(date)">
                <div v-for="hour in hours" :key="hour" class="calendar-hour-cell"><button v-if="!loading && canPublishOn(date)" type="button" class="calendar-slot" :aria-label="`${calendarDateLabel(date)} ${String(hour).padStart(2, '0')}:00 选择新建类型`" @click="openPublish({ date, time: `${String(hour).padStart(2, '0')}:00` })"></button></div>
                <button v-for="block in timeBlocks.get(date)" :key="block.session.id" type="button" :class="['calendar-event', 'calendar-timed-event', calendarCategory(block.session), { cancelled: block.session.status === 'CANCELLED', active: selectedId === block.session.id, 'end-unknown': !block.hasEnd, compact: block.end - block.start < 40, tiny: block.end - block.start < 10 }]" :style="calendarBlockStyle(block)" :aria-label="`${sessionTimeLabel(block.session, true)} ${block.session.name}，${calendarStatus(block.session)}`" :title="`${sessionTimeLabel(block.session, true)} ${block.session.name}`" @click="openEvent(block.session)">
                  <strong>{{ block.session.name }}</strong><span class="calendar-block-time"><time>{{ scheduleTime(block.session.scheduledAt) }}</time><time v-if="block.hasEnd">–{{ scheduleTime(block.session.endsAt) }}</time></span><small v-if="block.hasEnd && block.end - block.start >= 60">{{ block.session.location || calendarAudience(block.session) }}</small>
                </button>
              </div>
            </div></div>
            <p class="calendar-time-note">按开始时间与实际时长显示 · 重叠安排并排呈现 · 虚线标记结束时间待定的场次</p>
          </div>
        </template>
      </section>

      <aside class="calendar-agenda" aria-label="所选日期与日程详情">
        <template v-if="selectedEvent"><div class="calendar-agenda-heading"><p class="calendar-kicker">日程详情</p><button type="button" class="calendar-icon-button" aria-label="关闭日程详情" @click="selectedId = ''"><IconX :size="19" /></button></div><span :class="['calendar-event-type', calendarCategory(selectedEvent)]">{{ typeLabel(selectedEvent) }}</span><h3 class="calendar-event-title">{{ selectedEvent.name }}</h3><span class="calendar-state">{{ calendarStatus(selectedEvent) }}</span><dl class="calendar-detail-meta"><div><dt><IconClock :size="17" />日期与时间段</dt><dd>{{ calendarDateLabel(selectedEvent.sessionDate) }}<br />{{ sessionTimeLabel(selectedEvent, true) }}</dd></div><div><dt><IconMapPin :size="17" />集合地点</dt><dd>{{ selectedEvent.location || '地点待定' }}</dd></div><div><dt>参加范围</dt><dd>{{ calendarAudience(selectedEvent) }}</dd></div><div><dt>所属学期</dt><dd>{{ selectedEvent.semesterName }}</dd></div><div v-if="selectedEvent.createdByName"><dt>发布人</dt><dd>{{ selectedEvent.createdByName }}</dd></div></dl><p v-if="selectedEvent.taskNotes" class="calendar-task-notes">{{ selectedEvent.taskNotes }}</p>
          <button v-if="(selectedEvent.sessionType === 'TRAINING' || selectedEvent.taskSize) && selectedEvent.isCurrentSemester
            && !selectedEvent.finalizedAt && ['PLANNED', 'OPEN'].includes(selectedEvent.status)"
            type="button" class="primary-button calendar-manage-link calendar-roster-button" @click="openRoster(selectedEvent.id, selectedEvent.sessionType)">调整人员</button>
          <RouterLink class="secondary-button calendar-manage-link" :to="attendanceLocation(selectedEvent.sessionType, selectedEvent.id)">查看名单与考勤</RouterLink>
        </template>
        <template v-else><div class="calendar-agenda-heading"><div><p class="calendar-kicker">{{ selectedDate === today ? '今天' : selectedDate < today ? '回看安排' : '即将到来' }}</p><h3>{{ Number(selectedDate.slice(5, 7)) }}月{{ Number(selectedDate.slice(8)) }}日<span>星期{{ weekdays[(new Date(`${selectedDate}T00:00:00Z`).getUTCDay() + 6) % 7] }}</span></h3></div><span class="calendar-agenda-count">{{ dayEvents.length }}</span></div><div v-if="loading" class="calendar-agenda-empty" role="status">正在读取安排…</div><div v-else-if="error" class="calendar-agenda-empty">日程暂未加载成功，请重试。</div><div v-else-if="!dayEvents.length" class="calendar-agenda-empty"><IconCalendar :size="35" :stroke-width="1.3" aria-hidden="true" /><strong>{{ filters.search || filters.categories.length !== 3 ? '当日没有匹配的安排' : '当日暂无安排' }}</strong></div><div v-else class="calendar-agenda-list"><button v-for="item in dayEvents" :key="item.id" type="button" :class="['calendar-agenda-event', calendarCategory(item), { cancelled: item.status === 'CANCELLED' }]" @click="openEvent(item)"><time>{{ sessionTimeLabel(item) }}</time><div><small>{{ typeLabel(item) }} · {{ calendarStatus(item) }}</small><strong>{{ item.name }}</strong><span>{{ item.location || '地点待定' }}</span><span>{{ calendarAudience(item) }}</span></div></button></div><div v-if="canPublishSelected && canOpenPublish" class="calendar-agenda-create">
          <button type="button" class="calendar-agenda-add" aria-label="为这一天新建训练" @click="openPublish({ sessionType: 'TRAINING', date: selectedDate })">新建训练</button>
          <button type="button" class="calendar-agenda-add" aria-label="为这一天新建任务" @click="openPublish({ sessionType: 'TASK', date: selectedDate })">新建任务</button>
        </div><p v-else-if="!loading && !error" class="calendar-readonly-note">新日程仅可发布到当前进行中学期。</p></template>
      </aside>
    </div>
    <SessionRosterDialog v-if="rosterTarget" :key="rosterTarget.id" :session-id="rosterTarget.id" :session-type="rosterTarget.sessionType"
      @close="rosterTarget = null" @saved="rosterSaved" />
    <CalendarPublishDialog v-if="publishing" :key="publicationNumber" :session-type="publishing.sessionType" :date="publishing.date" :time="publishing.time" :group-id="publishing.groupId" @select-type="selectPublishType" @close="closePublish" @busy-change="publishingBusy = $event" @created="created" />
  </section>
</template>

<style scoped>
.calendar-publication-result { margin-bottom: 20px; }
.calendar-roster-button { margin-bottom: 8px; }
.calendar-publication-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.calendar-create-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.calendar-agenda-create { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 30px; }
.calendar-page { --calendar-accent: var(--red-700); --calendar-on-accent: #fff; --training-color: #24639c; --special-color: #7851a3; --task-color: #b13649; color: var(--ink); }
:global(html[data-color-mode='dark'] .calendar-page) { --calendar-on-accent: #101d2c; --training-color: #8bbef0; --special-color: #ceacf1; --task-color: #ff9ba9; }
.calendar-page :deep(.page-title-line h1) { font-family: inherit; font-weight: 700; letter-spacing: 0; }
.calendar-add { flex-shrink: 0; }
.calendar-workspace { display: grid; grid-template-columns: 196px minmax(0, 1fr) 258px; min-height: 650px; border: 1px solid var(--line); border-radius: var(--panel-radius); background: var(--surface); overflow: clip; box-shadow: 0 8px 32px rgb(16 35 50 / .035); }.calendar-sidebar { padding: 26px 18px; border-right: 1px solid var(--line); background: color-mix(in srgb, var(--surface-alt, var(--surface)) 65%, var(--surface)); min-width: 0; }
.mini-heading { display: flex; align-items: center; justify-content: space-between; gap: 4px; margin-bottom: 16px; }.mini-heading strong { font-size: 13px; white-space: nowrap; }.mini-heading > div { display: flex; }.calendar-icon-button { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 30px; width: 30px; height: 32px; padding: 0; border: 0; background: transparent; border-radius: 7px; color: var(--muted); }.calendar-icon-button:hover:not(:disabled) { color: var(--ink); background: var(--action-tint); }.calendar-icon-button:disabled { opacity: .5; }.mini-heading .calendar-icon-button { flex-basis: 22px; width: 22px; }
.mini-calendar { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px 0; text-align: center; }.mini-weekday { padding: 4px 0 9px; color: var(--muted); font-size: 11px; }.mini-calendar button { display: grid; place-items: center; min-width: 0; width: 100%; aspect-ratio: 1; padding: 0; border: 0; border-radius: 50%; color: var(--ink); background: transparent; font-size: 11px; font-variant-numeric: tabular-nums; }.mini-calendar button.outside { color: var(--muted); opacity: .55; }.mini-calendar button.today { color: var(--calendar-accent); font-weight: 700; }.mini-calendar button.chosen { background: var(--calendar-accent); color: #fff; opacity: 1; }
.calendar-filter-section { margin: 30px 0 20px; }.calendar-filter-section h3 { margin: 0 0 15px; font-size: 12px; font-weight: 600; }.calendar-category-filter { display: flex; align-items: center; gap: 9px; min-height: 36px; font-size: 12px; cursor: pointer; }.calendar-category-filter input { width: 14px; height: 14px; margin: 0; accent-color: var(--event-color); }.calendar-category-filter i { width: 7px; height: 7px; border-radius: 50%; background: var(--event-color); }.training { --event-color: var(--training-color); }.special { --event-color: var(--special-color); }.task { --event-color: var(--task-color); }.calendar-semester { margin-bottom: 15px; }.calendar-semester :is(span, select) { font-size: 11px; }.calendar-semester select { width: 100%; min-width: 0; padding: 7px 5px; height: auto; min-height: 34px; }.calendar-cancelled-filter { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--muted); }.calendar-cancelled-filter input { margin: 0; }
.calendar-main { min-width: 0; }.calendar-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 24px 22px 14px; }.calendar-period { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; min-width: 0; }.calendar-period h3 { margin: 0; font-size: 21px; font-weight: 600; letter-spacing: -.04em; }.calendar-arrows { display: flex; gap: 2px; }.calendar-today-button { padding: 6px 10px; border: 1px solid var(--line); border-radius: 7px; color: var(--calendar-accent); background: var(--surface); font-size: 11px; }.calendar-view-switch { display: inline-flex; padding: 3px; border-radius: 8px; background: var(--surface-alt, var(--paper)); border: 1px solid var(--line); }.calendar-view-switch button { min-width: 32px; min-height: 27px; padding: 3px 9px; border: 0; border-radius: 5px; background: transparent; color: var(--muted); font-size: 12px; }.calendar-view-switch button[aria-pressed='true'] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 5px rgb(0 0 0 / .08); }
.calendar-subtoolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 0 22px 14px; }.calendar-search { display: flex; align-items: center; gap: 8px; color: var(--muted); min-width: 0; flex: 1 1 160px; padding: 0 10px; border: 1px solid var(--control-border); border-radius: var(--control-radius); }
.calendar-search:focus-within { border-color: var(--accent-text); }
.calendar-page .calendar-search input[type="search"] { background: transparent; min-height: calc(var(--control-height) - 2px); outline: none; }.calendar-search input { width: 100%; min-width: 0; padding: 5px 0; border: 0; background: transparent; color: var(--ink); font-size: 12px; }.calendar-jump { display: flex; align-items: center; gap: 7px; }.calendar-jump .chinese-date-input { width: 158px; --date-display-inset: 9px; --date-display-font-size: 13px; }.calendar-jump :deep(input) { min-height: var(--control-height); padding: 5px 9px; border: 1px solid var(--control-border); border-radius: var(--control-radius); background: transparent; color: var(--muted); font-size: var(--date-display-font-size); }.calendar-period-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 0 22px 18px; color: var(--muted); font-size: 11px; }.calendar-error { padding: 50px 24px; text-align: center; color: var(--danger-copy, var(--red-700)); }
.calendar-month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }.calendar-weekday { padding: 13px 4px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); text-align: center; color: var(--muted); font-size: 11px; }.calendar-month-day { min-height: 108px; min-width: 0; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 8px 4px; }.calendar-month-day:nth-child(7n) { border-right: 0; }.calendar-month-day.outside { background: color-mix(in srgb, var(--line) 14%, transparent); }.calendar-month-day.outside .calendar-day-number { color: var(--muted); }.calendar-month-day.selected { background: color-mix(in srgb, var(--calendar-accent) 4%, var(--surface)); }.calendar-month-day.weekend:not(.selected) { background: color-mix(in srgb, var(--line) 9%, var(--surface)); }.calendar-day-number { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 26px; min-height: 26px; margin: 0 0 6px 2px; padding: 3px 5px; border: 0; border-radius: 20px; background: transparent; color: var(--ink); font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }.calendar-day-number span { font-size: 9px; }.calendar-day-number.today { background: var(--calendar-accent); color: #fff; }.calendar-day-number[aria-pressed='true']:not(.today) { color: var(--calendar-accent); font-weight: 700; box-shadow: inset 0 0 0 1px var(--calendar-accent); }.calendar-month-events { display: grid; gap: 4px; }.calendar-event { display: flex; align-items: center; gap: 4px; min-width: 0; width: 100%; min-height: 21px; padding: 4px; text-align: left; border: 0; border-left: 2px solid var(--event-color); border-radius: 3px; color: var(--event-color); background: color-mix(in srgb, var(--event-color) 10%, var(--surface)); line-height: 1.35; }.calendar-event > span { flex: 0 0 auto; font-size: 11px; font-variant-numeric: tabular-nums; }.calendar-event strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 500; }.calendar-event:hover,.calendar-event.active { background: color-mix(in srgb, var(--event-color) 19%, var(--surface)); }.calendar-event.past { opacity: .82; }.cancelled strong { text-decoration: line-through; }.calendar-more { padding: 4px; color: var(--muted); background: transparent; border: 0; text-align: left; font-size: 11px; }
.calendar-agenda { min-width: 0; padding: 26px 22px; border-left: 1px solid var(--line); }.calendar-agenda-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 26px; }.calendar-kicker { color: var(--calendar-accent); font-size: 11px; margin-bottom: 10px; }.calendar-agenda-heading h3 { margin: 0; font-size: 24px; font-weight: 500; letter-spacing: -.03em; }.calendar-agenda-heading h3 span { display: block; margin-top: 9px; color: var(--muted); font-size: 11px; letter-spacing: 0; }.calendar-agenda-count { display: grid; place-items: center; min-width: 24px; height: 24px; color: var(--muted); background: var(--surface-alt, var(--paper)); border-radius: 50%; font-size: 11px; }.calendar-agenda-empty { display: grid; justify-items: start; gap: 12px; padding: 30px 0 26px; color: var(--muted); }.calendar-agenda-empty > svg { opacity: .65; }.calendar-agenda-empty strong { font-size: 13px; font-weight: 500; color: var(--ink); }.calendar-agenda-empty p { margin: 0; font-size: 12px; line-height: 1.9; }.calendar-agenda-list { display: grid; gap: 24px; }.calendar-agenda-event { display: flex; align-items: flex-start; gap: 11px; width: 100%; min-width: 0; padding: 0; border: 0; background: transparent; color: var(--ink); text-align: left; }.calendar-agenda-event > time { flex: 0 0 40px; padding-top: 2px; color: var(--muted); font-size: 11px; }.calendar-agenda-event > div { min-width: 0; padding-left: 10px; border-left: 3px solid var(--event-color); }.calendar-agenda-event small { color: var(--event-color); font-size: 11px; }.calendar-agenda-event strong { display: block; font-size: 13px; line-height: 1.6; margin: 7px 0; overflow-wrap: anywhere; }.calendar-agenda-event div > span { display: block; color: var(--muted); font-size: 11px; line-height: 1.8; overflow-wrap: anywhere; }.calendar-agenda-add { display: flex; align-items: center; justify-content: center; gap: 5px; width: 100%; padding: 12px 6px; color: var(--calendar-accent); background: transparent; border: 1px dashed var(--line); border-radius: 8px; font-size: 11px; }.calendar-readonly-note { margin: 28px 0 0; color: var(--muted); line-height: 1.8; font-size: 11px; }
.calendar-event-type { color: var(--event-color); font-size: 12px; }.calendar-event-title { font-size: 23px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; margin: 12px 0; }.calendar-state { padding: 4px 9px; border-radius: 5px; color: var(--muted); background: var(--surface-alt, var(--paper)); font-size: 11px; }.calendar-detail-meta { margin: 28px 0 0; }.calendar-detail-meta > div { margin: 0 0 22px; }.calendar-detail-meta dt { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; }.calendar-detail-meta dd { margin: 8px 0 0; font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }.calendar-task-notes { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.9; color: var(--muted); }.calendar-manage-link { width: 100%; }
.calendar-time-view { min-width: 0; }.calendar-time-head,.calendar-time-canvas,.calendar-untimed { display: grid; grid-template-columns: 48px repeat(var(--day-count), minmax(0, 1fr)); }.calendar-time-head { border-block: 1px solid var(--line); }.calendar-time-head > button { display: grid; justify-items: center; gap: 6px; padding: 10px 2px; border: 0; background: transparent; color: var(--muted); font-size: 11px; }.calendar-time-head strong { display: grid; place-items: center; min-width: 28px; height: 28px; border-radius: 50%; color: var(--ink); font-size: 17px; font-weight: 500; }.calendar-time-head .today strong { color: #fff; background: var(--calendar-accent); }.calendar-time-head .selected:not(.today) strong { color: var(--calendar-accent); box-shadow: inset 0 0 0 1px var(--calendar-accent); }.calendar-timeline { max-height: 520px; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }.calendar-untimed { border-bottom: 1px solid var(--line); }.calendar-untimed > small { font-size: 9px; color: var(--muted); padding: 10px 4px; }.calendar-untimed > div { min-width: 0; padding: 5px 3px; }.calendar-time-note { padding: 12px 18px; margin: 0; color: var(--muted); font-size: 11px; }
@media(min-width:1600px) { .calendar-workspace { grid-template-columns: 220px minmax(0, 1fr) 286px; }.calendar-month-day { min-height: 128px; padding: 9px 6px; }.calendar-event strong,.calendar-event > span { font-size: 11px; } }
@media(max-width:1250px) { .calendar-workspace { grid-template-columns: minmax(0, 1fr) 235px; }.calendar-sidebar { grid-column: 1 / -1; border-right: 0; border-bottom: 1px solid var(--line); padding: 12px 20px; }.mini-heading,.mini-calendar { display: none; }.calendar-filter-section { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; }.calendar-filter-section h3 { display: none; }.calendar-category-filter { font-size: 11px; }.calendar-semester { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; margin: 4px 14px 0 0; }.calendar-semester select { max-width: 180px; }.calendar-semester > span { flex-shrink: 0; }.calendar-cancelled-filter { display: inline-flex; }.calendar-month-day { min-height: 104px; } }
@media(max-width:900px) { .calendar-workspace { grid-template-columns: minmax(0, 1fr); }.calendar-agenda { border-left: 0; border-top: 1px solid var(--line); padding: 24px; }.calendar-agenda-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }.calendar-agenda-empty { padding: 8px 0; }.calendar-detail-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 18px; }.calendar-agenda-add { width: auto; padding-inline: 16px; }.calendar-sidebar { display: block; border-right: 0; border-bottom: 1px solid var(--line); padding: 12px 20px; }.mini-heading,.mini-calendar { display: none; }.calendar-filter-section { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; }.calendar-filter-section h3 { display: none; }.calendar-category-filter { font-size: 11px; }.calendar-semester { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; margin: 4px 14px 0 0; }.calendar-semester select { max-width: 180px; }.calendar-semester > span { flex-shrink: 0; }.calendar-cancelled-filter { display: inline-flex; } }
@media(max-width:680px) { .calendar-create-actions { width: 100%; } .calendar-create-actions .calendar-add { flex: 1 1 auto; }.calendar-add { font-size: 12px; padding: 9px 10px; }.calendar-workspace { border-radius: 12px; }.calendar-toolbar { padding: 18px 12px 12px; gap: 10px; }.calendar-period { gap: 5px; }.calendar-period h3 { font-size: 17px; }.calendar-arrows { gap: 0; }.calendar-arrows .calendar-icon-button { width: 25px; flex-basis: 25px; }.calendar-view-switch button { min-width: 30px; padding: 3px 7px; }.calendar-subtoolbar { padding: 0 14px 12px; }.calendar-period-summary { padding: 0 14px 14px; gap: 8px; font-size: 11px; }.calendar-search { flex-basis: 100%; }.calendar-jump { width: 100%; justify-content: space-between; }.calendar-jump .chinese-date-input { width: 180px; --date-display-font-size: 16px; }.calendar-month-day { min-height: 80px; padding: 5px 2px; }.calendar-day-number { min-width: 27px; min-height: 29px; margin-left: 0; }.calendar-day-number span { display: none; }.calendar-event { padding: 3px 2px; gap: 0; min-height: 18px; }.calendar-month-events .calendar-event > span { display: none; }.calendar-event strong { font-size: 11px; }.calendar-more { font-size: 9px; padding: 3px 0; }.calendar-weekday { font-size: 11px; }.calendar-agenda { padding: 22px 16px; }.calendar-agenda-list { grid-template-columns: minmax(0, 1fr); }.calendar-agenda-add { width: 100%; min-height: 44px; }.calendar-search input { font-size: 16px; }.calendar-category-filter,.calendar-cancelled-filter { min-height: 40px; }.calendar-category-filter input,.calendar-cancelled-filter input { width: 17px; height: 17px; }.calendar-sidebar { padding: 8px 12px 12px; }.calendar-semester select { font-size: 16px; max-width: 200px; }.calendar-time-head,.calendar-time-canvas,.calendar-untimed { grid-template-columns: 36px repeat(var(--day-count), minmax(0, 1fr)); }.calendar-time-row > time { font-size: 9px; }.calendar-timed-event > span { font-size: 8px; }.calendar-timed-event { padding: 3px 1px; }.calendar-time-head > button { padding: 8px 0; }.calendar-time-head strong { font-size: 14px; min-width: 25px; height: 25px; }.calendar-hour-cell { padding-inline: 1px; }.calendar-time-note { font-size: 11px; }.calendar-timeline { max-height: 430px; } }
@media(prefers-reduced-motion:no-preference) { .spinning { animation: calendar-spin 1s linear infinite; } }@keyframes calendar-spin { to { transform: rotate(360deg); } }
.mini-calendar button.chosen,.calendar-day-number.today,.calendar-time-head .today strong { color: var(--calendar-on-accent); }
.calendar-event.past { opacity: 1; border-left-style: dotted; }
@media(max-width:680px) {
  :global(html[data-theme] .calendar-route .topbar) { height: auto; min-height: 72px; align-items: center; gap: 8px; padding-block: 10px; }
  :global(.calendar-route .topbar > div:first-child) { flex: 1 1 auto; min-width: 0; }
  .calendar-month-day { min-height: 60px; }
  .calendar-month-events .calendar-event { min-height: 22px; }
  .calendar-month-events .calendar-event strong { font-size: 11px; }
  .calendar-month-events .calendar-event i { display: none; }
}

.calendar-time-view { overflow-x:auto; --time-axis-width:48px; }
.calendar-time-head,.calendar-time-canvas,.calendar-untimed { grid-template-columns:var(--time-axis-width) repeat(var(--day-count),minmax(0,1fr)); }
.calendar-time-view:not(.single-day) > .calendar-time-head,.calendar-time-view:not(.single-day) > .calendar-untimed,.calendar-time-view:not(.single-day) > .calendar-timeline { min-width:740px; }
.calendar-time-head,.calendar-untimed { padding-right:16px; }
.calendar-time-canvas { height:calc(24 * var(--hour-height)); }
.calendar-time-axis > time { display:block;height:var(--hour-height);padding:4px 2px 0;text-align:center;font-size: 11px;color:var(--muted);font-variant-numeric:tabular-nums; }
.calendar-day-column { position:relative;min-width:0;border-left:1px solid var(--line); }
.calendar-day-column.today { background:color-mix(in srgb,var(--calendar-accent) 3%,var(--surface)); }
.calendar-hour-cell { position:relative;height:var(--hour-height);border-top:1px solid var(--line);background-image:linear-gradient(to bottom,transparent calc(50% - .5px),color-mix(in srgb,var(--line) 45%,transparent) 50%,transparent calc(50% + .5px)); }
.calendar-slot { position:absolute;inset:0;width:100%;border:0;background:transparent; }.calendar-slot:hover { background:var(--action-tint); }
.calendar-timed-event { position:absolute;z-index:1;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:3px;min-height:0;padding:5px 4px;overflow:hidden;border:1px solid color-mix(in srgb,var(--event-color) 38%,var(--surface));border-left:3px solid var(--event-color);border-radius:5px; }
.calendar-timed-event strong { flex-shrink:0;max-width:100%;font-size:11px;font-weight:600; }.calendar-timed-event > span,.calendar-timed-event > small { max-width:100%;font-size: 11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
.calendar-timed-event.end-unknown { border-style:dashed;border-left-style:solid; }.calendar-timed-event.compact { padding-block:2px;gap:1px; }.calendar-timed-event:focus-visible { z-index:2;outline:2px solid var(--event-color);outline-offset:1px; }
.calendar-time-note { line-height:1.8; }.calendar-agenda-event > time { flex-basis:72px;line-height:1.6;font-variant-numeric:tabular-nums; }
.calendar-agenda-list { max-height:640px;overflow-y:auto;scrollbar-gutter:stable;padding-right:4px; }
.calendar-timed-event > .calendar-block-time { display:flex;flex-wrap:wrap;flex-shrink:0;white-space:normal; }
.calendar-block-time > time { white-space:nowrap; }
.calendar-timed-event.tiny { padding:0; }.calendar-timed-event.tiny > * { visibility:hidden; }
.calendar-workspace.time-mode { grid-template-columns:minmax(0,1fr) 250px; }
.time-mode .calendar-sidebar { grid-column:1 / -1;border-right:0;border-bottom:1px solid var(--line);padding:12px 20px; }
.time-mode .mini-heading,.time-mode .mini-calendar,.time-mode .calendar-filter-section h3 { display:none; }
.time-mode .calendar-filter-section { display:inline-flex;flex-wrap:wrap;gap:4px 14px;margin:0 20px 0 0; }
.time-mode .calendar-semester { display:inline-flex;align-items:center;gap:8px;max-width:100%;margin:4px 14px 0 0; }
.time-mode .calendar-semester select { max-width:180px; }.time-mode .calendar-semester > span { flex-shrink:0; }.time-mode .calendar-cancelled-filter { display:inline-flex; }
.calendar-month-events .calendar-event { flex-wrap:wrap;gap:2px; }.calendar-month-events .calendar-event strong { width:100%; }
.calendar-month-events .calendar-event > span { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
@media(max-width:1250px) { .calendar-workspace.time-mode { grid-template-columns:minmax(0,1fr); }.time-mode .calendar-agenda { border-left:0;border-top:1px solid var(--line); }.time-mode .calendar-agenda-list { grid-template-columns:repeat(2,minmax(0,1fr)); } }
@media(max-width:680px) { .calendar-time-view { --time-axis-width:36px; }.calendar-timed-event { padding-inline:3px; }.calendar-timed-event > span { font-size: 11px; } }
@media(max-width:680px) { .time-mode .calendar-sidebar { padding:8px 12px 12px; }.time-mode .calendar-filter-section { margin-right:0; }.calendar-agenda-list { max-height:430px; }.time-mode .calendar-agenda-list { grid-template-columns:minmax(0,1fr); } }
</style>
