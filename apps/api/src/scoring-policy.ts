import type { MemberType } from './types';

export type AttendanceStatus =
  | 'PRESENT'
  | 'LEAVE_APPROVED'
  | 'LEAVE_PERSONAL'
  | 'LEAVE_SICK'
  | 'EXPLAINED_LATE'
  | 'UNEXCUSED_LATE'
  | 'ABSENT'
  | 'EARLY_LEAVE'
  | 'TASK_LATE'
  | 'TASK_MISSED_DUE_TO_LATE';

export type ManualScoreEventType =
  | 'NATIONAL_COMPETITION'
  | 'MUNICIPAL_COMPETITION'
  | 'MINISTRY_TASK'
  | 'UNIVERSITY_FLAG_TASK'
  | 'UNIVERSITY_SUPPORT'
  | 'COLLEGE_FLAG_TASK'
  | 'COLLEGE_SUPPORT'
  | 'MANUAL_ADJUSTMENT';

export type AchievementLevel = 'FIRST' | 'SECOND' | 'THIRD' | 'PARTICIPATION';
export type ManualScores = Record<Exclude<ManualScoreEventType, 'MANUAL_ADJUSTMENT'>, { reserve: number; other: number }>;

export const CURRENT_POLICY_VERSION = '2025-10-30';

export const attendanceLabels: Record<AttendanceStatus, string> = {
  PRESENT: '正常出勤',
  LEAVE_APPROVED: '已批准请假',
  LEAVE_PERSONAL: '事假（人工登记）',
  LEAVE_SICK: '病假（人工登记）',
  EXPLAINED_LATE: '说明情况后迟到',
  UNEXCUSED_LATE: '无故迟到',
  ABSENT: '旷训',
  EARLY_LEAVE: '早退（人工复核）',
  TASK_LATE: '任务迟到',
  TASK_MISSED_DUE_TO_LATE: '因迟到缺席任务',
};

export const manualEventLabels: Record<ManualScoreEventType, string> = {
  NATIONAL_COMPETITION: '参加国赛',
  MUNICIPAL_COMPETITION: '参加市赛',
  MINISTRY_TASK: '国家部委相关任务',
  UNIVERSITY_FLAG_TASK: '校级升旗任务',
  UNIVERSITY_SUPPORT: '校级保障任务',
  COLLEGE_FLAG_TASK: '院级升旗任务',
  COLLEGE_SUPPORT: '院级保障任务',
  MANUAL_ADJUSTMENT: '骨干团人工调整',
};

export const achievementFactors: Record<AchievementLevel, number> = {
  FIRST: 1,
  SECOND: 0.8,
  THIRD: 0.6,
  PARTICIPATION: 0.5,
};

export function defaultManualScores(): ManualScores {
  return {
    NATIONAL_COMPETITION: { reserve: 40, other: 40 },
    MUNICIPAL_COMPETITION: { reserve: 30, other: 25 },
    MINISTRY_TASK: { reserve: 15, other: 15 },
    UNIVERSITY_FLAG_TASK: { reserve: 8, other: 8 },
    UNIVERSITY_SUPPORT: { reserve: 4, other: 4 },
    COLLEGE_FLAG_TASK: { reserve: 6, other: 6 },
    COLLEGE_SUPPORT: { reserve: 3, other: 3 },
  };
}

function isReserve(memberType: MemberType) {
  return memberType === 'reserve_first' || memberType === 'reserve_second';
}

export function coefficientFor(memberType: MemberType) {
  return {
    reserve_first: 1,
    reserve_second: 1.1,
    formal: 1.5,
    retained: 1,
    retired: 0.5,
  }[memberType];
}

export function attendancePoints(memberType: MemberType, status: AttendanceStatus) {
  const reserve = isReserve(memberType);
  const matrix: Record<AttendanceStatus, [number, number]> = {
    PRESENT: [0, 0],
    LEAVE_APPROVED: [0, 0],
    LEAVE_PERSONAL: [-4, -3],
    LEAVE_SICK: [0, 0],
    EXPLAINED_LATE: [-2, -1.5],
    UNEXCUSED_LATE: [-6, -3],
    ABSENT: [-10, -6],
    // 现行方案未明确早退分值，因此只登记状态，由负责人另行人工调整。
    EARLY_LEAVE: [0, 0],
    TASK_LATE: [-4, -3],
    TASK_MISSED_DUE_TO_LATE: [-10, -6],
  };
  return matrix[status][reserve ? 0 : 1];
}

export function leavePoints(
  memberType: MemberType,
  period: 'WEEKDAY' | 'WEEKEND',
  leaveType?: string,
) {
  if (leaveType === 'SICK') return 0;
  if (isReserve(memberType)) return period === 'WEEKEND' ? -6 : -4;
  return -3;
}

export function manualEventPoints(
  memberType: MemberType,
  eventType: ManualScoreEventType,
  achievementLevel?: AchievementLevel,
  customPoints?: number,
  policy?: { manualScores: ManualScores; achievementFactors: Record<AchievementLevel, number> },
) {
  if (eventType === 'MANUAL_ADJUSTMENT') return Number(customPoints ?? 0);
  const scores = policy?.manualScores ?? defaultManualScores();
  const points = scores[eventType][isReserve(memberType) ? 'reserve' : 'other'];
  if (!eventType.includes('COMPETITION')) return points;
  const factor = (policy?.achievementFactors ?? achievementFactors)[achievementLevel ?? 'PARTICIPATION'];
  // Work in hundredths of a point and ten-thousandths of a multiplier so ties
  // round symmetrically for positive and negative competition scores.
  const product = Math.round(Math.abs(points) * 100) * Math.round(factor * 10_000);
  return Math.sign(points) * Math.round(product / 10_000) / 100 || 0;
}

export function volunteerHours(memberType: MemberType, baseHours: number, score: number) {
  if (memberType === 'retained') return Math.round(baseHours);
  if (memberType === 'retired') return Math.round(baseHours * 0.5);
  return Math.min(baseHours, Math.round(baseHours * (Math.max(score, 0) / 100) * coefficientFor(memberType)));
}
