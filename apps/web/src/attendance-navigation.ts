import type { TrainingMemberCategory } from './training-planner';

export type AttendanceSessionType = 'TRAINING' | 'TASK';

interface SessionKind { sessionType?: AttendanceSessionType; trainingPeriod?: string }

export function attendanceSessionType(session: SessionKind): AttendanceSessionType {
  return session.sessionType ?? (session.trainingPeriod === 'TASK' ? 'TASK' : 'TRAINING');
}

export function attendanceAudienceLabel(session: SessionKind & {
  targetGroupName?: string | null; targetSquadronName?: string | null; targetMemberCategory?: TrainingMemberCategory | null;
}) {
  if (attendanceSessionType(session) === 'TASK') return '出任务名单';
  const category = session.targetMemberCategory === 'RESERVE' ? '预备役' : session.targetMemberCategory === 'FORMAL' ? '正式役' : '';
  return [session.targetGroupName || session.targetSquadronName, category].filter(Boolean).join(' · ') || '全队';
}

export function attendanceRouteName(type: AttendanceSessionType) {
  return type === 'TASK' ? 'task-attendance' : 'training-attendance';
}

export function attendanceLocation(type: AttendanceSessionType, sessionId?: string) {
  return { name: attendanceRouteName(type), query: sessionId ? { sessionId } : {} };
}
