export type TrainingPeriod = 'WEEKDAY' | 'WEEKEND' | 'SPECIAL';
export const trainingMemberCategories = ['RESERVE', 'FORMAL'] as const;
export type TrainingMemberCategory = typeof trainingMemberCategories[number];
export const trainingMemberCategoryLabels: Record<TrainingMemberCategory, string> = { RESERVE: '预备役', FORMAL: '正式役' };
export interface TrainingScheduleDefaults {
  smallTime: string; largeTime: string; location: string; weekdays: number[];
  smallDurationMinutes?: number;
  largeDurationMinutes?: number;
  largeWeekdays?: number[];
}
export interface TrainingDefaults extends TrainingScheduleDefaults {
  enabledPeriods: TrainingPeriod[];
  specialLeavePenalty: { reserve: number; other: number };
  byMemberCategory?: Partial<Record<TrainingMemberCategory, TrainingScheduleDefaults>>;
}
export function trainingScheduleFor(defaults: TrainingDefaults, category?: TrainingMemberCategory | null): TrainingScheduleDefaults {
  return (category ? defaults.byMemberCategory?.[category] : undefined) ?? defaults;
}
export function defaultTrainingPeriod(schedule: TrainingScheduleDefaults, weekday: number): 'WEEKDAY' | 'WEEKEND' {
  // Older schedules have no explicit choices. An empty list means every day is a small training.
  return (schedule.largeWeekdays ?? [6, 0]).includes(weekday) ? 'WEEKEND' : 'WEEKDAY';
}
export function trainingMemberMatchesCategory(memberType: string, category?: TrainingMemberCategory | null) {
  if (category === 'RESERVE') return memberType === 'reserve_first' || memberType === 'reserve_second';
  if (category === 'FORMAL') return memberType === 'formal';
  return true;
}
export interface WeekdayPlan { weekday: number; trainingPeriod: TrainingPeriod | ''; scheduledTime: string; endTime: string }
export const validTimeRange = (start: string, end: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)
  && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) && end > start;
export function trainingDurationMinutes(schedule: TrainingScheduleDefaults, period: TrainingPeriod | '') {
  if (period === 'WEEKEND') return schedule.largeDurationMinutes ?? 180;
  if (period === 'WEEKDAY') return schedule.smallDurationMinutes ?? 60;
  return 60;
}
export function suggestedEndTime(start: string, durationMinutes = 60) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) || !Number.isInteger(durationMinutes) || durationMinutes < 1) return '';
  const [hour, minute] = start.split(':').map(Number);
  const end = hour! * 60 + minute! + durationMinutes;
  return end < 1440 ? `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` : '';
}
export const trainingPeriodLabels = { WEEKDAY: '小训练', WEEKEND: '大训练', SPECIAL: '特殊训练', TASK: '任务' } as const;
export const trainingPeriods: TrainingPeriod[] = ['WEEKDAY', 'WEEKEND', 'SPECIAL'];
export const weekdayOptions = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' }, { value: 0, label: '周日' },
];
export const weekdayLabel = (day: number) => weekdayOptions.find((item) => item.value === day)?.label ?? '';
export function weekdayForDate(date: string) { return new Date(`${date}T00:00:00Z`).getUTCDay(); }
export function currentWeekRange(today: string, semester: { startsOn: string; endsOn: string }) {
  const startDate = today < semester.startsOn ? semester.startsOn : today > semester.endsOn ? semester.endsOn : today;
  const end = new Date(`${startDate}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + (7 - weekdayForDate(startDate)) % 7);
  return { startDate, endDate: end.toISOString().slice(0, 10) < semester.endsOn ? end.toISOString().slice(0, 10) : semester.endsOn };
}
export function selectTrainingPeriod(plan: WeekdayPlan, period: TrainingPeriod, defaults: TrainingDefaults, category?: TrainingMemberCategory | null) {
  if (!defaults.enabledPeriods.includes(period)) return;
  const schedule = trainingScheduleFor(defaults, category);
  plan.trainingPeriod = period;
  plan.scheduledTime = period === 'WEEKDAY' ? schedule.smallTime : period === 'WEEKEND' ? schedule.largeTime : '';
  plan.endTime = suggestedEndTime(plan.scheduledTime, trainingDurationMinutes(schedule, period));
}
export function defaultWeekdayPlan(defaults: TrainingDefaults, weekday: number, category?: TrainingMemberCategory | null): WeekdayPlan {
  const schedule = trainingScheduleFor(defaults, category);
  const plan: WeekdayPlan = { weekday, trainingPeriod: '', scheduledTime: '', endTime: '' };
  selectTrainingPeriod(plan, defaultTrainingPeriod(schedule, weekday), defaults, category);
  return plan;
}
export function defaultWeekdayPlans(defaults: TrainingDefaults, category?: TrainingMemberCategory | null): WeekdayPlan[] {
  return weekdayOptions.map(({ value }) => defaultWeekdayPlan(defaults, value, category));
}
