import { SQUAD_ATTENDANCE_RECORDS, type CapabilityCode } from './authorization';
import { automaticDeadlineColumns, automationSettingsJoin } from './attendance-automation';
import { hasUnrestrictedTermAccess, isGlobalCapability } from './organization-access';
import { existingTrainingAttendanceSql, trainingAudienceSql } from './training-audience';
import type { AuthUser } from './types';

export type AttendanceSessionListKind = 'current' | 'history' | 'cancelled' | 'summary';

const stateFilter: Record<AttendanceSessionListKind, string> = {
  current: "s.is_active AND ts.finalized_at IS NULL AND ts.status <> 'CANCELLED'",
  history: "ts.finalized_at IS NOT NULL AND ts.status <> 'CANCELLED'",
  cancelled: "ts.status = 'CANCELLED'",
  summary: "(s.is_active OR ts.finalized_at IS NOT NULL OR ts.status = 'CANCELLED')",
};

const columns = {
  current: `ts.status, ts.revision, ts."automaticCloseAt", ts."automaticSealAt",
    ts.cancellation_reason AS "cancellationReason", ts.cancelled_at AS "cancelledAt",
    canceller.display_name AS "cancelledByName", creator.display_name AS "createdByName",
    totals."presentCount", totals."exceptionCount"`,
  history: 'ts.semester_name AS "semesterName"',
  cancelled: `ts.status, ts.semester_name AS "semesterName", ts.semester_status AS "semesterStatus",
    ts.cancellation_reason AS "cancellationReason", ts.cancelled_at AS "cancelledAt", canceller.display_name AS "cancelledByName"`,
};

export function attendanceSessionListQuery(actor: AuthUser, capability: CapabilityCode, kind: AttendanceSessionListKind,
  sessionType?: 'TRAINING' | 'TASK', sessionId?: string) {
  const squadOnly = capability === SQUAD_ATTENDANCE_RECORDS;
  const global = !squadOnly && hasUnrestrictedTermAccess(actor, capability);
  const wholeTerms = !squadOnly && !global && isGlobalCapability(actor, capability)
    ? [...new Set((actor.organizationGrants ?? []).flatMap(grant =>
      grant.capabilityCode === capability && grant.scopeType === 'GLOBAL' && grant.semesterId ? [grant.semesterId] : []))]
    : [];

  // Authorize each term/user pair once. Include existing records without a membership row for the legacy counts.
  const scope = `WITH candidates AS MATERIALIZED (
    SELECT ts.*, s.name AS semester_name, s.status AS semester_status,
      ${kind === 'current' ? automaticDeadlineColumns + ',' : ''}
      ($1::boolean OR (s.is_active AND s.id=ANY($4::uuid[]))) AS whole_term
    FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
    ${kind === 'current' ? automationSettingsJoin : ''}
    WHERE ${stateFilter[kind]}
      AND ($5::varchar IS NULL OR ts.session_type=$5) AND ($6::uuid IS NULL OR ts.id=$6)
  ), restricted_terms AS (
    SELECT DISTINCT semester_id FROM candidates WHERE NOT whole_term
  ), scope_targets AS (
    SELECT m.semester_id,m.user_id FROM semester_memberships m JOIN restricted_terms r USING (semester_id)
    UNION
    SELECT c.semester_id,ar.user_id FROM candidates c JOIN attendance_records ar ON ar.session_id=c.id WHERE NOT c.whole_term
  ), allowed_members AS MATERIALIZED (
    SELECT member.semester_id,member.user_id FROM current_squad_attendance_members member
    JOIN restricted_terms r USING (semester_id) WHERE $3::text='${SQUAD_ATTENDANCE_RECORDS}' AND member.captain_id=$2
    UNION ALL
    SELECT target.semester_id,target.user_id FROM scope_targets target
    WHERE $3::text<>'${SQUAD_ATTENDANCE_RECORDS}' AND organization_position_allows($2,$3,target.user_id,target.semester_id)
  ), visible_sessions AS (
    SELECT ts.* FROM candidates ts
    WHERE $1::boolean OR EXISTS (
      SELECT 1 FROM semester_memberships m WHERE m.semester_id=ts.semester_id
        AND (ts.whole_term OR EXISTS (
          SELECT 1 FROM allowed_members member WHERE member.semester_id=m.semester_id AND member.user_id=m.user_id
        ))
        AND (${trainingAudienceSql('ts', 'm.user_id')} OR ${existingTrainingAttendanceSql('ts', 'm.user_id')})
    )
  )`;
  const values = [global, actor.id, capability, wholeTerms, sessionType ?? null, sessionId ?? null];
  if (kind === 'summary') return { text: `${scope}
    SELECT id,session_type AS "sessionType",status,finalized_at AS "finalizedAt" FROM visible_sessions`, values };

  const currentCounts = kind === 'current' ? `,
      COUNT(*) FILTER (WHERE ar.status='PRESENT')::int AS "presentCount",
      COUNT(*) FILTER (WHERE ar.status NOT IN ('PRESENT','LEAVE_APPROVED','LEAVE_PERSONAL','LEAVE_SICK'))::int AS "exceptionCount"` : '';
  return { text: `${scope}
    SELECT ts.id,ts.name,ts.session_type AS "sessionType",TO_CHAR(ts.session_date,'YYYY-MM-DD') AS "sessionDate",
      ts.training_period AS "trainingPeriod",ts.scheduled_at AS "scheduledAt",ts.ends_at AS "endsAt",ts.task_size AS "taskSize",
      ts.location,ts.target_squadron_id AS "targetSquadronId",sq.name AS "targetSquadronName",
      ts.target_member_category AS "targetMemberCategory",ts.target_group_id AS "targetGroupId",ts.target_group_name AS "targetGroupName",
      ts.finalized_at AS "finalizedAt",totals."recordedCount",${columns[kind]}
    FROM visible_sessions ts
    LEFT JOIN squadrons sq ON sq.id=ts.target_squadron_id
    LEFT JOIN users creator ON creator.id=ts.created_by
    LEFT JOIN users canceller ON canceller.id=ts.cancelled_by
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::int AS "recordedCount"${currentCounts}
      FROM attendance_records ar WHERE ar.session_id=ts.id AND (ts.whole_term OR EXISTS (
        SELECT 1 FROM allowed_members member WHERE member.semester_id=ts.semester_id AND member.user_id=ar.user_id
      ))
    ) totals
    ORDER BY ts.session_date ASC,ts.scheduled_at ASC NULLS LAST,ts.id ASC`, values };
}
