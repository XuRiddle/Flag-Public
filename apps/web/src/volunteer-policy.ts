import type { TrainingDefaults } from './training-planner';
export interface VolunteerPolicy {
  trainingDefaults: TrainingDefaults;
  taskRewards: { LARGE: number; SMALL: number };
  specialTrainingReward: number | null;
  baseScore: number; fullHours: number; decimals: number; capAtFullHours: boolean;
  coefficients: Record<string, number>; fixedHours: { retained: boolean; retired: boolean };
  penalties: Record<string, { reserve: number; other: number }>;
  colleges: Record<string, { fullHours: number | null; multiplier: number }>;
}
export const identityLabels: Record<string,string> = {
  reserve_first:'预备役 · 入队第一学期',reserve_second:'预备役 · 入队第二学期',formal:'正式役',retained:'留队',retired:'已退队（历史身份）',
};
export const penaltyLabels: Record<string,string> = {
  UNEXCUSED_LATE:'训练迟到（无故迟到）',EXPLAINED_LATE:'说明情况后迟到',ABSENT:'旷训',TASK_LATE:'任务迟到',
  TASK_MISSED_DUE_TO_LATE:'因迟到缺席任务',EARLY_LEAVE:'早退',WEEKDAY_LEAVE:'小训练请假（非病假）',WEEKEND_LEAVE:'大训练请假（非病假）',SICK_LEAVE:'病假',
};
