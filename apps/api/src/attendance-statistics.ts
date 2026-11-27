import type { DatabaseService } from './database.service';
import { trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';

export const ATTENDANCE_PRESENT_STATUSES = ['PRESENT', 'EXPLAINED_LATE', 'UNEXCUSED_LATE', 'EARLY_LEAVE', 'TASK_LATE'] as const;
export const ATTENDANCE_LEAVE_STATUSES = ['LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'] as const;
export const ATTENDANCE_ABSENT_STATUSES = ['ABSENT', 'TASK_MISSED_DUE_TO_LATE'] as const;

const present = new Set<string>(ATTENDANCE_PRESENT_STATUSES);
const leave = new Set<string>(ATTENDANCE_LEAVE_STATUSES);
const absent = new Set<string>(ATTENDANCE_ABSENT_STATUSES);

export async function ownAttendance(db: Pick<DatabaseService, 'query'>, userId: string, semesterId: string | null) {
  const records = semesterId ? (await db.query<{
    sessionId: string; name: string; sessionDate: string; sessionType: string; trainingPeriod: string; status: string;
  }>(`SELECT ts.id AS "sessionId", ts.name, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
      ts.session_type AS "sessionType", ts.training_period AS "trainingPeriod", ts.task_size AS "taskSize", ts.target_group_name AS "targetGroupName", ar.status
    FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
    WHERE ar.user_id = $1 AND ts.semester_id = $2 AND ts.status <> 'CANCELLED'
      AND ${outsideDeparturePeriodSql('ts', 'ar.user_id')}
    ORDER BY ts.session_date DESC, ts.scheduled_at DESC NULLS LAST, ts.id`, [userId, semesterId])).rows : [];
  // Count saved attendance once per session; applications and manual entries share that row.
  const tasks = semesterId ? (await db.query(`SELECT ts.id, ts.name, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
    ts.scheduled_at AS "scheduledAt", ts.location, ts.task_size AS "taskSize", ts.task_notes AS "taskNotes", ts.status
    FROM training_sessions ts WHERE ts.semester_id = $2 AND ts.task_size IS NOT NULL
      AND ts.status <> 'CANCELLED' AND ts.finalized_at IS NULL AND ${trainingAudienceSql('ts', '$1')}
      AND ${outsideDeparturePeriodSql('ts', '$1', true)}
    ORDER BY ts.session_date, ts.scheduled_at, ts.id`, [userId, semesterId])).rows : [];
  return { records, tasks, counts: {
    recorded: records.length,
    present: records.filter((row) => present.has(row.status)).length,
    leave: records.filter((row) => leave.has(row.status)).length,
    absent: records.filter((row) => absent.has(row.status)).length,
  } };
}
