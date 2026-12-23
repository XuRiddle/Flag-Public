import type { TrainingDefaults } from './training-planner';
export interface VolunteerPolicy {
  trainingDefaults: TrainingDefaults;
  taskRewards: { LARGE: number; SMALL: number };
  taskExceptions?: { LARGE: number; SMALL: number };
  normalTrainingScores?: { WEEKDAY: number; WEEKEND: number };
  manualScores?: Record<string, ScorePair>;
  achievementFactors?: Record<string, number>;
  specialTrainingReward: number | null;
  baseScore: number; fullHours: number; decimals: number; capAtFullHours: boolean;
  coefficients: Record<string, number>; fixedHours: { retained: boolean; retired: boolean };
  penalties: Record<string, { reserve: number; other: number }>;
  colleges: Record<string, { fullHours: number | null; multiplier: number }>;
}
export type ScorePair = { reserve: number; other: number };
export const manualScoreLabels: Record<string, string> = {
  NATIONAL_COMPETITION: '参加国赛', MUNICIPAL_COMPETITION: '参加市赛', MINISTRY_TASK: '国家部委相关任务',
  UNIVERSITY_FLAG_TASK: '校级升旗任务', UNIVERSITY_SUPPORT: '校级保障任务',
  COLLEGE_FLAG_TASK: '院级升旗任务', COLLEGE_SUPPORT: '院级保障任务',
};
export const achievementLabels: Record<string, string> = {
  FIRST: '一等奖 / 最高分', SECOND: '二等奖', THIRD: '三等奖', PARTICIPATION: '参与未获奖',
};
export const leaveLabels: Record<string, string> = {
  WEEKDAY_LEAVE: '小训练请假', WEEKEND_LEAVE: '大训练请假', SPECIAL_LEAVE: '特殊训练请假', SICK_LEAVE: '病假',
};
export const identityLabels: Record<string,string> = {
  reserve_first:'预备役 · 入队第一学期',reserve_second:'预备役 · 入队第二学期',formal:'正式役',retained:'留队',retired:'已退队（历史身份）',
};
export const penaltyLabels: Record<string,string> = {
  UNEXCUSED_LATE:'训练迟到（无故迟到）',EXPLAINED_LATE:'说明情况后迟到',ABSENT:'旷训',TASK_LATE:'任务迟到',
  TASK_MISSED_DUE_TO_LATE:'因迟到缺席任务',EARLY_LEAVE:'早退',WEEKDAY_LEAVE:'小训练请假（非病假）',WEEKEND_LEAVE:'大训练请假（非病假）',SICK_LEAVE:'病假',
};
