export type TrainingPeriod = 'WEEKDAY' | 'WEEKEND' | 'SPECIAL';
export interface TrainingDefaults {
  smallTime: string; largeTime: string; location: string; weekdays: number[];
  enabledPeriods: TrainingPeriod[];
  specialLeavePenalty: { reserve: number; other: number };
}
export interface WeekdayPlan { weekday: number; trainingPeriod: TrainingPeriod | ''; scheduledTime: string; endTime: string }
export const validTimeRange = (start: string, end: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)
  && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) && end > start;
export function suggestedEndTime(start: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)) return '';
  const [hour, minute] = start.split(':').map(Number);
  return hour! < 23 ? `${String(hour! + 1).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : '';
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
export function selectTrainingPeriod(plan: WeekdayPlan, period: TrainingPeriod, defaults: TrainingDefaults) {
  if (!defaults.enabledPeriods.includes(period)) return;
  plan.trainingPeriod = period;
  plan.scheduledTime = period === 'WEEKDAY' ? defaults.smallTime : period === 'WEEKEND' ? defaults.largeTime : '';
  plan.endTime = suggestedEndTime(plan.scheduledTime);
}
export function defaultWeekdayPlans(defaults: TrainingDefaults): WeekdayPlan[] {
  return weekdayOptions.map(({ value }) => {
    const plan: WeekdayPlan = { weekday: value, trainingPeriod: '', scheduledTime: '', endTime: '' };
    selectTrainingPeriod(plan, value === 0 || value === 6 ? 'WEEKEND' : 'WEEKDAY', defaults);
    return plan;
  });
}
