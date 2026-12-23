import { trainingPeriodLabels, type TrainingMemberCategory } from './training-planner';

export interface ScheduledSession {
  id: string; name: string; sessionType: 'TRAINING' | 'TASK'; sessionDate: string; scheduledAt: string | null;
  endsAt: string | null;
  trainingPeriod: keyof typeof trainingPeriodLabels; taskSize: string | null; location: string | null; status: string;
  targetSquadronId: string | null; targetSquadronName: string | null; targetGroupId: string | null; targetGroupName: string | null;
  targetMemberCategory?: TrainingMemberCategory | null;
  createdByName: string | null; participantCount: number; isParticipant: boolean; myLeaveId: string | null;
  myLeaveStatus: string | null; canApplyForLeave: boolean; leaveUnavailableReason: string | null;
}
export interface ScheduleDetail extends ScheduledSession {
  participants: { id: string; displayName: string; memberType: string; isMe: boolean }[];
}
export const scheduleTime = (value: string | null) => value ? new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(value)) : '时间待定';
export function sessionTimeLabel(session: { scheduledAt?: string | null; endsAt?: string | null }, showUnknown = false) {
  if (!session.scheduledAt) return '时间待定';
  return scheduleTime(session.scheduledAt) + (session.endsAt ? `–${scheduleTime(session.endsAt)}` : showUnknown ? ' · 结束待定' : '');
}
export const scheduleType = (session: ScheduledSession) => session.sessionType === 'TASK' ? '任务' : trainingPeriodLabels[session.trainingPeriod];
export function filterSchedule(sessions: ScheduledSession[], filters: { from: string; to: string; type: string; mine: boolean; search: string }) {
  const search = filters.search.trim().toLocaleLowerCase();
  return sessions.filter((session) => (!filters.from || session.sessionDate >= filters.from)
    && (!filters.to || session.sessionDate <= filters.to) && (!filters.type || session.sessionType === filters.type)
    && (!filters.mine || session.isParticipant) && (!search || [session.name, session.location,
      session.targetSquadronName, session.targetGroupName].some((value) => value?.toLocaleLowerCase().includes(search))));
}
