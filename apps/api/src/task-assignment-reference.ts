import { ATTENDANCE_ABSENT_STATUSES, ATTENDANCE_LEAVE_STATUSES, ATTENDANCE_PRESENT_STATUSES } from './attendance-statistics';
import { eligibleTrainingGroupMembers } from './competition-groups';
import type { DatabaseService } from './database.service';
import { outsideDepartureAtSql } from './member-departure';
import type { TaskSize } from './task-policy';
import type { MemberType } from './types';

type TrainingType = 'WEEKDAY' | 'WEEKEND' | 'SPECIAL' | 'COMPETITION';
type TaskType = TaskSize | 'UNSIZED';

interface MemberAssignmentReference {
  id: string;
  username: string;
  displayName: string;
  memberType: MemberType;
  orgUnit: string | null;
  training: Partial<Record<TrainingType, { recorded: number; attended: number; leave: number; absent: number }>>;
  task: Partial<Record<TaskType, {
    assigned: number; pending: number; recorded: number; attended: number; lastAssignedOn: string | null;
  }>>;
}

export async function taskAssignmentReference(db: Pick<DatabaseService, 'query'>, semesterId: string, isActive: boolean, memberIds: string[] | null) {
  const [{ rows }, candidates] = await Promise.all([
    db.query<MemberAssignmentReference>(
      `WITH sessions AS (
        SELECT id, session_type, training_period, task_size, session_date, status,
          (target_group_id IS NOT NULL OR NULLIF(target_group_name, '') IS NOT NULL) AS competition,
          COALESCE(scheduled_at, (session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') AS starts_at
        FROM training_sessions
        WHERE semester_id = $1 AND status <> 'CANCELLED'
      ), recorded_attendance AS (
        SELECT ar.user_id, ar.status, s.session_type, s.task_size,
          CASE WHEN s.competition THEN 'COMPETITION' ELSE s.training_period END AS training_type
        FROM sessions s JOIN attendance_records ar ON ar.session_id = s.id
        WHERE s.starts_at <= NOW() AND ($5::uuid[] IS NULL OR ar.user_id = ANY($5::uuid[]))
          AND ${outsideDepartureAtSql('s.starts_at', 'ar.user_id')}
      ), training_counts AS (
        SELECT user_id, training_type, COUNT(*)::int AS recorded,
          COUNT(*) FILTER (WHERE status = ANY($2::text[]))::int AS attended,
          COUNT(*) FILTER (WHERE status = ANY($3::text[]))::int AS leave,
          COUNT(*) FILTER (WHERE status = ANY($4::text[]))::int AS absent
        FROM recorded_attendance WHERE session_type = 'TRAINING'
        GROUP BY user_id, training_type
      ), task_facts AS (
        SELECT p.user_id, COALESCE(s.task_size, 'UNSIZED') AS task_type,
          1 AS assigned, (s.starts_at > NOW() AND s.status IN ('PLANNED', 'OPEN'))::int AS pending,
          0 AS recorded, 0 AS attended, CASE WHEN s.starts_at <= NOW() THEN s.session_date END AS last_assigned_on
        FROM sessions s JOIN training_session_participants p ON p.session_id = s.id
        WHERE s.session_type = 'TASK' AND ($5::uuid[] IS NULL OR p.user_id = ANY($5::uuid[]))
          AND ${outsideDepartureAtSql('s.starts_at', 'p.user_id')}
        UNION ALL
        SELECT user_id, COALESCE(task_size, 'UNSIZED') AS task_type,
          0, 0, 1, (status = ANY($2::text[]))::int, NULL::date
        FROM recorded_attendance WHERE session_type = 'TASK'
      ), task_counts AS (
        SELECT user_id, task_type, SUM(assigned)::int AS assigned, SUM(pending)::int AS pending,
          SUM(recorded)::int AS recorded, SUM(attended)::int AS attended,
          TO_CHAR(MAX(last_assigned_on), 'YYYY-MM-DD') AS "lastAssignedOn"
        FROM task_facts GROUP BY user_id, task_type
      ), training_totals AS (
        SELECT user_id, jsonb_object_agg(training_type, to_jsonb(training_counts) - 'user_id' - 'training_type') AS totals
        FROM training_counts GROUP BY user_id
      ), task_totals AS (
        SELECT user_id, jsonb_object_agg(task_type, to_jsonb(task_counts) - 'user_id' - 'task_type') AS totals
        FROM task_counts GROUP BY user_id
      ), member_ids AS (
        SELECT user_id FROM semester_memberships WHERE semester_id = $1 AND is_active
        UNION
        SELECT user_id FROM semester_final_results WHERE semester_id = $1
        UNION
        SELECT user_id FROM training_totals
        UNION
        SELECT user_id FROM task_totals
      )
      SELECT u.id, COALESCE(snapshot.username, u.username) AS username,
        COALESCE(snapshot.display_name, u.display_name) AS "displayName",
        COALESCE(snapshot.member_type, membership.member_type, u.member_type) AS "memberType",
        CASE WHEN snapshot.user_id IS NOT NULL THEN snapshot.org_unit
             WHEN membership.user_id IS NOT NULL THEN membership.org_unit
             ELSE u.org_unit END AS "orgUnit",
        COALESCE(training_totals.totals, '{}'::jsonb) AS training,
        COALESCE(task_totals.totals, '{}'::jsonb) AS task
      FROM member_ids
      JOIN users u ON u.id = member_ids.user_id
      LEFT JOIN semester_memberships membership ON membership.user_id = u.id AND membership.semester_id = $1
      LEFT JOIN semester_final_results snapshot ON snapshot.user_id = u.id AND snapshot.semester_id = $1
      LEFT JOIN training_totals ON training_totals.user_id = u.id
      LEFT JOIN task_totals ON task_totals.user_id = u.id
      WHERE ($5::uuid[] IS NULL OR u.id = ANY($5::uuid[]))
        AND (training_totals.user_id IS NOT NULL OR task_totals.user_id IS NOT NULL
          OR COALESCE(snapshot.role, membership.account_role, u.role) <> 'observer')
      ORDER BY "displayName", username, u.id`,
      [semesterId, ATTENDANCE_PRESENT_STATUSES, ATTENDANCE_LEAVE_STATUSES, ATTENDANCE_ABSENT_STATUSES, memberIds],
    ),
    isActive ? eligibleTrainingGroupMembers(db, semesterId, memberIds ?? undefined, undefined, false) : [],
  ]);
  const candidateIds = new Set(candidates.map(({ id }) => id));
  return rows.map((member) => ({ ...member, taskCandidate: candidateIds.has(member.id) }));
}
