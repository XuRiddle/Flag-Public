import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { eligibleTrainingGroupMembers } from './competition-groups';
import type { DatabaseService } from './database.service';
import type { AttendanceStatus } from './scoring-policy';

export const TASK_SIZES = ['LARGE', 'SMALL'] as const;
export type TaskSize = typeof TASK_SIZES[number];
export const taskSizeLabels = { LARGE: '大任务', SMALL: '小任务' } as const;
export const TASK_ATTENDANCE_STATUSES: AttendanceStatus[] = ['PRESENT', 'TASK_LATE', 'EARLY_LEAVE', 'ABSENT', 'TASK_MISSED_DUE_TO_LATE'];
export interface TaskRule { version: string; points: number }
export const defaultTaskRewards = () => ({ LARGE: 3, SMALL: 1 });

export function taskAttendancePoints(rule: TaskRule, status: AttendanceStatus) {
  if (!TASK_ATTENDANCE_STATUSES.includes(status)) throw new BadRequestException('任务考勤请选择正常出任务、迟到、早退或缺勤');
  return status === 'PRESENT' ? rule.points : -rule.points || 0;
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
