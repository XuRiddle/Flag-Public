import { canReadTeam } from './observer-policy';
import { ownAttendance } from './attendance-statistics';
import { trainingAudienceSql } from './training-audience';
import { Controller, Get, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser } from './auth';
import { assetPermissions } from './asset-permissions-policy';
import { DatabaseService } from './database.service';
import { ScoringSummaryService } from './scoring-summary.service';
import type { AuthUser } from './types';

@Controller('dashboard')
@UseGuards(AppAuthGuard)
export class DashboardController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService) {}

  @Get()
  async dashboard(@CurrentUser() user: AuthUser) {
    const assetAccess = assetPermissions(user);
    const semesterResult = await this.db.query<{
      id: string;
      name: string;
      base_volunteer_hours: string;
    }>('SELECT id, name, base_volunteer_hours FROM semesters WHERE is_active = TRUE LIMIT 1');
    const semester = semesterResult.rows[0];
    const membership = semester
      ? await this.db.query<{ member_type: AuthUser['memberType']; duty_group: string | null; position_codes: string[] }>(
          `SELECT member_type, duty_group,
             ARRAY(SELECT position_code FROM member_position_assignments
               WHERE semester_id = $1 AND user_id = $2 AND ended_at IS NULL
               ORDER BY position_code) AS position_codes
           FROM semester_memberships
           WHERE semester_id = $1 AND user_id = $2 AND is_active = TRUE`,
          [semester.id, user.id],
        )
      : { rows: [] };

    const summary = semester && user.role === 'admin' ? await this.summaries.get(semester.id) : null;
    const attendance = await ownAttendance(this.db, user.id, semester?.id ?? null);
    const ownScore = summary?.members.find((m) => m.id === user.id);
    const memberType = ownScore?.memberType ?? membership.rows[0]?.member_type ?? user.memberType;
    const score = ownScore?.score ?? 0;
    const coefficient = ownScore?.coefficient ?? 0;
    const baseHours = ownScore?.baseHours ?? 0;
    const estimatedHours = ownScore?.volunteerHours ?? 0;

    const ownLeaves = await this.db.query<{ total: string; pending: string; approved: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status = 'PENDING')::text AS pending,
              COUNT(*) FILTER (WHERE status = 'APPROVED')::text AS approved
       FROM leave_requests WHERE user_id = $1 AND ($2::uuid IS NULL OR semester_id = $2::uuid)`,
      [user.id, semester?.id ?? null],
    );

    const pendingApprovals = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM leave_requests request
       JOIN leave_request_routing_contexts routing ON routing.leave_request_id=request.id
       WHERE request.status = 'PENDING' AND request.user_id <> $2
         AND ($1='observer' OR ($1='admin' AND routing.routing_type<>'UNASSIGNED_RESERVE_SABERS') OR EXISTS (
           SELECT 1 FROM eligible_leave_request_approvers allowed
           WHERE allowed.leave_request_id = request.id AND allowed.approver_id = $2
         ))
         AND ($3::uuid IS NULL OR request.semester_id = $3::uuid)`,
      [user.role, user.id, semester?.id ?? null],
    );

    const pendingAssetApprovals = canReadTeam(user) || assetAccess.canReviewUniform || assetAccess.canDispatchUniform
      ? await this.db.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM asset_loan_requests request
           WHERE request.status IN ('PENDING', 'APPROVED')
             AND (organization_position_allows($1,'asset.uniform.review',request.requester_id,request.semester_id)
               OR organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,request.semester_id))`,
          [user.id],
        )
      : { rows: [{ count: '0' }] };
    const ownPendingAssetRequests = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM asset_loan_requests
       WHERE requester_id = $1 AND status IN ('PENDING', 'APPROVED')`,
      [user.id],
    );

    const loanResult = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM asset_loans
       WHERE borrower_id = $1 AND status IN ('BORROWED', 'PARTIAL', 'OVERDUE')`,
      [user.id],
    );
    const overdueLoans = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM asset_loans
       WHERE status <> 'RETURNED' AND due_at IS NOT NULL AND due_at < NOW()
         AND ($1::boolean OR borrower_id=$2
           OR ($3::boolean AND issued_by=$2)
           OR EXISTS (SELECT 1 FROM semesters semester WHERE semester.is_active
             AND organization_position_allows($2,'asset.loan.return.manage',asset_loans.borrower_id,semester.id)))`,
      [canReadTeam(user), user.id, user.capabilities.includes('asset.non_uniform.return_issued')],
    );
    const lowStock = canReadTeam(user) || assetAccess.canManageStock
      ? await this.db.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM asset_variants
           WHERE is_active = TRUE AND total_quantity > 0
             AND (available_quantity = 0 OR (total_quantity >= 5 AND available_quantity <= 2))`,
        )
      : { rows: [{ count: '0' }] };
    const inventory = await this.db.query<{ available: string; total: string }>(
      `SELECT COALESCE(SUM(available_quantity), 0)::text AS available,
              COALESCE(SUM(total_quantity), 0)::text AS total
       FROM asset_variants WHERE is_active = TRUE`,
    );
    const nextTraining = semester
      ? await this.db.query<{ date: string; label: string; time: string | null; location: string | null; targetGroupName: string | null }>(
          `SELECT TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS date, ts.name AS label,
                  TO_CHAR(ts.scheduled_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS time,
                  ts.location AS location, ts.target_group_name AS "targetGroupName"
           FROM training_sessions ts
           WHERE ts.semester_id = $1 AND ts.session_date >= CURRENT_DATE
             AND ts.status NOT IN ('CLOSED', 'CANCELLED')
             AND ${trainingAudienceSql('ts', '$2')}
           ORDER BY ts.session_date, ts.scheduled_at NULLS LAST LIMIT 1`,
          [semester.id, user.id],
        )
      : { rows: [] };

    return {
      semester: semester?.name ?? '未设置学期',
      ...(user.role === 'admin' ? { score,
      pendingDeduction: ownScore?.pendingDeduction ?? 0,
      volunteerHours: estimatedHours,
      baseHours,
      capAtFullHours: ownScore?.capAtFullHours ?? true,
      coefficient,
      baseScore: ownScore?.baseScore ?? 0, college: ownScore?.college ?? null } : {}),
      attendance: attendance.counts,
      memberType,
      workbench: {
        dutyGroup: user.role === 'observer' ? null : membership.rows[0]?.duty_group ?? null,
        positionCodes: user.role === 'observer' ? [] : membership.rows[0]?.position_codes ?? [],
      },
      leaves: {
        total: Number(ownLeaves.rows[0].total),
        pending: Number(ownLeaves.rows[0].pending),
        approved: Number(ownLeaves.rows[0].approved),
      },
      pendingApprovals: Number(pendingApprovals.rows[0].count),
      pendingAssetApprovals: Number(pendingAssetApprovals.rows[0].count),
      pendingAssetRequests: Number(ownPendingAssetRequests.rows[0].count),
      activeLoans: Number(loanResult.rows[0].count),
      overdueLoans: Number(overdueLoans.rows[0].count),
      lowStockVariants: Number(lowStock.rows[0].count),
      inventory: {
        available: Number(inventory.rows[0].available),
        total: Number(inventory.rows[0].total),
      },
      nextTraining: nextTraining.rows[0] ?? null,
    };
  }
}
