export const TRAINING_PERIODS = ['WEEKDAY', 'WEEKEND', 'SPECIAL'] as const;
export type TrainingPeriod = typeof TRAINING_PERIODS[number];
export interface LeavePenalty { reserve: number; other: number }
export interface TrainingDefaults {
  smallTime: string;
  largeTime: string;
  location: string;
  weekdays: number[];
  enabledPeriods: TrainingPeriod[];
  specialLeavePenalty: LeavePenalty;
}
export interface TrainingLeaveRule { version: string; penalty: LeavePenalty; sickPenalty: LeavePenalty; taskPenalty?: number }
export const trainingPeriodLabels: Record<TrainingPeriod | 'TASK', string> = {
  WEEKDAY: '小训练', WEEKEND: '大训练', SPECIAL: '特殊训练', TASK: '任务',
};
export function defaultTrainingInfo(): TrainingDefaults {
  return { smallTime: '21:15', largeTime: '18:30', location: '操场', weekdays: [3, 5, 0], enabledPeriods: ['WEEKDAY', 'WEEKEND'], specialLeavePenalty: { reserve: 0, other: 0 } };
}
export function validTrainingDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const validTrainingTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
export function validateTrainingDefaults(input: unknown): TrainingDefaults {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('训练默认信息格式不正确');
  const v = input as Record<string, unknown>;
  const keys = Object.keys(defaultTrainingInfo());
  if (Object.keys(v).length !== keys.length || keys.some((key) => !Object.hasOwn(v, key))) throw new Error('训练默认信息字段不完整或包含未知字段');
  if (typeof v.smallTime !== 'string' || !validTrainingTime(v.smallTime) || typeof v.largeTime !== 'string' || !validTrainingTime(v.largeTime)) throw new Error('默认集合时间必须为有效的时:分');
  if (typeof v.location !== 'string' || !v.location.trim() || v.location.trim().length > 120) throw new Error('默认集合地点须为 1 至 120 个字符');
  if (!Array.isArray(v.weekdays) || !v.weekdays.length || v.weekdays.length > 7 || new Set(v.weekdays).size !== v.weekdays.length || v.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('请选择不重复的默认训练星期');
  if (!Array.isArray(v.enabledPeriods) || new Set(v.enabledPeriods).size !== v.enabledPeriods.length || v.enabledPeriods.some((period) => !TRAINING_PERIODS.includes(period))) throw new Error('启用的训练类型无效或重复');
  let specialLeavePenalty: LeavePenalty;
  {
    const p = v.specialLeavePenalty as Record<string, unknown>;
    if (!p || typeof p !== 'object' || Object.keys(p).length !== 2 || !['reserve', 'other'].every((key) => typeof p[key] === 'number' && Number.isFinite(p[key]) && p[key] >= 0 && p[key] <= 1000 && Math.abs(p[key] * 100 - Math.round(p[key] * 100)) < 0.000001)) throw new Error('特殊训练请假扣分须填写 0 至 1000 的数字，最多两位小数');
    specialLeavePenalty = { reserve: p.reserve as number, other: p.other as number };
  }
  return { smallTime: v.smallTime, largeTime: v.largeTime, location: v.location.trim(), weekdays: [...v.weekdays], enabledPeriods: [...v.enabledPeriods], specialLeavePenalty };
}
