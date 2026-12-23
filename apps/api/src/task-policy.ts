import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { eligibleTrainingGroupMembers } from './competition-groups';
import type { DatabaseService } from './database.service';
import type { AttendanceStatus } from './scoring-policy';
import type { TrainingLeaveRule } from './training-policy';

export const TASK_SIZES = ['LARGE', 'SMALL'] as const;
export type TaskSize = typeof TASK_SIZES[number];
export const taskSizeLabels = { LARGE: '大任务', SMALL: '小任务' } as const;
export const TASK_ATTENDANCE_STATUSES: AttendanceStatus[] = ['PRESENT', 'TASK_LATE', 'EARLY_LEAVE', 'ABSENT', 'TASK_MISSED_DUE_TO_LATE'];
export interface TaskRule { version: string; points: number; exceptionPoints?: number }
export const defaultTaskRewards = () => ({ LARGE: 3, SMALL: 1 });

// Previously, an exception was always the opposite of the attendance score.
// New snapshots store both scores, including an explicitly configured zero.
export function taskExceptionPoints(rule: Pick<TaskRule, 'points' | 'exceptionPoints'>) {
  return rule.exceptionPoints ?? (-rule.points || 0);
}

export function taskRuleSnapshot(config: { taskRewards: Record<TaskSize, number>; taskExceptions?: Record<TaskSize, number> },
  version: string, size: TaskSize): TaskRule {
  const points = config.taskRewards[size];
  return { version, points, exceptionPoints: taskExceptionPoints({ points, exceptionPoints: config.taskExceptions?.[size] }) };
}

export function taskLeaveRule(rule: TaskRule): TrainingLeaveRule {
  // Leave snapshots use the historical penalty convention, even for task transfers.
  const taskPenalty = -taskExceptionPoints(rule) || 0;
  const penalty = { reserve: taskPenalty, other: taskPenalty };
  return { version: rule.version, taskPenalty, penalty, sickPenalty: { ...penalty } };
}

export function taskAttendancePoints(rule: TaskRule, status: AttendanceStatus) {
  if (!TASK_ATTENDANCE_STATUSES.includes(status)) throw new BadRequestException('任务考勤请选择正常出任务、迟到、早退或缺勤');
  return status === 'PRESENT' ? rule.points : taskExceptionPoints(rule);
}

export async function taskAudience(runner: Pick<DatabaseService, 'query'>, semesterId: string, sessionDate: string,
  taskSize: TaskSize | undefined, participantIds: string[] | undefined) {
  if (!taskSize || !TASK_SIZES.includes(taskSize)) throw new BadRequestException('请选择大任务或小任务');
  if (!participantIds?.length || participantIds.length > 500 || new Set(participantIds).size !== participantIds.length) {
    throw new BadRequestException('请勾选至少一名出任务人员，名单不能重复');
  }
  const members = await eligibleTrainingGroupMembers(runner, semesterId, participantIds, sessionDate, false);
  if (members.length !== participantIds.length) throw new BadRequestException('出任务名单存在停用、离队或不属于当前学期的队员，请重新选择');
  const audienceRevision = createHash('sha256').update(JSON.stringify({ semesterId, sessionDate, taskSize, members })).digest('hex');
  return { members, memberIds: members.map((item) => item.id), audienceRevision };
}
