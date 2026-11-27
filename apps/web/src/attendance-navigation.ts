export type AttendanceSessionType = 'TRAINING' | 'TASK';

interface SessionKind { sessionType?: AttendanceSessionType; trainingPeriod?: string }

export function attendanceSessionType(session: SessionKind): AttendanceSessionType {
  return session.sessionType ?? (session.trainingPeriod === 'TASK' ? 'TASK' : 'TRAINING');
}

export function attendanceAudienceLabel(session: SessionKind & { targetGroupName?: string | null; targetSquadronName?: string | null }) {
  return attendanceSessionType(session) === 'TASK' ? '出任务名单' : session.targetGroupName || session.targetSquadronName || '全队';
}

export function attendanceRouteName(type: AttendanceSessionType) {
  return type === 'TASK' ? 'task-attendance' : 'training-attendance';
}

export function attendanceLocation(type: AttendanceSessionType, sessionId?: string) {
  return { name: attendanceRouteName(type), query: sessionId ? { sessionId } : {} };
}
