import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ScoringConfigService } from './scoring-config.service';
import { calculateVolunteer, type VolunteerPolicy } from './volunteer-policy';
import type { MemberType } from './types';
import { outsideDeparturePeriodSql } from './member-departure';
import { readEdition, type Edition } from './result-versions';

// Previews and workbooks use the identifier at settlement, even if it was blank.
export async function reportStudentNumbers(
  runner: Pick<DatabaseService, 'query'>, semesterId: string, settled: boolean, userIds: string[],
) {
  const numbers = await runner.query<{ id: string; student_no: string | null }>(
    settled ? 'SELECT user_id AS id, student_no FROM semester_final_results WHERE semester_id=$1 AND user_id=ANY($2::uuid[])'
      : 'SELECT id, student_no FROM users WHERE id=ANY($1::uuid[])',
    settled ? [semesterId, userIds] : [userIds],
  );
  return new Map(numbers.rows.map(row => [row.id, row.student_no]));
}

export interface ScoreSummary {
  id: string; username: string; displayName: string; memberType: MemberType;
  gradeLabel: string | null; orgUnit: string | null; college: string | null;
  pendingDeduction: number; pendingAddition: number; isActive: boolean; semesterActive: boolean; addition: number; deduction: number; eventCount: number;
  score: number; baseScore: number; baseHours: number; coefficient: number; volunteerHours: number;
  collegeMultiplier: number; identityCoefficient: number; fixedHours: boolean; decimals: number;
  capAtFullHours: boolean; policyVersion: string; finalizedAt: string | null;
}

@Injectable()
export class ScoringSummaryService {
  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  async get(semesterId: string, runner: Pick<DatabaseService, 'query'> = this.db, memberIds: string[] | null = null, revisionId?: string) {
    const policy = await this.policies.get(semesterId, runner);
    let version = policy.version;
    let members: ScoreSummary[];
    let edition: Edition | undefined;
    if (policy.semester.status === 'CLOSED') {
      edition = await readEdition(runner,semesterId,revisionId);
      const selected = edition.revisionId;
      version = edition.revisions.find(r => r.id === selected)?.policyVersion ?? version;
      const extraEvents = new Map<string,number>();
      for (const change of edition.adjustments) {
        if (!change.eventId) extraEvents.set(change.userId, (extraEvents.get(change.userId) ?? 0) + 1);
      }
      const saved = await runner.query<ScoreSummary & { policySnapshot: VolunteerPolicy | null }>(`SELECT user_id AS id,username,display_name AS "displayName",member_type AS "memberType",
        grade_label AS "gradeLabel",org_unit AS "orgUnit",college,is_active AS "isActive",TRUE AS "semesterActive",
        addition::float8,deduction::float8,final_score::float8 AS score,base_score::float8 AS "baseScore",
        coefficient::float8,base_hours::float8 AS "baseHours",volunteer_hours::float8 AS "volunteerHours",
        policy_version AS "policyVersion",finalized_at AS "finalizedAt",policy_snapshot AS "policySnapshot",
        (SELECT COUNT(*)::int FROM score_events e WHERE e.semester_id=f.semester_id AND e.user_id=f.user_id) AS "eventCount"
        FROM semester_final_results f WHERE semester_id=$1 AND ($2::uuid[] IS NULL OR user_id=ANY($2::uuid[]))
        ORDER BY grade_label DESC NULLS LAST,org_unit,username`, [semesterId, memberIds]);
      members = saved.rows.map(({ policySnapshot, ...row }) => {
        const revised = edition?.results?.[row.id];
        if (revised) return { ...row, ...revised, policyVersion: version, eventCount: row.eventCount + (extraEvents.get(row.id) ?? 0),
          pendingDeduction: 0, pendingAddition: 0 };
        const calculated = calculateVolunteer(policySnapshot ?? policy.config, row.memberType, row.college, row.addition + row.deduction);
        return { ...calculated, ...row, pendingDeduction: 0, pendingAddition: 0 };
      });
    } else {
      const result = await runner.query<ScoreSummary>(`SELECT u.id,u.username,u.display_name AS "displayName",sm.member_type AS "memberType",
        sm.grade_label AS "gradeLabel",sm.org_unit AS "orgUnit",sm.college,(u.is_active AND sm.is_active) AS "isActive",sm.is_active AS "semesterActive",
        COALESCE(SUM(e.points) FILTER(WHERE e.points>0),0)::float8 AS addition,
        COALESCE(SUM(e.points) FILTER(WHERE e.points<0),0)::float8 AS deduction,COUNT(e.id)::int AS "eventCount"
        FROM semester_memberships sm JOIN users u ON u.id=sm.user_id
        LEFT JOIN score_events e ON e.user_id=sm.user_id AND e.semester_id=sm.semester_id
        WHERE sm.semester_id=$1 AND ($2::uuid[] IS NULL OR u.id=ANY($2::uuid[]))
        GROUP BY u.id,sm.member_type,sm.grade_label,sm.org_unit,sm.college,sm.is_active
        ORDER BY sm.grade_label DESC NULLS LAST,sm.org_unit,u.username`, [semesterId, memberIds]);
      members = result.rows.map((row) => ({ ...row,
        ...calculateVolunteer(policy.config, row.memberType, row.college, row.addition + row.deduction),
        policyVersion: policy.version, finalizedAt: null }));
    }
    if (policy.semester.status !== 'CLOSED') {
      const pending = await runner.query<{ user_id: string; deduction: number; addition: number }>(`SELECT ar.user_id,
        -COALESCE(SUM(ar.score_points) FILTER (WHERE ar.score_points < 0), 0)::float8 AS deduction,
        COALESCE(SUM(ar.score_points) FILTER (WHERE ar.score_points > 0), 0)::float8 AS addition
        FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
        WHERE ts.semester_id = $1 AND ts.status <> 'CANCELLED' AND ts.finalized_at IS NULL
          AND ($2::uuid[] IS NULL OR ar.user_id=ANY($2::uuid[]))
          AND ${outsideDeparturePeriodSql('ts', 'ar.user_id')} GROUP BY ar.user_id`, [semesterId, memberIds]);
      const byUser = new Map(pending.rows.map((row) => [row.user_id, row]));
      members = members.map((member) => ({ ...member, pendingDeduction: byUser.get(member.id)?.deduction ?? 0,
        pendingAddition: byUser.get(member.id)?.addition ?? 0 }));
    }
    return { ...policy, version, members, config: edition?.config ?? policy.config, edition };
  }
}
