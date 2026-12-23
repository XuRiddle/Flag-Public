import { scheduleTime } from './training-schedule';
import { attendanceAudienceLabel } from './attendance-navigation';
import type { TrainingMemberCategory } from './training-planner';

export type CalendarView = 'month' | 'week' | 'day';
export type CalendarCategory = 'training' | 'special' | 'task';
export interface CalendarSemester { id: string; name: string; startsOn: string; endsOn: string; status: string; isActive: boolean }
export interface CalendarSession {
  id: string; name: string; sessionType: 'TRAINING' | 'TASK'; sessionDate: string; scheduledAt: string | null;
  endsAt: string | null;
  trainingPeriod: string; taskSize: string | null; taskNotes: string | null; location: string | null;
  status: string; finalizedAt: string | null; semesterId: string; semesterName: string; isCurrentSemester: boolean;
  targetSquadronId: string | null; targetSquadronName: string | null; targetGroupId: string | null;
  targetGroupName: string | null; targetMemberCategory?: TrainingMemberCategory | null; createdByName: string | null;
}
export interface CalendarData { semesters: CalendarSemester[]; activeSemester: CalendarSemester | null; sessions: CalendarSession[] }
export const calendarCategories: { value: CalendarCategory; label: string }[] = [
  { value: 'training', label: '常规训练' }, { value: 'special', label: '特殊 / 备赛训练' }, { value: 'task', label: '出队任务' },
];
const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);
const key = (date: Date) => date.toISOString().slice(0, 10);
export const calendarToday = (now = new Date()) => key(new Date(now.getTime() + 8 * 3600000));
export const shiftDays = (date: string, days: number) => key(new Date(utcDate(date).getTime() + days * 86400000));
export function shiftMonths(date: string, months: number) {
  const next = utcDate(date), day = next.getUTCDate();
  next.setUTCDate(1); next.setUTCMonth(next.getUTCMonth() + months);
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, last));
  return key(next);
}
export const weekStart = (date: string) => shiftDays(date, -((utcDate(date).getUTCDay() + 6) % 7));
export function calendarRange(date: string, view: CalendarView) {
  const from = view === 'month' ? weekStart(`${date.slice(0, 7)}-01`) : view === 'week' ? weekStart(date) : date;
  const days = Array.from({ length: view === 'month' ? 42 : view === 'week' ? 7 : 1 }, (_, index) => shiftDays(from, index));
  return { from, to: days[days.length - 1]!, days };
}
export const calendarCategory = (item: CalendarSession): CalendarCategory => item.sessionType === 'TASK' ? 'task'
  : item.trainingPeriod === 'SPECIAL' || item.targetGroupId ? 'special' : 'training';
export const calendarStatus = (item: CalendarSession) => item.status === 'CANCELLED' ? '已取消' : item.finalizedAt ? '已封账'
  : item.status === 'CLOSED' ? '已关闭' : item.status === 'OPEN' ? '登记中' : '已安排';
export const calendarAudience = (item: CalendarSession) => item.sessionType === 'TASK' ? '指定任务名单' : attendanceAudienceLabel(item);
export const calendarMinutes = (item: CalendarSession) => {
  if (!item.scheduledAt) return null;
  const [hour, minute] = scheduleTime(item.scheduledAt).split(':').map(Number);
  return hour! * 60 + minute!;
};
export const calendarHourHeight = 80;
export interface CalendarBlock {
  session: CalendarSession; start: number; end: number; hasEnd: boolean; column: number; columns: number;
}
export function calendarEndMinutes(item: CalendarSession) {
  const start = calendarMinutes(item);
  if (start === null || !item.endsAt) return null;
  const duration = (Date.parse(item.endsAt) - Date.parse(item.scheduledAt!)) / 60000;
  return Number.isFinite(duration) && duration > 0 ? Math.min(1440, start + duration) : null;
}
// Adjacent intervals share a column; each connected overlap group gets its own column count.
export function layoutCalendarDay(items: CalendarSession[]): CalendarBlock[] {
  const blocks: CalendarBlock[] = items.flatMap(session => {
    const start = calendarMinutes(session), end = calendarEndMinutes(session);
    return start === null ? [] : [{ session, start, end: end ?? Math.min(1440, start + 20), hasEnd: end !== null, column: 0, columns: 1 }];
  }).sort((a, b) => a.start - b.start || b.end - a.end || a.session.id.localeCompare(b.session.id));
  let group: CalendarBlock[] = [], ends: number[] = [], groupEnd = -1;
  const finish = () => { for (const block of group) block.columns = ends.length; group = []; ends = []; };
  for (const block of blocks) {
    if (block.start >= groupEnd) finish();
    let column = ends.findIndex(end => end <= block.start);
    if (column < 0) column = ends.length;
    block.column = column; ends[column] = block.end; group.push(block);
    groupEnd = Math.max(block.end, group.length === 1 ? -1 : groupEnd);
  }
  finish();
  return blocks;
}
export function calendarBlockStyle(block: CalendarBlock) {
  return { top: `${block.start / 60 * calendarHourHeight}px`, height: `${Math.min((1440 - block.start) / 60 * calendarHourHeight, Math.max(3, (block.end - block.start) / 60 * calendarHourHeight - 1))}px`,
    left: `calc(${block.column / block.columns * 100}% + 3px)`, width: `calc(${100 / block.columns}% - 6px)` };
}
export const calendarDateLabel = (date: string) => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long',
}).format(utcDate(date));
export function filterCalendar(items: CalendarSession[], categories: CalendarCategory[], search: string, cancelled: boolean) {
  const text = search.trim().toLocaleLowerCase();
  return items.filter(item => categories.includes(calendarCategory(item)) && (cancelled || item.status !== 'CANCELLED')
    && (!text || [item.name, item.location, item.targetGroupName, item.targetSquadronName, item.semesterName]
      .some(value => value?.toLocaleLowerCase().includes(text))));
}
export function groupCalendar(items: CalendarSession[]) {
  const days = new Map<string, CalendarSession[]>();
  for (const item of items) { const day = days.get(item.sessionDate) ?? []; day.push(item); days.set(item.sessionDate, day); }
  for (const day of days.values()) day.sort((a, b) => (calendarMinutes(a) ?? 1440) - (calendarMinutes(b) ?? 1440) || a.id.localeCompare(b.id));
  return days;
}
