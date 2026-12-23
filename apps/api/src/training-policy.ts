export const TRAINING_PERIODS = ['WEEKDAY', 'WEEKEND', 'SPECIAL'] as const;
export type TrainingPeriod = typeof TRAINING_PERIODS[number];
export const TRAINING_MEMBER_CATEGORIES = ['RESERVE', 'FORMAL'] as const;
export type TrainingMemberCategory = typeof TRAINING_MEMBER_CATEGORIES[number];
export interface LeavePenalty { reserve: number; other: number }
export interface TrainingScheduleDefaults {
  smallTime: string;
  largeTime: string;
  smallDurationMinutes?: number;
  largeDurationMinutes?: number;
  location: string;
  weekdays: number[];
  largeWeekdays?: number[];
}
export interface TrainingDefaults extends TrainingScheduleDefaults {
  enabledPeriods: TrainingPeriod[];
  specialLeavePenalty: LeavePenalty;
  byMemberCategory?: Partial<Record<TrainingMemberCategory, TrainingScheduleDefaults>>;
}
export interface TrainingLeaveRule { version: string; penalty: LeavePenalty; sickPenalty: LeavePenalty; taskPenalty?: number; presentPoints?: number }
export const trainingPeriodLabels: Record<TrainingPeriod | 'TASK', string> = {
  WEEKDAY: '小训练', WEEKEND: '大训练', SPECIAL: '特殊训练', TASK: '任务',
};
export function defaultTrainingInfo(): TrainingDefaults {
  return { smallTime: '21:15', largeTime: '18:30', smallDurationMinutes: 60, largeDurationMinutes: 180,
    location: '操场', weekdays: [3, 5, 0], enabledPeriods: ['WEEKDAY', 'WEEKEND'], specialLeavePenalty: { reserve: 0, other: 0 } };
}
export function trainingScheduleFor(defaults: TrainingDefaults, category?: TrainingMemberCategory | null): TrainingScheduleDefaults {
  return (category ? defaults.byMemberCategory?.[category] : undefined) ?? defaults;
}
export function defaultTrainingPeriod(schedule: TrainingScheduleDefaults, weekday: number): 'WEEKDAY' | 'WEEKEND' {
  // Legacy schedules only stored the days. An explicit empty list means all small sessions.
  const large = schedule.largeWeekdays?.includes(weekday) ?? (weekday === 0 || weekday === 6);
  return large ? 'WEEKEND' : 'WEEKDAY';
}

export function retainTrainingPeriods(schedule: TrainingScheduleDefaults, previous?: TrainingScheduleDefaults) {
  if (schedule.largeWeekdays === undefined && previous?.largeWeekdays !== undefined) {
    schedule.largeWeekdays = previous.largeWeekdays.filter(day => schedule.weekdays.includes(day));
  }
  for (const key of durationKeys) {
    if (schedule[key] === undefined && previous?.[key] !== undefined) {
      schedule[key] = validateDuration(schedule, key, previous[key]);
    }
  }
}
export function trainingMemberMatchesCategory(memberType: string, category?: TrainingMemberCategory | null) {
  if (category === 'RESERVE') return memberType === 'reserve_first' || memberType === 'reserve_second';
  if (category === 'FORMAL') return memberType === 'formal';
  return true;
}
export function validTrainingDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const validTrainingTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const scheduleKeys = ['smallTime', 'largeTime', 'location', 'weekdays'];
const durationKeys = ['smallDurationMinutes', 'largeDurationMinutes'] as const;
const optionalScheduleKeys: string[] = ['largeWeekdays', ...durationKeys];
function validateDuration(schedule: TrainingScheduleDefaults, key: typeof durationKeys[number], value: unknown) {
  const small = key === 'smallDurationMinutes';
  const label = small ? '小训练' : '大训练';
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value >= 1440) {
    throw new Error(`${label}时长须为 1 至 1439 的整数分钟`);
  }
  const [hour, minute] = (small ? schedule.smallTime : schedule.largeTime).split(':').map(Number);
  if (hour * 60 + minute + value >= 1440) throw new Error(`${label}结束时间必须在训练当天，请调整集合时间或时长`);
  return value;
}
function validateTrainingSchedule(v: Record<string, unknown>): TrainingScheduleDefaults {
  if (typeof v.smallTime !== 'string' || !validTrainingTime(v.smallTime) || typeof v.largeTime !== 'string' || !validTrainingTime(v.largeTime)) throw new Error('默认集合时间必须为有效的时:分');
  if (typeof v.location !== 'string' || !v.location.trim() || v.location.trim().length > 120) throw new Error('默认集合地点须为 1 至 120 个字符');
  if (!Array.isArray(v.weekdays) || !v.weekdays.length || v.weekdays.length > 7 || new Set(v.weekdays).size !== v.weekdays.length || v.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('请选择不重复的默认训练星期');
  const schedule: TrainingScheduleDefaults = {
    smallTime: v.smallTime, largeTime: v.largeTime, location: v.location.trim(), weekdays: [...v.weekdays],
  };
  for (const key of durationKeys) {
    if (Object.hasOwn(v, key)) schedule[key] = validateDuration(schedule, key, v[key]);
  }
  if (Object.hasOwn(v, 'largeWeekdays')) {
    const large = v.largeWeekdays;
    if (!Array.isArray(large) || new Set(large).size !== large.length || large.some(day => !schedule.weekdays.includes(day))) {
      throw new Error('大训练日必须属于已选择的训练星期，且不能重复');
    }
    schedule.largeWeekdays = [...large];
  }
  return schedule;
}

export function validateTrainingDefaults(input: unknown, allowSigned = false): TrainingDefaults {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('训练默认信息格式不正确');
  const v = input as Record<string, unknown>;
  const keys = [...scheduleKeys, 'enabledPeriods', 'specialLeavePenalty'];
  if (keys.some((key) => !Object.hasOwn(v, key)) || Object.keys(v).some((key) => key !== 'byMemberCategory' && !optionalScheduleKeys.includes(key) && !keys.includes(key))) {
    throw new Error('训练默认信息字段不完整或包含未知字段');
  }
  const schedule = validateTrainingSchedule(v);
  let byMemberCategory: TrainingDefaults['byMemberCategory'];
  if (Object.hasOwn(v, 'byMemberCategory')) {
    const categories = v.byMemberCategory;
    if (!categories || typeof categories !== 'object' || Array.isArray(categories)
      || Object.keys(categories).some((key) => !TRAINING_MEMBER_CATEGORIES.includes(key as TrainingMemberCategory))) {
      throw new Error('独立训练默认信息只支持预备役和正式役');
    }
    byMemberCategory = {};
    for (const [category, profile] of Object.entries(categories)) {
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)
        || Object.keys(profile).some(key => !optionalScheduleKeys.includes(key) && !scheduleKeys.includes(key))
        || scheduleKeys.some((key) => !Object.hasOwn(profile, key))) {
        throw new Error('独立训练默认信息须包含小训练时间、大训练时间、集合地点和训练星期');
      }
      byMemberCategory[category as TrainingMemberCategory] = validateTrainingSchedule(profile as Record<string, unknown>);
    }
  }
  if (!Array.isArray(v.enabledPeriods) || new Set(v.enabledPeriods).size !== v.enabledPeriods.length || v.enabledPeriods.some((period) => !TRAINING_PERIODS.includes(period))) throw new Error('启用的训练类型无效或重复');
  let specialLeavePenalty: LeavePenalty;
  {
    const p = v.specialLeavePenalty as Record<string, unknown>;
    if (!p || typeof p !== 'object' || Object.keys(p).length !== 2 || !['reserve', 'other'].every((key) => {
      const points = p[key];
      return typeof points === 'number' && Number.isFinite(points) && points >= (allowSigned ? -1000 : 0)
        && points <= 1000 && Number(points.toFixed(2)) === points;
    })) throw new Error('特殊训练请假分值超出范围或格式有误，最多两位小数');
    specialLeavePenalty = { reserve: p.reserve as number, other: p.other as number };
  }
  return { ...schedule, enabledPeriods: [...v.enabledPeriods], specialLeavePenalty, ...(byMemberCategory ? { byMemberCategory } : {}) };
}
