import { canReadTeam } from './observer-policy';
import { canConfigureAllSquads } from './squad-policy';
import { ScoringSummaryService } from './scoring-summary.service';
import {
  Controller,
  Get,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

interface SemesterRow {
  id: string;
  name: string;
  status: string;
}

interface MemberMetricRow {
  userId: string;
  approvedLeaveCount: number;
  pendingLeaveCount: number;
  rejectedLeaveCount: number;
  leavePoints: string;
  score: string;
  attendanceCount: number;
  presentCount: number;
  approvedLeaveAttendanceCount: number;
  attendanceAlertCount: number;
  activeLoanCount: number;
  overdueLoanCount: number;
  activeLoanItemCount: number;
  pendingLoanRequestCount: number;
}

@Controller('squad-insights')
@UseGuards(AppAuthGuard)
@RequireCapabilities('organization.squad.read.managed')
export class SquadInsightsController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService) {}

  @Get('context')
  async context(@CurrentUser() actor: AuthUser) {
    const semesterResult = await this.db.query<SemesterRow>(
      'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
    );
    const semester = semesterResult.rows[0] ?? null;
    const canViewAll = canReadTeam(actor) || canConfigureAllSquads(actor);
    if (!semester) return { semester: null, canViewAll, squads: [] };

    const squadsResult = await this.db.query<any>(
      `SELECT squad.id, squad.name, squad.status,
              squadron.code AS "traineeSquadronCode",
              squadron.name AS "traineeSquadronName",
              COALESCE(
                JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT(
                  'id', captain.id,
                  'username', captain.username,
                  'displayName', captain.display_name
                )) FILTER (WHERE captain.id IS NOT NULL),
                '[]'::jsonb
              ) AS captains
       FROM training_squads squad
       JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
       LEFT JOIN eligible_training_squad_captains assignment
         ON assignment.squad_id = squad.id AND assignment.ended_at IS NULL
       LEFT JOIN users captain ON captain.id = assignment.user_id
       WHERE squad.semester_id = $1
         AND ($2::boolean OR organization_squad_allows($3,'organization.squad.read.managed',squad.id,squad.semester_id)
           OR organization_squad_allows($3,'organization.squad.manage',squad.id,squad.semester_id))
       GROUP BY squad.id, squadron.id
       ORDER BY CASE squad.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, squad.name`,
      [semester.id, canViewAll, actor.id],
    );
    const squadIds = squadsResult.rows.map((squad: any) => squad.id);
    if (!squadIds.length) return { semester, canViewAll, squads: [] };

    const membersResult = await this.db.query<any>(
      `SELECT membership.id AS "membershipId", membership.squad_id AS "squadId",
              membership.joined_at AS "joinedAt", member_user.id AS "userId",
              member_user.username, member_user.display_name AS "displayName",
              sm.member_type AS "memberType", sm.grade_label AS "gradeLabel",
              sm.org_unit AS "orgUnit"
       FROM training_squad_memberships membership
       JOIN users member_user ON member_user.id = membership.user_id AND member_user.is_active = TRUE
       JOIN semester_memberships sm
         ON sm.semester_id = membership.semester_id AND sm.user_id = membership.user_id
        AND sm.is_active = TRUE
       WHERE membership.semester_id = $1 AND membership.squad_id = ANY($2::uuid[])
         AND membership.ended_at IS NULL
       ORDER BY member_user.display_name, member_user.username`,
      [semester.id, squadIds],
    );
    const memberIds = membersResult.rows.map((member: any) => member.userId);
    const metrics = memberIds.length
      ? await this.loadMetrics(semester.id, memberIds)
      : [];
    const metricByUser = new Map(metrics.map((metric) => [metric.userId, this.normalizeMetric(metric, actor.role === 'admin')]));

    const squads = squadsResult.rows.map((squad: any) => {
      const members = membersResult.rows
        .filter((member: any) => member.squadId === squad.id)
        .map((member: any) => ({
          ...member,
          metrics: metricByUser.get(member.userId) ?? this.emptyMetric(member.userId, actor.role === 'admin'),
        }));
      return {
        ...squad,
        members,
        summary: {
          memberCount: members.length,
          pendingLeaveCount: members.reduce((sum: number, member: any) => sum + member.metrics.pendingLeaveCount, 0),
          attendanceAlertCount: members.reduce((sum: number, member: any) => sum + member.metrics.attendanceAlertCount, 0),
          activeLoanCount: members.reduce((sum: number, member: any) => sum + member.metrics.activeLoanCount, 0),
        },
      };
    });
    return { semester, canViewAll, squads };
  }

  @Get('squads/:squadId/members/:userId')
  async memberDetail(
    @CurrentUser() actor: AuthUser,
    @Param('squadId') squadId: string,
    @Param('userId') userId: string,
  ) {
    const semesterResult = await this.db.query<SemesterRow>(
      'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
    );
    const semester = semesterResult.rows[0];
    if (!semester) throw new NotFoundException('当前没有可查看的学期');
    const canViewAll = canReadTeam(actor) || canConfigureAllSquads(actor);
    const profileResult = await this.db.query<any>(
      `SELECT member_user.id AS "userId", member_user.username,
              member_user.display_name AS "displayName",
              sm.member_type AS "memberType", sm.grade_label AS "gradeLabel",
              sm.org_unit AS "orgUnit", membership.joined_at AS "joinedAt",
              squad.id AS "squadId", squad.name AS "squadName",
              squadron.code AS "traineeSquadronCode",
              squadron.name AS "traineeSquadronName"
       FROM training_squad_memberships membership
       JOIN training_squads squad ON squad.id = membership.squad_id
       JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
       JOIN users member_user ON member_user.id = membership.user_id
       JOIN semester_memberships sm
         ON sm.semester_id = membership.semester_id AND sm.user_id = membership.user_id
       WHERE membership.semester_id = $1 AND membership.squad_id = $2
         AND membership.user_id = $3 AND membership.ended_at IS NULL
         AND ($4::boolean OR organization_squad_allows($5,'organization.squad.read.managed',squad.id,squad.semester_id)
           OR organization_squad_allows($5,'organization.squad.manage',squad.id,squad.semester_id))
       LIMIT 1`,
      [semester.id, squadId, userId, canViewAll, actor.id],
    );
    const member = profileResult.rows[0];
    if (!member) throw new NotFoundException('该队员不在你的分队管理范围内');

    const [metricRows, leaves, attendance, loanRequests, loans] = await Promise.all([
      this.loadMetrics(semester.id, [userId]),
      this.db.query(
        `SELECT request.id, TO_CHAR(request.training_date, 'YYYY-MM-DD') AS "trainingDate",
                request.training_period AS "trainingPeriod", request.leave_type AS "leaveType",
                request.reason, request.status, request.review_note AS "reviewNote",
                request.created_at AS "createdAt", request.reviewed_at AS "reviewedAt",
                COALESCE(reviewer.display_name, approver.display_name) AS "approverName",
                CASE request.routing_type
                  WHEN 'SQUAD_CAPTAINS' THEN '所在分队的分队长'
                  WHEN 'SABER_BEARERS' THEN '当学期刀手'
                  WHEN 'SABER_PEERS_OR_COMMAND' THEN '其他刀手、大队长或教练员'
                  ELSE '旧版指定审批关系（历史兼容）'
                END AS "routingLabel"
         FROM leave_requests request
         LEFT JOIN users approver ON approver.id = request.approver_id
         LEFT JOIN users reviewer ON reviewer.id = request.reviewed_by
         WHERE request.semester_id = $1 AND request.user_id = $2
         ORDER BY request.training_date DESC, request.created_at DESC
         LIMIT 50`,
        [semester.id, userId],
      ),
      this.db.query(
        `SELECT record.id, TO_CHAR(session.session_date, 'YYYY-MM-DD') AS "sessionDate",
                session.name AS "sessionName", session.session_type AS "sessionType",
                session.training_period AS "trainingPeriod", record.status,
                record.notes, record.updated_at AS "updatedAt"
         FROM attendance_records record
         JOIN training_sessions session ON session.id = record.session_id
         WHERE session.semester_id = $1 AND record.user_id = $2
           AND session.status <> 'CANCELLED'
         ORDER BY session.session_date DESC, session.scheduled_at DESC NULLS LAST
         LIMIT 50`,
        [semester.id, userId],
      ),
      this.db.query(
        `SELECT request.id, request.purpose, request.status,
                request.created_at AS "createdAt", request.due_at AS "dueAt",
                request.review_note AS "reviewNote",
                COALESCE(items.summary, '') AS "itemSummary"
         FROM asset_loan_requests request
         LEFT JOIN LATERAL (
           SELECT STRING_AGG(category.name || ' ' || variant.label || ' ×' || item.quantity, '、'
                             ORDER BY category.name, variant.label) AS summary
           FROM asset_loan_request_items item
           JOIN asset_variants variant ON variant.id = item.variant_id
           JOIN asset_categories category ON category.id = variant.category_id
           WHERE item.request_id = request.id
         ) items ON TRUE
         WHERE request.semester_id = $1 AND request.requester_id = $2
         ORDER BY request.created_at DESC
         LIMIT 50`,
        [semester.id, userId],
      ),
      this.db.query(
        `SELECT loan.id, loan.purpose, loan.status, loan.borrowed_at AS "borrowedAt",
                loan.due_at AS "dueAt", loan.returned_at AS "returnedAt",
                COALESCE(items.summary, '') AS "itemSummary"
         FROM asset_loans loan
         LEFT JOIN LATERAL (
           SELECT STRING_AGG(
                    category.name || ' ' || variant.label || ' ×' || item.quantity
                    || CASE WHEN item.returned_quantity > 0
                         THEN '（已还' || item.returned_quantity || '）' ELSE '' END,
                    '、' ORDER BY category.name, variant.label
                  ) AS summary
           FROM asset_loan_items item
           JOIN asset_variants variant ON variant.id = item.variant_id
           JOIN asset_categories category ON category.id = variant.category_id
           WHERE item.loan_id = loan.id
         ) items ON TRUE
         WHERE loan.borrower_id = $1
         ORDER BY CASE loan.status WHEN 'OVERDUE' THEN 0 WHEN 'BORROWED' THEN 1
                    WHEN 'PARTIAL' THEN 2 ELSE 3 END, loan.borrowed_at DESC
         LIMIT 50`,
        [userId],
      ),
    ]);

    return {
      semester,
      member,
      metrics: metricRows[0]
        ? this.normalizeMetric(metricRows[0], actor.role === 'admin')
        : this.emptyMetric(userId, actor.role === 'admin'),
      leaves: leaves.rows,
      attendance: attendance.rows,
      loanRequests: loanRequests.rows,
      loans: loans.rows,
    };
  }

  private async loadMetrics(semesterId: string, userIds: string[]) {
    const result = await this.db.query<MemberMetricRow>(
      `SELECT target.user_id AS "userId",
              (SELECT COUNT(*)::int FROM leave_requests request
               WHERE request.semester_id = $1 AND request.user_id = target.user_id
                 AND request.status = 'APPROVED') AS "approvedLeaveCount",
              (SELECT COUNT(*)::int FROM leave_requests request
               WHERE request.semester_id = $1 AND request.user_id = target.user_id
                 AND request.status = 'PENDING') AS "pendingLeaveCount",
              (SELECT COUNT(*)::int FROM leave_requests request
               WHERE request.semester_id = $1 AND request.user_id = target.user_id
                 AND request.status = 'REJECTED') AS "rejectedLeaveCount",
              COALESCE((SELECT SUM(event.points) FROM score_events event
                        WHERE event.semester_id = $1 AND event.user_id = target.user_id
                          AND event.event_type IN ('TRAINING_LEAVE', 'LEAVE_REVERSAL')), 0)::text
                AS "leavePoints",
              (SELECT COUNT(*)::int FROM attendance_records record
               JOIN training_sessions session ON session.id = record.session_id
               WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'
                 AND record.user_id = target.user_id) AS "attendanceCount",
              (SELECT COUNT(*)::int FROM attendance_records record
               JOIN training_sessions session ON session.id = record.session_id
               WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'
                 AND record.user_id = target.user_id AND record.status = 'PRESENT') AS "presentCount",
              (SELECT COUNT(*)::int FROM attendance_records record
               JOIN training_sessions session ON session.id = record.session_id
               WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'
                 AND record.user_id = target.user_id AND record.status IN ('LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'))
                AS "approvedLeaveAttendanceCount",
              (SELECT COUNT(*)::int FROM attendance_records record
               JOIN training_sessions session ON session.id = record.session_id
               WHERE session.semester_id = $1 AND session.status <> 'CANCELLED'
                 AND record.user_id = target.user_id
                 AND record.status NOT IN ('PRESENT', 'LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK')) AS "attendanceAlertCount",
              (SELECT COUNT(*)::int FROM asset_loans loan
               WHERE loan.borrower_id = target.user_id
                 AND loan.status IN ('BORROWED', 'PARTIAL', 'OVERDUE')) AS "activeLoanCount",
              (SELECT COUNT(*)::int FROM asset_loans loan
               WHERE loan.borrower_id = target.user_id
                 AND loan.status IN ('BORROWED', 'PARTIAL', 'OVERDUE')
                 AND (loan.status = 'OVERDUE' OR (loan.due_at IS NOT NULL AND loan.due_at < NOW())))
                AS "overdueLoanCount",
              COALESCE((SELECT SUM(item.quantity - item.returned_quantity)::int
                        FROM asset_loans loan
                        JOIN asset_loan_items item ON item.loan_id = loan.id
                        WHERE loan.borrower_id = target.user_id
                          AND loan.status IN ('BORROWED', 'PARTIAL', 'OVERDUE')), 0)
                AS "activeLoanItemCount",
              (SELECT COUNT(*)::int FROM asset_loan_requests request
               WHERE request.semester_id = $1 AND request.requester_id = target.user_id
                 AND request.status IN ('PENDING', 'APPROVED')) AS "pendingLoanRequestCount"
       FROM UNNEST($2::uuid[]) AS target(user_id)`,
      [semesterId, userIds],
    );
    const summary = await this.summaries.get(semesterId);
    return result.rows.map((m) => ({ ...m, score: String(summary.members.find((s) => s.id === m.userId)?.score ?? summary.config.baseScore) }));
  }

  private normalizeMetric(metric: MemberMetricRow, showScores: boolean) {
    return {
      ...metric,
      leavePoints: showScores ? Number(metric.leavePoints) : undefined,
      score: showScores ? Number(metric.score) : undefined,
    };
  }

  private emptyMetric(userId: string, showScores: boolean) {
    return {
      userId,
      approvedLeaveCount: 0,
      pendingLeaveCount: 0,
      rejectedLeaveCount: 0,
      leavePoints: showScores ? 0 : undefined,
      score: showScores ? 0 : undefined,
      attendanceCount: 0,
      presentCount: 0,
      approvedLeaveAttendanceCount: 0,
      attendanceAlertCount: 0,
      activeLoanCount: 0,
      overdueLoanCount: 0,
      activeLoanItemCount: 0,
      pendingLoanRequestCount: 0,
    };
  }
}
