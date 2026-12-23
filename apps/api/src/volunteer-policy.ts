import { achievementFactors, defaultManualScores, type AttendanceStatus, type ManualScores } from './scoring-policy';
import type { MemberType } from './types';
import { defaultTaskRewards, type TaskSize } from './task-policy';
import { defaultTrainingInfo, validateTrainingDefaults, type TrainingDefaults, type TrainingLeaveRule, type TrainingPeriod } from './training-policy';

export const COLLEGES = ['第一书院', '第二书院', '第三书院', '第四书院', '第五书院', '第六书院'] as const;
export type College = typeof COLLEGES[number];
export const DEDUCTION_REASONS = { TRAINING_LATE: '训练迟到', ABSENT: '旷训', TASK_LATE: '任务迟到', OTHER: '其他' } as const;
export type DeductionReason = keyof typeof DEDUCTION_REASONS;
export const PENALTY_KEYS = ['EXPLAINED_LATE', 'UNEXCUSED_LATE', 'ABSENT', 'EARLY_LEAVE', 'TASK_LATE', 'TASK_MISSED_DUE_TO_LATE', 'WEEKDAY_LEAVE', 'WEEKEND_LEAVE', 'SICK_LEAVE'] as const;
export type PenaltyKey = typeof PENALTY_KEYS[number];
export interface VolunteerPolicy {
  trainingDefaults: TrainingDefaults;
  taskRewards: Record<TaskSize, number>;
  taskExceptions?: Record<TaskSize, number>;
  normalTrainingScores: Record<'WEEKDAY' | 'WEEKEND', number>;
  manualScores: ManualScores;
  achievementFactors: typeof achievementFactors;
  specialTrainingReward: number | null;
  baseScore: number;
  fullHours: number;
  decimals: number;
  capAtFullHours: boolean;
  coefficients: Record<MemberType, number>;
  fixedHours: { retained: boolean; retired: boolean };
  penalties: Record<PenaltyKey, { reserve: number; other: number }>;
  colleges: Record<College, { fullHours: number | null; multiplier: number }>;
}

export function defaultVolunteerPolicy(fullHours = 20): VolunteerPolicy {
  return {
    trainingDefaults: defaultTrainingInfo(),
    taskRewards: defaultTaskRewards(),
    normalTrainingScores: { WEEKDAY: 0, WEEKEND: 0 },
    manualScores: defaultManualScores(),
    achievementFactors: { ...achievementFactors },
    specialTrainingReward: null,
    baseScore: 100, fullHours, decimals: 0, capAtFullHours: true,
    coefficients: { reserve_first: 1, reserve_second: 1.1, formal: 1.5, retained: 1, retired: 0.5 },
    fixedHours: { retained: true, retired: true },
    penalties: {
      EXPLAINED_LATE: { reserve: 2, other: 1.5 }, UNEXCUSED_LATE: { reserve: 6, other: 3 },
      ABSENT: { reserve: 10, other: 6 }, EARLY_LEAVE: { reserve: 0, other: 0 },
      TASK_LATE: { reserve: 4, other: 3 }, TASK_MISSED_DUE_TO_LATE: { reserve: 10, other: 6 },
      WEEKDAY_LEAVE: { reserve: 4, other: 3 }, WEEKEND_LEAVE: { reserve: 6, other: 3 },
      SICK_LEAVE: { reserve: 0, other: 0 },
    },
    colleges: Object.fromEntries(COLLEGES.map((name) => [name, { fullHours: null, multiplier: 1 }])) as VolunteerPolicy['colleges'],
  };
}

// 白名单重建，拒绝字符串数字、空值、非有限数及多余字段，不把客户端对象直接作为制度保存。
export function validateVolunteerPolicy(value: unknown): VolunteerPolicy {
  const record = (v: unknown, keys: readonly string[], label: string): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== keys.length || keys.some((key) => !Object.hasOwn(v, key))) throw new Error(`${label}字段不完整或包含未知字段`);
    return v as Record<string, unknown>;
  };
  const number = (v: unknown, min: number, max: number, label: string, decimals = 2) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || Number(v.toFixed(decimals)) !== v) throw new Error(`${label}必须是 ${min} 至 ${max} 的数字，最多 ${decimals} 位小数`);
    return v;
  };
  const bool = (v: unknown, label: string) => { if (typeof v !== 'boolean') throw new Error(`${label}必须为是或否`); return v; };
  const defaults = defaultVolunteerPolicy();
  const expanded = value && typeof value === 'object' && !Array.isArray(value)
    ? { trainingDefaults: defaults.trainingDefaults, taskRewards: defaults.taskRewards, specialTrainingReward: null,
      normalTrainingScores: defaults.normalTrainingScores, manualScores: defaults.manualScores, achievementFactors: defaults.achievementFactors, ...value } : value;
  const hasExceptions = expanded != null && Object.hasOwn(expanded, 'taskExceptions');
  const v = record(expanded, [...Object.keys(defaults), ...(hasExceptions ? ['taskExceptions'] : [])], '配置');
  const coeff = record(v.coefficients, Object.keys(defaults.coefficients), '身份系数');
  const score = (value: unknown, label: string) => number(value, -1000, 1000, label);
  const taskScores = (value: unknown, label: string) => {
    const row = record(value, ['LARGE', 'SMALL'], label);
    return { LARGE: score(row.LARGE, '大任务' + label), SMALL: score(row.SMALL, '小任务' + label) };
  };
  const pair = (value: unknown) => {
    const row = record(value, ['reserve','other'], '分值');
    return { reserve: score(row.reserve, '预备役分值'), other: score(row.other, '其他身份分值') };
  };
  const normal = record(v.normalTrainingScores, ['WEEKDAY','WEEKEND'], '训练出勤分值');
  const manual = record(v.manualScores, Object.keys(defaults.manualScores), '手工事项分值');
  const factors = record(v.achievementFactors, Object.keys(achievementFactors), '竞赛等级系数');
  const fixed = record(v.fixedHours, ['retained', 'retired'], '固定时长');
  const penalties = record(v.penalties, PENALTY_KEYS, '计分事项');
  const colleges = record(v.colleges, COLLEGES, '书院');
  return {
    trainingDefaults: validateTrainingDefaults(v.trainingDefaults, true),
    taskRewards: taskScores(v.taskRewards, '正常出勤分值'),
    ...(hasExceptions ? { taskExceptions: taskScores(v.taskExceptions, '异常分值') } : {}),
    normalTrainingScores: { WEEKDAY: score(normal.WEEKDAY, '小训练出勤分值'), WEEKEND: score(normal.WEEKEND, '大训练出勤分值') },
    specialTrainingReward: v.specialTrainingReward === null ? null : score(v.specialTrainingReward, '特殊训练出勤分值'),
    manualScores: Object.fromEntries(Object.entries(manual).map(([key, val]) => [key, pair(val)])) as ManualScores,
    achievementFactors: Object.fromEntries(Object.entries(factors).map(([key, val]) => [key, number(val, 0, 10, '竞赛等级系数', 4)])) as typeof achievementFactors,
    baseScore: number(v.baseScore, 1, 10000, '基础满分'), fullHours: number(v.fullHours, 0, 500, '全队满时长'),
    decimals: number(v.decimals, 0, 2, '时长小数位', 0), capAtFullHours: bool(v.capAtFullHours, '时长封顶'),
    coefficients: Object.fromEntries(Object.entries(coeff).map(([key, val]) => [key, number(val, 0, 10, '身份系数', 4)])) as VolunteerPolicy['coefficients'],
    fixedHours: { retained: bool(fixed.retained, '留队固定时长'), retired: bool(fixed.retired, '退队固定时长') },
    penalties: Object.fromEntries(PENALTY_KEYS.map(key => [key, pair(penalties[key])])) as VolunteerPolicy['penalties'],
    colleges: Object.fromEntries(COLLEGES.map((key) => {
      const c = record(colleges[key], ['fullHours', 'multiplier'], key);
      return [key, { fullHours: c.fullHours === null ? null : number(c.fullHours, 0, 500, `${key}满时长`), multiplier: number(c.multiplier, 0, 10, `${key}系数`, 4) }];
    })) as VolunteerPolicy['colleges'],
  };
}

export const roundScore = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
export function calculateVolunteer(policy: VolunteerPolicy, memberType: MemberType, college: string | null | undefined, delta: number) {
  const collegePolicy = policy.colleges[college as College];
  const baseHours = collegePolicy?.fullHours ?? policy.fullHours;
  const collegeMultiplier = collegePolicy?.multiplier ?? 1;
  const identityCoefficient = policy.coefficients[memberType];
  const coefficient = Math.round(identityCoefficient * collegeMultiplier * 100000000) / 100000000;
  const score = Math.max(0, roundScore(policy.baseScore + delta));
  const fixed = (memberType === 'retained' || memberType === 'retired') && policy.fixedHours[memberType];
  const raw = baseHours * coefficient * (fixed ? 1 : score / policy.baseScore);
  const rounded = Math.round((raw + Number.EPSILON) * 10 ** policy.decimals) / 10 ** policy.decimals;
  return { score, baseScore: policy.baseScore, baseHours, coefficient, collegeMultiplier, identityCoefficient,
    volunteerHours: policy.capAtFullHours ? Math.min(baseHours, rounded) : rounded,
    fixedHours: Boolean(fixed), decimals: policy.decimals, capAtFullHours: policy.capAtFullHours };
}

export function policyPenalty(policy: VolunteerPolicy, memberType: MemberType, key: PenaltyKey) {
  const value = policy.penalties[key][memberType.startsWith('reserve_') ? 'reserve' : 'other'];
  return value === 0 ? 0 : -value;
}
export function policyAttendancePoints(policy: VolunteerPolicy, memberType: MemberType, status: AttendanceStatus) {
  if (status === 'LEAVE_PERSONAL') return policyLeavePoints(policy, memberType, 'WEEKDAY', 'PERSONAL');
  if (status === 'LEAVE_SICK') return policyLeavePoints(policy, memberType, 'WEEKDAY', 'SICK');
  return status === 'PRESENT' || status === 'LEAVE_APPROVED' ? 0 : policyPenalty(policy, memberType, status);
}
export function policyLeavePoints(policy: VolunteerPolicy, memberType: MemberType, period: string, leaveType?: string) {
  if (period === 'SPECIAL' && leaveType !== 'SICK') {
    const penalty = policy.trainingDefaults.specialLeavePenalty;
    if (!penalty) throw new Error('特殊训练请假扣分尚未配置');
    return -penalty[memberType.startsWith('reserve_') ? 'reserve' : 'other'] || 0;
  }
  return policyPenalty(policy, memberType, leaveType === 'SICK' ? 'SICK_LEAVE' : period === 'WEEKEND' ? 'WEEKEND_LEAVE' : 'WEEKDAY_LEAVE');
}

export function trainingLeaveRule(policy: VolunteerPolicy, version: string, period: TrainingPeriod): TrainingLeaveRule {
  const penalty = period === 'SPECIAL' ? policy.trainingDefaults.specialLeavePenalty
    : policy.penalties[period === 'WEEKEND' ? 'WEEKEND_LEAVE' : 'WEEKDAY_LEAVE'];
  if (!penalty) throw new Error('请先由管理员配置特殊训练请假扣分');
  return { version, penalty: { ...penalty }, sickPenalty: { ...policy.penalties.SICK_LEAVE },
    presentPoints: period === 'SPECIAL' ? policy.specialTrainingReward ?? 0 : policy.normalTrainingScores[period] };
}

export function snapshotLeavePoints(rule: TrainingLeaveRule, memberType: MemberType, leaveType: string) {
  if (rule.taskPenalty !== undefined) return -rule.taskPenalty || 0;
  return -(leaveType === 'SICK' ? rule.sickPenalty : rule.penalty)[memberType.startsWith('reserve_') ? 'reserve' : 'other'] || 0;
}
