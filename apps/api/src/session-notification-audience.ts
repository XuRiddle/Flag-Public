import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DatabaseService } from './database.service';
import type { NotificationMember } from './notification-audience';
import { usableEmail } from './notification-policy';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import { trainingPeriodLabels, type TrainingPeriod } from './training-policy';
import { taskSizeLabels, type TaskSize } from './task-policy';
import type { AuthUser } from './types';

export interface SessionReminderSummary {
  sessionId: string; name: string; sessionType: 'TRAINING' | 'TASK'; sessionDate: string;
  scheduledTime: string | null; location: string; totalParticipants: number;
  approvedLeaveCount: number; recordedLeaveCount: number; missingEmailCount: number; recipientCount: number;
}

export async function resolveSessionReminder(db: Pick<DatabaseService, 'query'>, actor: AuthUser,
  semesterId: string, members: NotificationMember[], id: string) {
  // Publication and session reminders share the same capability, including overrides.
  if (actor.role === 'observer' || !actor.capabilities.includes('attendance.manage')) {
    throw new ForbiddenException('只有有权发布训练和任务的人员可以发送场次邮件提醒');
  }
  const session = (await db.query<{
    id: string; semesterId: string; name: string; sessionType: 'TRAINING' | 'TASK'; sessionDate: string;
    trainingPeriod: TrainingPeriod | 'TASK'; taskSize: TaskSize | null; taskNotes: string;
    scheduledTime: string | null; location: string; status: string; finalizedAt: string | null; currentOrFuture: boolean;
  }>(`SELECT ts.id,ts.semester_id AS "semesterId",ts.name,ts.session_type AS "sessionType",
      TO_CHAR(ts.session_date,'YYYY-MM-DD') AS "sessionDate",ts.training_period AS "trainingPeriod",
      ts.task_size AS "taskSize",ts.task_notes AS "taskNotes",
      TO_CHAR(ts.scheduled_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS "scheduledTime",
      ts.location,ts.status,ts.finalized_at AS "finalizedAt",
      ts.session_date >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date AS "currentOrFuture"
    FROM training_sessions ts WHERE ts.id=$1`, [id])).rows[0];
  if (!session) throw new NotFoundException('训练或任务场次不存在');
  if (session.semesterId !== semesterId) throw new BadRequestException('只能提醒当前学期的训练或任务');
  if (!['PLANNED', 'OPEN'].includes(session.status) || session.finalizedAt || !session.currentOrFuture) {
    throw new BadRequestException('已取消、已关闭、已封账或日期已过的场次不能发送参训提醒');
  }

  // Match the attendance roster: tasks/groups use their frozen participant list,
  // regular training uses squadron ownership at the scheduled time.
  const roster = (await db.query<{ id: string; hasApprovedLeave: boolean; attendanceStatus: string | null }>(
    `SELECT u.id,ar.status AS "attendanceStatus",EXISTS (
       SELECT 1 FROM leave_requests lr WHERE lr.user_id=u.id AND lr.status='APPROVED'
         AND (lr.training_session_id=ts.id OR (lr.training_session_id IS NULL AND ts.session_type='TRAINING'
           AND lr.training_date=ts.session_date AND lr.semester_id=ts.semester_id))) AS "hasApprovedLeave"
     FROM training_sessions ts JOIN users u ON TRUE
     LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=ts.semester_id
     LEFT JOIN attendance_records ar ON ar.user_id=u.id AND ar.session_id=ts.id
     WHERE ts.id=$1 AND ${outsideDeparturePeriodSql('ts', 'u.id', true)}
       AND ((${frozenTrainingRosterSql('ts')} AND ${trainingAudienceSql('ts', 'u.id')})
       OR (NOT ${frozenTrainingRosterSql('ts')} AND u.is_active=TRUE AND sm.is_active=TRUE
         AND sm.member_type IN ('reserve_first','reserve_second','formal')
         AND (u.joined_on IS NULL OR u.joined_on<=ts.session_date)
         AND (u.left_on IS NULL OR u.left_on>=ts.session_date)
         AND (${trainingAudienceSql('ts', 'u.id')} OR ar.id IS NOT NULL)))`, [id],
  )).rows;
  const byId = new Map(members.map((m) => [m.id, m]));
  const summary: SessionReminderSummary = {
    sessionId: id, name: session.name, sessionType: session.sessionType, sessionDate: session.sessionDate,
    scheduledTime: session.scheduledTime, location: session.location, totalParticipants: 0,
    approvedLeaveCount: 0, recordedLeaveCount: 0, missingEmailCount: 0, recipientCount: 0,
  };
  const targets: NotificationMember[] = [];
  for (const row of roster) {
    const member = byId.get(row.id);
    if (!member) continue;
    summary.totalParticipants++;
    if (row.hasApprovedLeave) summary.approvedLeaveCount++;
    else if (['LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'].includes(row.attendanceStatus ?? '')) summary.recordedLeaveCount++;
    else if (!usableEmail(member.email)) summary.missingEmailCount++;
    else targets.push(member);
  }
  summary.recipientCount = targets.length;
  const kind = session.sessionType === 'TASK' ? session.taskSize ? taskSizeLabels[session.taskSize] : '任务'
    : trainingPeriodLabels[session.trainingPeriod];
  const title = Array.from(`${session.sessionType === 'TASK' ? '任务' : '训练'}参加提醒：${session.name.replace(/[\r\n]+/g, ' ')}`).slice(0, 120).join('');
  const body = [
    `请按以下安排参加${session.sessionType === 'TASK' ? '任务' : '训练'}：`,
    `场次名称：${session.name}`, `场次类型：${kind}`,
    `集合时间：${session.sessionDate} ${session.scheduledTime ?? '时间待确认'}（北京时间）`,
    `集合地点：${session.location || '请联系发布人确认'}`,
    ...(session.taskNotes ? [`任务说明：${session.taskNotes}`] : []),
    '本邮件按本场次参加名单发送，已批准请假或考勤登记为请假的队员不纳入提醒。',
  ].join('\n');
  return { targets, status: session.status, title, body, sessionSummary: summary, link: `/attendance?sessionId=${id}` };
}
