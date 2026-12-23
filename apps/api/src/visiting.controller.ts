import { Controller, Get, UseGuards } from '@nestjs/common';
import { AllowObserverRead, AppAuthGuard, Roles } from './auth';
import { DatabaseService } from './database.service';
import { ScoringSummaryService } from './scoring-summary.service';

@Controller('visiting')
@UseGuards(AppAuthGuard)
@Roles('observer', 'admin')
export class VisitingController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService) {}

  @Get()
  @AllowObserverRead()
  async overview() {
    const [semesterResult, assetResult, historyResult] = await Promise.all([
      this.db.query<{ id: string; name: string; startsOn: string; endsOn: string; status: string }>(
        `SELECT id, name, starts_on::text AS "startsOn", ends_on::text AS "endsOn", status
         FROM semesters WHERE is_active = TRUE`,
      ),
      this.db.query<{ name: string; totalQuantity: number; availableQuantity: number; variantCount: number }>(
        `SELECT category.name, COUNT(variant.id)::int AS "variantCount",
           COALESCE(SUM(variant.total_quantity), 0)::int AS "totalQuantity",
           COALESCE(SUM(variant.available_quantity), 0)::int AS "availableQuantity"
         FROM asset_categories category
         LEFT JOIN asset_variants variant ON variant.category_id = category.id AND variant.is_active = TRUE
         WHERE category.is_active = TRUE
         GROUP BY category.id, category.name ORDER BY category.name`,
      ),
      this.db.query<{ id: string; name: string; startsOn: string; endsOn: string; memberCount: number; trainingCount: number; taskCount: number; finalHours: number | null }>(
        `SELECT semester.id, semester.name, semester.starts_on::text AS "startsOn",
           semester.ends_on::text AS "endsOn",
           (SELECT COUNT(*)::int FROM semester_final_results result
             WHERE result.semester_id = semester.id AND result.role <> 'observer') AS "memberCount",
           (SELECT COUNT(*)::int FROM training_sessions session
             WHERE session.semester_id = semester.id AND session.status <> 'CANCELLED'
               AND session.session_type = 'TRAINING') AS "trainingCount",
           (SELECT COUNT(*)::int FROM training_sessions session
             WHERE session.semester_id = semester.id AND session.status <> 'CANCELLED'
               AND session.session_type = 'TASK') AS "taskCount",
           (SELECT SUM(COALESCE((latest.results->(result.user_id::text)->>'volunteerHours')::numeric,result.volunteer_hours))::float8
             FROM semester_final_results result
             WHERE result.semester_id = semester.id AND result.role <> 'observer') AS "finalHours"
         FROM semesters semester LEFT JOIN LATERAL (
            SELECT v.results FROM semester_result_versions v WHERE v.semester_id=semester.id ORDER BY v.edition DESC LIMIT 1
         ) latest ON TRUE WHERE semester.status = 'CLOSED'
         ORDER BY semester.ends_on DESC, semester.id DESC`,
      ),
    ]);
    const semester = semesterResult.rows[0] ?? null;
    const history = historyResult.rows.map((row) => ({
      ...row,
      memberCount: row.memberCount || null,
      finalHours: row.memberCount >= 5 ? row.finalHours : null,
    }));
    const assets = assetResult.rows;
    if (!semester) return {
      semester: null, members: [], trainings: [], squadrons: [], squads: [],
      recordedAttendanceCount: 0, volunteer: null, assets, history,
    };

    // Only explicitly projected fields cross the visitor boundary. Never return
    // account identifiers, contact details, attendance rows or individual scores.
    const [members, trainings, squadrons, squads, attendance] = await Promise.all([
      this.db.query<{
        id: string; displayName: string; memberType: string; dutyGroup: string | null;
        positions: string[]; squadronName: string | null; squadNames: string[];
      }>(`SELECT u.id, u.display_name AS "displayName",
          CASE WHEN sm.member_type LIKE 'reserve_%' THEN 'reserve' ELSE sm.member_type END AS "memberType",
          sm.duty_group AS "dutyGroup",
          ARRAY(SELECT op.name FROM member_position_assignments p
            JOIN organization_positions op ON op.code = p.position_code AND op.is_active = TRUE
            WHERE p.user_id = u.id AND p.semester_id = sm.semester_id AND p.ended_at IS NULL
            ORDER BY op.sort_order) AS positions,
          (SELECT squadron.name FROM squadron_memberships membership
            JOIN squadrons squadron ON squadron.id = membership.squadron_id AND squadron.status = 'ACTIVE'
            WHERE membership.user_id = u.id AND membership.ended_at IS NULL LIMIT 1) AS "squadronName",
          ARRAY(SELECT squad.name FROM training_squad_memberships membership
            JOIN training_squads squad ON squad.id = membership.squad_id AND squad.status = 'ACTIVE'
            WHERE membership.user_id = u.id AND membership.semester_id = sm.semester_id
              AND membership.ended_at IS NULL ORDER BY squad.name) AS "squadNames"
        FROM semester_memberships sm JOIN users u ON u.id = sm.user_id
        WHERE sm.semester_id = $1 AND sm.is_active = TRUE AND u.is_active = TRUE AND u.role <> 'observer'
        ORDER BY sm.duty_group, u.display_name, u.id`, [semester.id]),
      this.db.query(`SELECT session.id, session.name, session.session_type AS "sessionType",
          session.training_period AS "trainingPeriod",
          TO_CHAR(session.session_date, 'YYYY-MM-DD') AS "sessionDate",
          TO_CHAR(session.scheduled_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS "scheduledTime",
          session.location, session.status, squadron.name AS "targetSquadronName",
          session.target_group_name AS "targetGroupName"
        FROM training_sessions session
        LEFT JOIN squadrons squadron ON squadron.id = session.target_squadron_id
        WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'
        ORDER BY session.session_date DESC, session.scheduled_at DESC NULLS LAST, session.id`, [semester.id]),
      this.db.query(`SELECT sq.id, sq.name, COUNT(DISTINCT u.id)::int AS "memberCount"
        FROM squadrons sq LEFT JOIN squadron_memberships sqm ON sqm.squadron_id = sq.id AND sqm.ended_at IS NULL
        LEFT JOIN semester_memberships sm ON sm.user_id = sqm.user_id AND sm.semester_id = $1 AND sm.is_active = TRUE
        LEFT JOIN users u ON u.id = sm.user_id AND u.is_active = TRUE AND u.role <> 'observer'
        WHERE sq.status = 'ACTIVE' GROUP BY sq.id ORDER BY sq.name`, [semester.id]),
      this.db.query(`SELECT sq.id, sq.name, COUNT(DISTINCT u.id)::int AS "memberCount"
        FROM training_squads sq LEFT JOIN training_squad_memberships m ON m.squad_id = sq.id AND m.ended_at IS NULL
        LEFT JOIN semester_memberships sm ON sm.user_id = m.user_id AND sm.semester_id = $1 AND sm.is_active = TRUE
        LEFT JOIN users u ON u.id = sm.user_id AND u.is_active = TRUE AND u.role <> 'observer'
        WHERE sq.semester_id = $1 AND sq.status = 'ACTIVE' GROUP BY sq.id ORDER BY sq.name`, [semester.id]),
      this.db.query<{ recordedCount: number }>(
        `SELECT COUNT(record.id)::int AS "recordedCount" FROM attendance_records record
         JOIN training_sessions session ON session.id = record.session_id
         WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'`, [semester.id],
      ),
    ]);
    const activeMemberIds = new Set(members.rows.map((member) => member.id));
    let volunteer: { kind: 'FINAL' | 'ESTIMATED'; totalHours: number; memberCount: number } | null = null;
    if (activeMemberIds.size >= 5) {
      const scores = await this.summaries.get(semester.id);
      const totalHours = scores.members
        .filter((member) => activeMemberIds.has(member.id))
        .reduce((total, member) => total + member.volunteerHours, 0);
      volunteer = {
        kind: semester.status === 'CLOSED' ? 'FINAL' : 'ESTIMATED',
        totalHours: Math.round(totalHours * 100) / 100,
        memberCount: activeMemberIds.size,
      };
    }
    return {
      semester, members: members.rows.map((member) => ({
        displayName: member.displayName, memberType: member.memberType, dutyGroup: member.dutyGroup,
        positions: member.positions, squadronName: member.squadronName, squadNames: member.squadNames,
      })), trainings: trainings.rows,
      squadrons: squadrons.rows, squads: squads.rows,
      recordedAttendanceCount: attendance.rows[0]?.recordedCount ?? 0,
      volunteer, assets, history,
    };
  }
}
