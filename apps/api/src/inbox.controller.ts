import { attendanceLabels, type AttendanceStatus } from './scoring-policy';
import { canReadTeam } from './observer-policy';
import { canConfigureAllSquads } from './squad-policy';
import { canReviewRoutedLeave } from './leave-routing-policy';
import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';
import { BadRequestException, Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AllowObserverSelfService, AppAuthGuard, CurrentUser } from './auth';
import { assetPermissions, canActOnUniformRequest, canManageLoanRecord, canSelfProcessUniformRequest } from './asset-permissions-policy';
import { DatabaseService } from './database.service';
import { shanghaiDateKey, shanghaiWeekStart } from './date-utils';
import {
  applyInboxReads,
  handledInboxResultIsRead,
  inboxCounts,
  inboxItemKey,
  inboxLoanScope,
  partitionInboxItems,
  sortInboxItems,
  type InboxPriority,
} from './inbox-policy';
import type { AuthUser } from './types';
import { personalAttendancePath } from './scoring-access';

class ReadInboxDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(220, { each: true })
  itemKeys!: string[];
}

type InboxType =
  | 'ATTENDANCE'
  | 'LEAVE'
  | 'UNIFORM_REQUEST'
  | 'RETURN_REQUEST'
  | 'SQUAD'
  | 'CATEGORY_PROPOSAL'
  | 'LOAN'
  | 'REGISTRATION'
  | 'ASSET_NOTE';

interface InboxItem {
  key: string;
  type: InboxType;
  category: 'APPROVAL' | 'RESULT' | 'REMINDER' | 'NOTICE';
  priority: InboxPriority;
  title: string;
  description: string;
  status: string;
  actionLabel: string;
  link: string;
  createdAt: Date | string;
  entityId: string;
  personName?: string;
  isRead?: boolean;
  isCompleted: boolean;
  completedAt?: Date | string | null;
}

@Controller('inbox')
@UseGuards(AppAuthGuard)
export class InboxController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query('filter') filter = 'all',
    @Query('type') type = '',
    @Query('search') search = '',
  ) {
    const allItems = await this.loadVisibleItems(user);
    const { current } = partitionInboxItems(allItems, shanghaiWeekStart());
    const reads = await this.loadReads(user.id, current.map((item) => item.key));
    const itemsWithRead = applyInboxReads(current, reads);
    const counts = inboxCounts(itemsWithRead);
    const keyword = search.trim().toLocaleLowerCase('zh-CN');
    const visible = itemsWithRead.filter((item) => {
      if (type && item.type !== type) return false;
      if (filter === 'unread' && item.isRead) return false;
      if (filter === 'action' && item.priority === 'INFO') return false;
      if (filter === 'notice' && item.priority !== 'INFO') return false;
      if (keyword && !`${item.title} ${item.description} ${item.personName ?? ''}`.toLocaleLowerCase('zh-CN').includes(keyword)) return false;
      return true;
    });
    return { items: visible, counts };
  }

  @Get('history')
  async history(
    @CurrentUser() user: AuthUser,
    @Query('startDate') startDate = '',
    @Query('endDate') endDate = '',
    @Query('type') type = '',
    @Query('search') search = '',
  ) {
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if ((startDate && !datePattern.test(startDate)) || (endDate && !datePattern.test(endDate))) {
      throw new BadRequestException('办理历史日期格式应为 YYYY-MM-DD');
    }
    if (startDate && endDate && startDate > endDate) {
      throw new BadRequestException('开始日期不能晚于截止日期');
    }
    const allItems = await this.loadVisibleItems(user, true);
    const { history } = partitionInboxItems(allItems, shanghaiWeekStart());
    const keyword = search.trim().toLocaleLowerCase('zh-CN');
    const visible = history.filter((item) => {
      if (type && item.type !== type) return false;
      const completedDate = shanghaiDateKey(item.completedAt ?? item.createdAt);
      if (startDate && completedDate < startDate) return false;
      if (endDate && completedDate > endDate) return false;
      if (keyword && !`${item.title} ${item.description} ${item.personName ?? ''}`.toLocaleLowerCase('zh-CN').includes(keyword)) return false;
      return true;
    });
    return { items: visible, total: visible.length };
  }

  @Get('summary')
  async summary(@CurrentUser() user: AuthUser) {
    const { current } = partitionInboxItems(await this.loadVisibleItems(user), shanghaiWeekStart());
    const reads = await this.loadReads(user.id, current.map((item) => item.key));
    return inboxCounts(applyInboxReads(current, reads));
  }

  @Post('read')
  @AllowObserverSelfService()
  async markRead(@CurrentUser() user: AuthUser, @Body() dto: ReadInboxDto) {
    const { current } = partitionInboxItems(await this.loadVisibleItems(user), shanghaiWeekStart());
    const visibleKeys = new Set(current.map((item) => item.key));
    const accepted = [...new Set(dto.itemKeys)].filter((key) => visibleKeys.has(key));
    await this.saveReads(user.id, accepted);
    return { marked: accepted.length };
  }

  @Post('read-all')
  @AllowObserverSelfService()
  async markAllRead(@CurrentUser() user: AuthUser) {
    const { current } = partitionInboxItems(await this.loadVisibleItems(user), shanghaiWeekStart());
    await this.saveReads(user.id, current.map((item) => item.key));
    return { marked: current.length };
  }

  private async loadVisibleItems(user: AuthUser, includeHistory = false) {
    if (user.role === 'observer') return [];
    const permissions = assetPermissions(user);
    const weekStart = shanghaiWeekStart().toISOString();
    const loanScope = inboxLoanScope({
      isAdmin: canReadTeam(user),
      canReviewUniform: permissions.canReviewUniform,
      canIssueNonUniform: user.capabilities.includes('asset.non_uniform.issue'),
    });
    const canViewRegistrations = user.role === 'admin'
      && user.capabilities.includes('member.manage') && user.capabilities.includes('organization.structure.manage');
    const [leaves, leaveCancellations, uniformRequests, loans, joinRequests, exitRequests, notes, proposals, registrations] = await Promise.all([
      this.db.query<any>(
        `SELECT request.id, request.user_id AS "userId", request.leave_type AS "leaveType",
                request.training_date AS "trainingDate", request.training_period AS "trainingPeriod",
                request.reason, request.status, request.review_note AS "reviewNote",routing.routing_type AS "leaveRoutingType",
                request.created_at AS "createdAt", request.updated_at AS "updatedAt",
                CASE WHEN request.status = 'CANCELLED' THEN (
                       SELECT audit.actor_id FROM audit_logs audit
                       WHERE audit.entity_type = 'leave_request' AND audit.entity_id = request.id
                         AND audit.action = 'leave.cancel' AND audit.created_at = request.updated_at
                       ORDER BY audit.id DESC LIMIT 1
                     )
                     ELSE request.reviewed_by END AS "handledBy",
                member.display_name AS "memberName",
                EXISTS (
                  SELECT 1 FROM leave_cancellation_requests approved_cancellation
                  WHERE approved_cancellation.leave_request_id = request.id
                    AND approved_cancellation.status = 'APPROVED'
                ) AS "hasApprovedCancellation",
                EXISTS (
                  SELECT 1 FROM eligible_leave_request_approvers assigned
                  WHERE assigned.leave_request_id = request.id AND assigned.approver_id = $1
                ) AS "isAssigned"
         FROM leave_requests request
         JOIN users member ON member.id = request.user_id
         JOIN leave_request_routing_contexts routing ON routing.leave_request_id=request.id
         JOIN semesters semester ON semester.id = request.semester_id
         WHERE (request.user_id = $1 OR $2::boolean OR EXISTS (
             SELECT 1 FROM eligible_leave_request_approvers assigned_scope
             WHERE assigned_scope.leave_request_id = request.id AND assigned_scope.approver_id = $1
           ))
           AND ($3::boolean OR request.status = 'PENDING' OR request.updated_at >= $4::timestamptz)`,
        [user.id, canReadTeam(user), includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT cancellation.id, cancellation.requester_id AS "requesterId",
                cancellation.status, cancellation.review_note AS "reviewNote",
                cancellation.created_at AS "createdAt", cancellation.updated_at AS "updatedAt",
                cancellation.reviewed_by AS "handledBy",
                leave_request.training_date AS "trainingDate",
                leave_request.reason, applicant.display_name AS "applicantName",routing.routing_type AS "leaveRoutingType",
                EXISTS (
                  SELECT 1 FROM eligible_leave_cancellation_request_approvers assigned
                  WHERE assigned.cancellation_request_id = cancellation.id
                    AND assigned.approver_id = $1
                ) AS "isAssigned"
         FROM leave_cancellation_requests cancellation
         JOIN leave_requests leave_request ON leave_request.id = cancellation.leave_request_id
         JOIN leave_request_routing_contexts routing ON routing.leave_request_id=leave_request.id
         JOIN users applicant ON applicant.id = cancellation.requester_id
         JOIN semesters semester ON semester.id = leave_request.semester_id
         WHERE (cancellation.requester_id = $1 OR $2::boolean OR EXISTS (
             SELECT 1 FROM eligible_leave_cancellation_request_approvers assigned_scope
             WHERE assigned_scope.cancellation_request_id = cancellation.id
               AND assigned_scope.approver_id = $1
           ))
           AND ($3::boolean OR cancellation.status = 'PENDING'
                OR cancellation.updated_at >= $4::timestamptz)`,
        [user.id, canReadTeam(user), includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT request.id, request.requester_id AS "requesterId", request.status,
                request.purpose, request.review_note AS "reviewNote",
                request.created_at AS "createdAt", request.updated_at AS "updatedAt",
                CASE WHEN request.status = 'DISPATCHED' THEN request.dispatched_by
                     WHEN request.status = 'CANCELLED' THEN (
                       SELECT audit.actor_id FROM audit_logs audit
                       WHERE audit.entity_type = 'asset_loan_request' AND audit.entity_id = request.id
                         AND audit.action = 'asset.loan_request.cancel' AND audit.created_at = request.updated_at
                       ORDER BY audit.id DESC LIMIT 1
                     )
                     ELSE request.reviewed_by END AS "handledBy",
                requester.display_name AS "requesterName", request.routing_type AS "routingType",
                EXISTS (
                  SELECT 1 FROM asset_loan_request_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.request_id = request.id AND category.overview_group IS DISTINCT FROM '礼服'
                ) AS "containsNonUniform",
                organization_position_allows($1,'asset.uniform.review',request.requester_id,request.semester_id) AS "canReview",
                organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,request.semester_id) AS "canDispatch",
                COALESCE((
                  SELECT STRING_AGG(category.name || ' ' || CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) || ' ×' || item.quantity, '、' ORDER BY category.name, variant.fit, variant.label)
                  FROM asset_loan_request_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.request_id = request.id
                ), '') AS "itemSummary"
         FROM asset_loan_requests request
         JOIN users requester ON requester.id = request.requester_id
         JOIN semesters semester ON semester.id = request.semester_id
         WHERE (request.requester_id=$1
           OR organization_position_allows($1,'asset.uniform.review',request.requester_id,request.semester_id)
           OR organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,request.semester_id))
           AND ($2::boolean OR request.status IN ('PENDING', 'APPROVED')
                OR request.updated_at >= $3::timestamptz)`,
        [user.id, includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT loan.id, loan.borrower_id AS "borrowerId", loan.issued_by AS "issuedById",
                loan.borrowed_at AS "borrowedAt", loan.due_at AS "dueAt",
                loan.returned_at AS "returnedAt", loan.updated_at AS "updatedAt", loan.status,
                (SELECT returned.returned_by FROM asset_return_events returned
                 WHERE returned.loan_id = loan.id AND returned.returned_at = loan.returned_at
                 ORDER BY returned.returned_at DESC, returned.id DESC LIMIT 1) AS "handledBy",
                loan.purpose, borrower.display_name AS "borrowerName",
                EXISTS (
                  SELECT 1 FROM asset_loan_items scope_item
                  JOIN asset_variants scope_variant ON scope_variant.id = scope_item.variant_id
                  JOIN asset_categories scope_category ON scope_category.id = scope_variant.category_id
                  WHERE scope_item.loan_id = loan.id AND scope_category.overview_group = '礼服'
                ) AS "containsUniform",
                COALESCE(STRING_AGG(category.name || ' ' || CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) || ' ×' || item.quantity, '、' ORDER BY category.name, variant.fit, variant.label), '') AS "itemSummary"
         FROM asset_loans loan
         JOIN users borrower ON borrower.id = loan.borrower_id
         JOIN asset_loan_items item ON item.loan_id = loan.id
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE ($2::boolean OR loan.borrower_id = $1 OR ($3::boolean AND loan.issued_by = $1))
           AND ($4::boolean OR loan.status <> 'RETURNED' OR loan.returned_at >= $5::timestamptz)
         GROUP BY loan.id, borrower.display_name`,
        [
          user.id,
          loanScope.canViewAll,
          loanScope.canViewIssued,
          includeHistory,
          weekStart,
        ],
      ),
      this.db.query<any>(
        `SELECT request.id, request.user_id AS "userId", request.request_type AS "requestType",
                request.status, request.note, request.created_at AS "createdAt",
                COALESCE(request.reviewed_at, request.created_at) AS "updatedAt",
                request.reviewed_by AS "handledBy",
                member.display_name AS "memberName", squad.name AS "squadName",
                EXISTS (
                  SELECT 1 FROM training_squad_captains captain
                  WHERE captain.squad_id = request.squad_id AND captain.user_id = $1 AND captain.ended_at IS NULL
                ) AS "isCaptain"
         FROM training_squad_join_requests request
         JOIN training_squads squad ON squad.id = request.squad_id
         JOIN users member ON member.id = request.user_id
         JOIN semesters semester ON semester.id = request.semester_id
         WHERE (request.user_id = $1 OR $2::boolean OR EXISTS (
             SELECT 1 FROM training_squad_captains captain_scope
             WHERE captain_scope.squad_id = request.squad_id AND captain_scope.user_id = $1 AND captain_scope.ended_at IS NULL
           ))
           AND ($3::boolean OR request.status = 'PENDING'
                OR COALESCE(request.reviewed_at, request.created_at) >= $4::timestamptz)`,
        [user.id, canReadTeam(user) || canConfigureAllSquads(user), includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT request.id, request.status, request.reason, request.created_at AS "createdAt",
                COALESCE(request.reviewed_at, request.created_at) AS "updatedAt",
                request.reviewed_by AS "handledBy",
                membership.user_id AS "userId", member.display_name AS "memberName",
                squad.name AS "squadName",
                EXISTS (
                  SELECT 1 FROM training_squad_captains captain
                  WHERE captain.squad_id = membership.squad_id AND captain.user_id = $1 AND captain.ended_at IS NULL
                ) AS "isCaptain"
         FROM training_squad_exit_requests request
         JOIN training_squad_memberships membership ON membership.id = request.membership_id
         JOIN training_squads squad ON squad.id = membership.squad_id
         JOIN users member ON member.id = membership.user_id
         JOIN semesters semester ON semester.id = membership.semester_id
         WHERE (membership.user_id = $1 OR $2::boolean OR EXISTS (
             SELECT 1 FROM training_squad_captains captain_scope
             WHERE captain_scope.squad_id = membership.squad_id AND captain_scope.user_id = $1 AND captain_scope.ended_at IS NULL
           ))
           AND ($3::boolean OR request.status = 'PENDING'
                OR COALESCE(request.reviewed_at, request.created_at) >= $4::timestamptz)`,
        [user.id, canReadTeam(user) || canConfigureAllSquads(user), includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT note.id, note.content, note.status, note.created_at AS "createdAt",
                COALESCE(note.deleted_at, note.resolved_at, note.created_at) AS "updatedAt",
                CASE WHEN note.status = 'DELETED' THEN note.deleted_by
                     ELSE note.resolved_by END AS "handledBy",
                creator.display_name AS "creatorName", category.name AS "categoryName",
                CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) AS "variantLabel"
         FROM asset_variant_notes note
         JOIN users creator ON creator.id = note.created_by
         JOIN asset_variants variant ON variant.id = note.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE ($1::boolean OR note.status = 'OPEN'
                OR COALESCE(note.deleted_at, note.resolved_at, note.created_at) >= $2::timestamptz)
         ORDER BY note.created_at DESC
         LIMIT 1000`,
        [includeHistory, weekStart],
      ),
      canReadTeam(user) || permissions.canProposeCategory || permissions.canReviewCategory
        ? this.db.query<any>(
            `SELECT proposal.id, proposal.proposed_by AS "proposedBy", proposal.name,
                    proposal.reason, proposal.status, proposal.review_note AS "reviewNote",
                    proposal.created_at AS "createdAt", proposal.updated_at AS "updatedAt",
                    proposal.reviewed_by AS "handledBy",
                    proposer.display_name AS "proposerName"
             FROM asset_category_proposals proposal
             JOIN users proposer ON proposer.id = proposal.proposed_by
             JOIN semesters semester ON semester.id = proposal.semester_id
             WHERE ($2::boolean OR proposal.proposed_by = $1)
               AND ($3::boolean OR proposal.status = 'PENDING'
                    OR proposal.updated_at >= $4::timestamptz)`,
            [user.id, canReadTeam(user) || permissions.canReviewCategory, includeHistory, weekStart],
          )
        : Promise.resolve({ rows: [] as any[] }),
      canViewRegistrations
        ? this.db.query<any>(
            `SELECT id, student_no, display_name, status, review_note, updated_at,
                    CASE WHEN reviewed_at = updated_at THEN reviewed_by ELSE (
                      SELECT audit.actor_id FROM audit_logs audit
                      WHERE audit.entity_type = 'registration_application' AND audit.entity_id = application.id
                        AND audit.action = 'registration.reset' AND audit.created_at = application.updated_at
                      ORDER BY audit.id DESC LIMIT 1
                    ) END AS "handledBy"
             FROM registration_applications application
             WHERE $1::boolean OR status = 'PENDING' OR updated_at >= $2::timestamptz`,
            [includeHistory, weekStart],
          )
        : Promise.resolve({ rows: [] as any[] }),
    ]);

    const [returnRequests, reminders] = await Promise.all([
      this.db.query<any>(
        `SELECT request.id, request.loan_id AS "loanId", request.requester_id AS "requesterId",
                request.status, request.note, request.review_note AS "reviewNote",
                request.created_at AS "createdAt", request.updated_at AS "updatedAt",
                request.reviewed_by AS "reviewedBy", request.completed_by AS "completedBy",
                borrower.display_name AS "borrowerName",loan.purpose,
                EXISTS(SELECT 1 FROM semesters term WHERE term.is_active
                  AND organization_position_allows($1,'asset.uniform.review',request.requester_id,term.id)) AS "canReview",
                EXISTS(SELECT 1 FROM semesters term WHERE term.is_active
                  AND organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,term.id)) AS "canReceive"
         FROM asset_loan_return_requests request
         JOIN asset_loans loan ON loan.id = request.loan_id
         JOIN users borrower ON borrower.id = request.requester_id
         WHERE (request.requester_id=$1 OR EXISTS(SELECT 1 FROM semesters term WHERE term.is_active AND (
           organization_position_allows($1,'asset.uniform.review',request.requester_id,term.id)
           OR organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,term.id))))
           AND ($2::boolean OR request.status IN ('PENDING', 'APPROVED')
                OR request.updated_at >= $3::timestamptz)
         ORDER BY request.created_at DESC LIMIT 1000`,
        [user.id, includeHistory, weekStart],
      ),
      this.db.query<any>(
        `SELECT reminder.id, reminder.loan_id AS "loanId", reminder.created_at AS "createdAt",
                loan.status AS "loanStatus", loan.returned_at AS "returnedAt",
                loan.purpose, sender.display_name AS "senderName"
         FROM asset_loan_reminders reminder
         JOIN asset_loans loan ON loan.id = reminder.loan_id
         JOIN users sender ON sender.id = reminder.sent_by
         WHERE reminder.borrower_id = $1
           AND ($2::boolean OR loan.status <> 'RETURNED' OR loan.returned_at >= $3::timestamptz)
         ORDER BY reminder.created_at DESC LIMIT 1000`,
        [user.id, includeHistory, weekStart],
      ),
    ]);
    const items: InboxItem[] = [];
    const attendance = await this.db.query(`SELECT ar.id, ar.status, ar.score_points::float8 AS points,
      ts.name, ts.session_date, ts.status AS session_status, ts.finalized_at, ts.cancellation_reason,
      GREATEST(ar.notified_at, ts.finalized_at, ts.cancelled_at) AS revision
      FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
      WHERE ar.user_id = $1 AND ar.notified_at IS NOT NULL
        AND ($2::boolean OR (ts.finalized_at IS NULL AND ts.status <> 'CANCELLED')
          OR GREATEST(ar.notified_at, ts.finalized_at, ts.cancelled_at) >= $3::timestamptz)`,
    [user.id, includeHistory, weekStart]);
    for (const row of attendance.rows) {
      const cancelled = row.session_status === 'CANCELLED';
      const state = cancelled ? 'CANCELLED' : row.finalized_at ? 'FINALIZED' : 'PENDING';
      const scoring = user.role !== 'admin' ? (cancelled ? '场次已取消，本场不再计入考勤统计' : row.finalized_at ? '本场考勤已确认' : '考勤已更新，封账前可由负责人核对')
        : cancelled ? '场次已取消，待入账加减分已清除，原扣分已返还'
        : row.points < 0 ? (row.finalized_at ? '已正式扣分 ' : '预扣分 ') + (-row.points) + ' 分'
          : row.points > 0 ? (row.finalized_at ? '已正式加分 ' : '待入账加分 ') + row.points + ' 分' : '本场无加减分';
      items.push({ key: inboxItemKey('attendance', row.id, state + '-' + row.status, row.revision),
        type: 'ATTENDANCE', category: 'RESULT', priority: 'INFO',
        title: cancelled ? '训练已取消' : row.finalized_at ? '场次已封账，考勤已确认' : '考勤记录已更新',
        description: this.dateOnly(row.session_date) + ' · ' + row.name + ' · '
          + attendanceLabels[row.status as AttendanceStatus] + ' · ' + scoring
          + (cancelled ? ' · ' + row.cancellation_reason : ''),
        status: state, actionLabel: user.role === 'admin' ? '查看分数' : '查看考勤',
        link: personalAttendancePath(user),
        createdAt: row.revision, entityId: row.id,
        isCompleted: state !== 'PENDING', completedAt: state !== 'PENDING' ? row.revision : null });
    }
    for (const row of registrations.rows) {
      const pending = row.status === 'PENDING';
      items.push({
        key: inboxItemKey('registration', row.id, row.status, row.updated_at),
        type: 'REGISTRATION', category: pending ? 'APPROVAL' : 'RESULT', priority: pending ? 'ACTION' : 'INFO',
        title: pending ? `${row.display_name}的注册申请待审核` : `${row.display_name}的注册申请${row.status === 'APPROVED' ? '已通过' : '已退回'}`,
        description: `${row.student_no}${row.review_note ? ` · ${row.review_note}` : ''}`,
        status: row.status, actionLabel: pending ? '核验注册' : '查看申请',
        link: `/registrations?search=${encodeURIComponent(row.student_no)}`,
        createdAt: row.updated_at, entityId: row.id, personName: row.display_name,
        isCompleted: !pending, completedAt: pending ? null : row.updated_at,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, pending),
      });
    }
    for (const row of leaves.rows) {
      if (row.status === 'CANCELLED' && row.hasApprovedCancellation) continue;
      const own = row.userId === user.id;
      const canAct = row.status === 'PENDING' && canReviewRoutedLeave(user.role === 'admin', row.isAssigned, own, row.leaveRoutingType);
      const isCompleted = row.status !== 'PENDING';
      items.push({
        key: inboxItemKey('leave', row.id, row.status, row.updatedAt),
        type: 'LEAVE', category: canAct ? 'APPROVAL' : own && row.status !== 'PENDING' ? 'RESULT' : 'NOTICE',
        priority: canAct ? 'ACTION' : 'INFO',
        title: canAct ? `${row.memberName}的训练请假待审批` : `训练请假${this.statusLabel(row.status)}`,
        description: `${this.dateOnly(row.trainingDate)} · ${row.reason}${row.reviewNote ? ` · ${row.reviewNote}` : ''}`,
        status: row.status, actionLabel: canAct ? '前往审批' : '查看请假', link: '/leaves',
        createdAt: row.createdAt, entityId: row.id, personName: row.memberName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of leaveCancellations.rows) {
      const own = row.requesterId === user.id;
      const canAct = row.status === 'PENDING' && canReviewRoutedLeave(user.role === 'admin', row.isAssigned, own, row.leaveRoutingType);
      const isCompleted = row.status !== 'PENDING';
      items.push({
        key: inboxItemKey('leave-cancellation', row.id, row.status, row.updatedAt),
        type: 'LEAVE', category: canAct ? 'APPROVAL' : own && row.status !== 'PENDING' ? 'RESULT' : 'NOTICE',
        priority: canAct ? 'ACTION' : 'INFO',
        title: canAct ? `${row.applicantName}的销假申请待审批` : `销假申请${this.statusLabel(row.status)}`,
        description: `${this.dateOnly(row.trainingDate)} · ${row.reason}${row.reviewNote ? ` · ${row.reviewNote}` : ''}`,
        status: row.status, actionLabel: canAct ? '处理销假' : '查看请假', link: '/leaves',
        createdAt: row.createdAt, entityId: row.id, personName: row.applicantName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of uniformRequests.rows) {
      const own = row.requesterId === user.id;
      const canReview = row.status === 'PENDING' && (own
        ? canSelfProcessUniformRequest(user, row.containsNonUniform)
        : Boolean(row.canReview));
      const canDispatch = row.status === 'APPROVED' && (own
        ? canSelfProcessUniformRequest(user, row.containsNonUniform)
        : Boolean(row.canDispatch));
      const canAct = canReview || canDispatch;
      const isCompleted = !['PENDING', 'APPROVED'].includes(row.status);
      items.push({
        key: inboxItemKey('uniform', row.id, row.status, row.updatedAt),
        type: 'UNIFORM_REQUEST', category: canAct ? 'APPROVAL' : own && !['PENDING', 'APPROVED'].includes(row.status) ? 'RESULT' : 'NOTICE',
        priority: canAct ? 'ACTION' : 'INFO',
        title: canReview ? `${row.requesterName}的物资申请待审批` : canDispatch ? `${row.requesterName}的物资待出库` : `物资借用申请${this.statusLabel(row.status)}`,
        description: `${row.itemSummary || row.purpose} · ${row.purpose}${row.reviewNote ? ` · ${row.reviewNote}` : ''}`,
        status: row.status, actionLabel: canDispatch ? '前往出库' : canReview ? '前往审批' : '查看申请', link: isCompleted ? '/asset-borrow?history=borrow' : '/asset-borrow',
        createdAt: row.createdAt, entityId: row.id, personName: row.requesterName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, row.status === 'PENDING' || canAct),
      });
    }

    for (const row of loans.rows) {
      const isCompleted = row.status === 'RETURNED';
      const overdue = !isCompleted && row.dueAt && new Date(row.dueAt).getTime() < Date.now();
      const canManage = !isCompleted && canManageLoanRecord(user, row.issuedById === user.id, row.containsUniform);
      items.push({
        key: inboxItemKey('loan', row.id, overdue ? 'OVERDUE' : row.status,
          row.status === 'PARTIAL' ? row.updatedAt : row.returnedAt ?? row.dueAt ?? row.borrowedAt),
        type: 'LOAN', category: isCompleted ? 'RESULT' : overdue ? 'REMINDER' : 'NOTICE', priority: overdue ? 'URGENT' : canManage ? 'ACTION' : 'INFO',
        title: isCompleted ? `${row.borrowerName}的物资借用已归还` : overdue ? `${row.borrowerName}有逾期未归还物资` : canManage ? `${row.borrowerName}的物资待归还` : '你有尚未归还的物资',
        description: `${row.itemSummary || row.purpose}${row.dueAt ? ` · 应还 ${this.dateOnly(row.dueAt)}` : ''}`,
        status: overdue ? 'OVERDUE' : row.status, actionLabel: canManage ? '办理归还' : '查看借用', link: isCompleted ? '/asset-return?history=return' : '/asset-return',
        createdAt: row.borrowedAt, entityId: row.id, personName: row.borrowerName,
        isCompleted, completedAt: row.returnedAt,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of returnRequests.rows) {
      const own = row.requesterId === user.id;
      const canReview = row.status === 'PENDING' && row.canReview && (!own || user.role === 'admin');
      const canReceive = row.status === 'APPROVED' && row.canReceive;
      const canAct = canReview || canReceive;
      const isCompleted = !['PENDING', 'APPROVED'].includes(row.status);
      items.push({
        key: inboxItemKey('return-request', row.id, row.status, row.updatedAt),
        type: 'RETURN_REQUEST', category: canAct ? 'APPROVAL' : isCompleted ? 'RESULT' : 'NOTICE',
        priority: canAct ? 'ACTION' : 'INFO',
        title: canReview ? `${row.borrowerName}申请归还物资`
          : canReceive ? `${row.borrowerName}的物资待核对入库`
            : `归还申请${({ PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回', COMPLETED: '已入库', SUPERSEDED: '已由直接归还替代' } as Record<string, string>)[row.status] ?? row.status}`,
        description: `${row.purpose}${row.note ? ` · ${row.note}` : ''}${row.reviewNote ? ` · ${row.reviewNote}` : ''}`,
        status: row.status, actionLabel: canReview ? '审批归还' : canReceive ? '核对入库' : '查看归还',
        link: '/asset-return', createdAt: row.createdAt,
        entityId: row.id, personName: row.borrowerName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.completedBy ?? row.reviewedBy, !isCompleted),
      });
    }

    for (const row of reminders.rows) {
      const isCompleted = row.loanStatus === 'RETURNED';
      items.push({
        key: inboxItemKey('loan-reminder', row.id, 'SENT', row.createdAt),
        type: 'LOAN', category: isCompleted ? 'RESULT' : 'REMINDER', priority: isCompleted ? 'INFO' : 'ACTION',
        title: isCompleted ? '物资归还提醒已完成' : '请及时归还借用物资',
        description: `${row.purpose} · ${row.senderName}发送归还提醒`,
        status: isCompleted ? 'RETURNED' : 'OPEN', actionLabel: '查看借用',
        link: '/asset-return', createdAt: row.createdAt,
        entityId: row.loanId, isCompleted, completedAt: isCompleted ? row.returnedAt : null,
      });
    }

    for (const row of joinRequests.rows) {
      const own = row.userId === user.id;
      const canAct = row.status === 'PENDING' && ((row.requestType === 'INVITATION' && own) || (row.requestType === 'APPLICATION' && !own
        && (canConfigureAllSquads(user) || (user.capabilities.includes('organization.squad.manage') && row.isCaptain))));
      const isCompleted = row.status !== 'PENDING';
      const resultLabel = row.status === 'CANCELLED' && row.handledBy !== row.userId ? '已结束' : this.statusLabel(row.status);
      items.push({
        key: inboxItemKey('squad-join', row.id, row.status, row.updatedAt), type: 'SQUAD',
        category: canAct ? 'APPROVAL' : own && row.status !== 'PENDING' ? 'RESULT' : 'NOTICE', priority: canAct ? 'ACTION' : 'INFO',
        title: canAct ? (row.requestType === 'INVITATION' ? `${row.squadName}邀请你加入分队` : `${row.memberName}申请加入${row.squadName}`) : `分队加入请求${resultLabel}`,
        description: row.note || `${row.memberName} · ${row.squadName}`, status: row.status,
        actionLabel: canAct ? '处理请求' : '查看分队', link: '/squads', createdAt: row.createdAt, entityId: row.id, personName: row.memberName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of exitRequests.rows) {
      const own = row.userId === user.id;
      const canAct = row.status === 'PENDING' && !own
        && (canConfigureAllSquads(user) || (user.capabilities.includes('organization.squad.manage') && row.isCaptain));
      const isCompleted = row.status !== 'PENDING';
      const resultLabel = row.status === 'CANCELLED' && row.handledBy !== row.userId ? '已结束' : this.statusLabel(row.status);
      items.push({
        key: inboxItemKey('squad-exit', row.id, row.status, row.updatedAt), type: 'SQUAD',
        category: canAct ? 'APPROVAL' : own && row.status !== 'PENDING' ? 'RESULT' : 'NOTICE', priority: canAct ? 'ACTION' : 'INFO',
        title: canAct ? `${row.memberName}申请退出${row.squadName}` : `退队申请${resultLabel}`,
        description: row.reason, status: row.status, actionLabel: canAct ? '处理申请' : '查看分队', link: '/squads',
        createdAt: row.createdAt, entityId: row.id, personName: row.memberName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of proposals.rows) {
      const own = row.proposedBy === user.id;
      const canAct = row.status === 'PENDING' && !own && permissions.canReviewCategory;
      const isCompleted = row.status !== 'PENDING';
      items.push({
        key: inboxItemKey('category-proposal', row.id, row.status, row.updatedAt), type: 'CATEGORY_PROPOSAL',
        category: canAct ? 'APPROVAL' : own && row.status !== 'PENDING' ? 'RESULT' : 'NOTICE', priority: canAct ? 'ACTION' : 'INFO',
        title: canAct ? `${row.proposerName}提议新增“${row.name}”` : `物资类别提议${this.statusLabel(row.status)}`,
        description: `${row.reason}${row.reviewNote ? ` · ${row.reviewNote}` : ''}`, status: row.status,
        actionLabel: canAct ? '前往审批' : '查看提议', link: '/assets', createdAt: row.createdAt, entityId: row.id, personName: row.proposerName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }

    for (const row of notes.rows) {
      const isCompleted = row.status !== 'OPEN';
      items.push({
        key: inboxItemKey('asset-note', row.id, row.status, row.updatedAt), type: 'ASSET_NOTE', category: isCompleted ? 'RESULT' : 'NOTICE', priority: 'INFO',
        title: isCompleted
          ? `${row.categoryName} ${row.variantLabel}待办${row.status === 'DELETED' ? '已删除' : '已处理'}`
          : `${row.categoryName} ${row.variantLabel}有待处理事项`,
        description: `${row.content} · ${row.creatorName}`,
        status: row.status, actionLabel: '查看仓库', link: '/assets', createdAt: row.createdAt, entityId: row.id, personName: row.creatorName,
        isCompleted, completedAt: isCompleted ? row.updatedAt : null,
        isRead: handledInboxResultIsRead(user.id, row.handledBy, !isCompleted),
      });
    }
    return sortInboxItems(items);
  }

  private async loadReads(userId: string, keys: string[]) {
    if (!keys.length) return new Set<string>();
    const result = await this.db.query<{ item_key: string }>(
      'SELECT item_key FROM notification_reads WHERE user_id = $1 AND item_key = ANY($2::varchar[])',
      [userId, keys],
    );
    return new Set(result.rows.map((row) => row.item_key));
  }

  private async saveReads(userId: string, keys: string[]) {
    if (!keys.length) return;
    await this.db.query(
      `INSERT INTO notification_reads(user_id, item_key)
       SELECT $1, key FROM UNNEST($2::varchar[]) AS key
       ON CONFLICT (user_id, item_key)
       DO UPDATE SET read_at = NOW(), updated_at = NOW()`,
      [userId, keys],
    );
  }

  private statusLabel(status: string) {
    return ({ PENDING: '待处理', APPROVED: '已批准', ACCEPTED: '已通过', DISPATCHED: '已出库', REJECTED: '已驳回', CANCELLED: '已撤销' } as Record<string, string>)[status] ?? status;
  }

  private dateOnly(value: Date | string) {
    return new Date(value).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  }
}
