import { taskSizeLabels } from './task-planner';
import { trainingPeriodLabels } from './training-planner';
import type { MemberType } from './types';

export const trainingTypes = {
  WEEKDAY: trainingPeriodLabels.WEEKDAY, WEEKEND: trainingPeriodLabels.WEEKEND,
  SPECIAL: trainingPeriodLabels.SPECIAL, COMPETITION: '备赛训练',
};
export const taskTypes = { ...taskSizeLabels, UNSIZED: '旧任务' };
export type TrainingType = keyof typeof trainingTypes;
export type TaskType = keyof typeof taskTypes;
export type AssignmentView = 'TASK' | 'TRAINING' | 'SUMMARY';

export const attendanceBadges = {
  PRESENT: { label: '出勤', detail: '正常出勤', tone: 'present' },
  EXPLAINED_LATE: { label: '迟到', detail: '说明情况后迟到', tone: 'late' },
  UNEXCUSED_LATE: { label: '迟到', detail: '无故迟到', tone: 'late' },
  EARLY_LEAVE: { label: '早退', detail: '早退', tone: 'late' },
  TASK_LATE: { label: '迟到', detail: '任务迟到', tone: 'late' },
  LEAVE_APPROVED: { label: '请假', detail: '已批准请假', tone: 'leave' },
  LEAVE_PERSONAL: { label: '请假', detail: '事假', tone: 'leave' },
  LEAVE_SICK: { label: '请假', detail: '病假', tone: 'leave' },
  ABSENT: { label: '缺勤', detail: '缺勤', tone: 'absent' },
  TASK_MISSED_DUE_TO_LATE: { label: '缺勤', detail: '因迟到缺席任务', tone: 'absent' },
  PENDING: { label: '待出', detail: '已进任务名单，场次尚未开始', tone: 'pending' },
  ASSIGNED: { label: '未登记', detail: '已进任务名单，暂无考勤记录', tone: 'assigned' },
} as const;

export type AssignmentSession = {
  id: string;
  name: string;
  date: string;
  time: string | null;
  pending: boolean;
  attendance: Partial<Record<string, keyof typeof attendanceBadges>>;
} & ({ kind: 'TASK'; category: TaskType } | { kind: 'TRAINING'; category: TrainingType });

interface TrainingCounts {
  recorded: number;
  attended: number;
  leave: number;
  absent: number;
}
interface TaskCounts {
  assigned: number;
  pending: number;
  recorded: number;
  attended: number;
  lastAssignedOn: string | null;
}
export interface AssignmentMember {
  id: string;
  displayName: string;
  username: string;
  memberType: MemberType;
  orgUnit: string | null;
  taskCandidate: boolean;
  training: Partial<Record<TrainingType, TrainingCounts>>;
  task: Partial<Record<TaskType, TaskCounts>>;
}

export function summarizeAssignment(member: AssignmentMember, trainingType: TrainingType | '', taskType: TaskType | '') {
  const training: TrainingCounts = { recorded: 0, attended: 0, leave: 0, absent: 0 };
  const trainings = trainingType ? [member.training[trainingType]] : Object.values(member.training);
  for (const counts of trainings) {
    if (!counts) continue;
    training.recorded += counts.recorded;
    training.attended += counts.attended;
    training.leave += counts.leave;
    training.absent += counts.absent;
  }

  const task: TaskCounts = { assigned: 0, pending: 0, recorded: 0, attended: 0, lastAssignedOn: null };
  const tasks = taskType ? [member.task[taskType]] : Object.values(member.task);
  for (const counts of tasks) {
    if (!counts) continue;
    task.assigned += counts.assigned;
    task.pending += counts.pending;
    task.recorded += counts.recorded;
    task.attended += counts.attended;
    if (counts.lastAssignedOn && (!task.lastAssignedOn || counts.lastAssignedOn > task.lastAssignedOn)) {
      task.lastAssignedOn = counts.lastAssignedOn;
    }
  }

  return {
    ...member, training, task,
    trainingRate: training.recorded ? training.attended / training.recorded : null,
    total: task.attended + task.pending,
  };
}

export type AssignmentSummary = ReturnType<typeof summarizeAssignment>;
