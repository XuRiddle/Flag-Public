import { assertLeaveSessionMutable } from './session-settlement';
import { trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import { canReadTeam } from './observer-policy';
import { ScoringConfigService } from './scoring-config.service';
import { snapshotLeavePoints, trainingLeaveRule } from './volunteer-policy';
import { trainingPeriodLabels, type TrainingLeaveRule, type TrainingPeriod } from './training-policy';
import { assertNoManualIncident } from './deduction-duplicates';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import type { DatabaseError, PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { DatabaseService } from './database.service';
import { shanghaiToday } from './date-utils';
import {
  canReviewRoutedLeave,
  leaveRoutingLabel,
  organizationLeaveRoutingType,
  type LeaveApproverType,
  type LeaveRoutingType,
} from './leave-routing-policy';
import { leaveBelongsInHistory, leaveCancellationMode, type LeaveStatus } from './leave-workflow-policy';
import type { AuthUser, MemberType } from './types';

const leaveTypes = ['PUBLIC', 'PRIVATE', 'SICK', 'PERSONAL'] as const;

class CreateLeaveDto {
  @IsUUID()
  trainingSessionId!: string;
  @IsIn(leaveTypes)
  leaveType!: (typeof leaveTypes)[number];

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  trainingDate?: string;

  @IsString()
  @MinLength(4)
  @MaxLength(500)
  reason!: string;
}

class ReviewLeaveDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

class ReviewLeaveCancellationDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

interface LeaveDetailRow {
  id: string;
  user_id: string;
  semester_id: string;
  approver_id: string | null;
  leave_type: string;
  training_date: string;
  training_period: TrainingPeriod;
  leave_rule_snapshot: TrainingLeaveRule | null;
  training_session_id: string | null;
  reason: string;
  status: string;
  review_note: string | null;
  member_type: MemberType;
  semester_status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';
  effective_routing_type: LeaveRoutingType;
}

interface LeaveCancellationDetailRow extends LeaveDetailRow {
  cancellation_id: string;
  cancellation_status: 'PENDING' | 'APPROVED' | 'REJECTED';
  cancellation_requester_id: string;
  is_assigned: boolean;
}

interface RoutingApprover {
  id: string;
  displayName: string;
  approverType: LeaveApproverType;
}

interface LeaveRouting {
  routingType: LeaveRoutingType;
  routingLabel: string;
  approvers: RoutingApprover[];
  blockingReason: string | null;
}

@Controller('leaves')
@UseGuards(AppAuthGuard)
export class LeavesController {
  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  private async trainingForDate(runner: Pick<DatabaseService, 'query'>, semesterId: string, date: string,
    sessionId: string | null, userId: string) {
    const rows = (await runner.query<{ name: string; training_period: TrainingPeriod; scheduled_at: string | null; leave_rule_snapshot: TrainingLeaveRule | null }>(
      `SELECT ts.name,CASE WHEN ts.session_type='TASK' THEN NULL ELSE ts.training_period END AS training_period,ts.scheduled_at,ts.leave_rule_snapshot FROM training_sessions ts
       WHERE ts.semester_id=$1 AND ts.session_date=$2 AND (ts.session_type='TRAINING' OR ts.id=$3) AND ts.status<>'CANCELLED'
         AND ($3::uuid IS NULL OR ts.id=$3) AND ${trainingAudienceSql('ts', '$4')}
       ORDER BY ts.created_at,ts.id`, [semesterId, date, sessionId, userId],
    )).rows;
    if (rows.length > 1) throw new BadRequestException('这条旧请假未关联具体场次，且当天有多场训练，请先由负责人核对关联');
    return rows[0] ?? null;
  }

  @Get('training-options')
  async trainingOptions(@CurrentUser() user: AuthUser) {
    const result = await this.db.query(
      `SELECT ts.id,ts.name,TO_CHAR(ts.session_date,'YYYY-MM-DD') AS "sessionDate",ts.training_period AS "trainingPeriod",ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",ts.location,
              ts.target_group_name AS "targetGroupName",ts.target_group_id AS "targetGroupId"
       FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id AND s.is_active=TRUE AND s.status='ACTIVE'
       WHERE ts.session_type='TRAINING' AND ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL
         AND ts.session_date BETWEEN s.starts_on AND s.ends_on
         AND ${trainingAudienceSql('ts', '$1')}
         AND NOT EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.user_id=$1 AND lr.status<>'CANCELLED' AND (lr.training_session_id=ts.id OR (lr.training_session_id IS NULL AND lr.semester_id=ts.semester_id AND lr.training_date=ts.session_date)))
       ORDER BY ts.session_date,ts.scheduled_at,ts.id`, [user.id],
    );
    return result.rows;
  }

  private validateSemesterDate(trainingDate: string, startsOn: string, endsOn: string) {
    if (trainingDate < startsOn || trainingDate > endsOn) {
      throw new BadRequestException(`请假日期必须在所属学期内（${startsOn} 至 ${endsOn}）`);
    }
  }

  @Get('routing-context')
  async routingContext(@CurrentUser() user: AuthUser,
    @Query('trainingSessionId', new ParseUUIDPipe({ optional: true })) trainingSessionId?: string) {
    const membership = await this.db.query<{ semester_id: string; member_type: MemberType; starts_on: string; ends_on: string }>(
      `SELECT s.id AS semester_id, sm.member_type,
              TO_CHAR(s.starts_on, 'YYYY-MM-DD') AS starts_on, TO_CHAR(s.ends_on, 'YYYY-MM-DD') AS ends_on
       FROM semesters s
       JOIN semester_memberships sm
         ON sm.semester_id = s.id AND sm.user_id = $1 AND sm.is_active = TRUE
       WHERE s.is_active = TRUE AND s.status = 'ACTIVE'
       LIMIT 1`,
      [user.id],
    );
    const current = membership.rows[0];
    if (!current) {
      return {
        available: false,
        startsOn: null,
        endsOn: null,
        routingType: null,
        routingLabel: '当前学期未开放',
        eligibleApproverNames: [],
        isLegacyFallback: false,
        blockingReason: '当前学期未开放新的请假申请',
      };
    }

    const routing = await this.db.transaction(async (client) => {
      if (trainingSessionId) {
        const eligible = await client.query(`SELECT 1 FROM training_sessions ts WHERE ts.id=$1 AND ts.semester_id=$2
          AND ts.session_type='TRAINING' AND ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL
          AND ${trainingAudienceSql('ts', '$3')}`, [trainingSessionId, current.semester_id, user.id]);
        if (!eligible.rowCount) throw new BadRequestException('请选择本人可参加的有效训练场次');
      }
      return this.resolveRouting(client, current.semester_id, user.id, current.member_type, trainingSessionId);
    });
    return {
      available: routing.blockingReason === null,
      startsOn: current.starts_on,
      endsOn: current.ends_on,
      routingType: routing.routingType,
      routingLabel: routing.routingLabel,
      eligibleApproverNames: routing.approvers.map((approver) => approver.displayName),
      isLegacyFallback: routing.routingType === 'LEGACY_RELATION',
      blockingReason: routing.blockingReason,
    };
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const result = await this.db.query(
      `SELECT lr.id, lr.user_id AS "userId", lr.leave_type AS "leaveType", TO_CHAR(lr.training_date, 'YYYY-MM-DD') AS "trainingDate",
              CASE WHEN linked_training.session_type='TASK' THEN 'TASK' ELSE lr.training_period END AS "trainingPeriod", lr.training_session_id AS "trainingSessionId",
              linked_training.name AS "trainingName", linked_training.scheduled_at AS "scheduledAt", linked_training.ends_at AS "endsAt", lr.reason, lr.status,
              EXISTS (SELECT 1 FROM training_sessions ts WHERE ts.finalized_at IS NOT NULL AND
                (ts.id = lr.training_session_id OR (lr.training_session_id IS NULL AND ts.semester_id = lr.semester_id
                  AND ts.session_date = lr.training_date AND ts.session_type = 'TRAINING'
                  AND ${trainingAudienceSql('ts', 'lr.user_id')}))) AS "sessionFinalized",
              lr.review_note AS "reviewNote", lr.reviewed_at AS "reviewedAt",
              lr.created_at AS "createdAt", u.username, u.display_name AS "displayName",
              COALESCE(reviewer.display_name, approver.display_name) AS "approverName",
              CASE WHEN lr.status='PENDING' OR cancellation.status='PENDING'
                THEN effective_routing.routing_type ELSE lr.routing_type END AS "routingType",
              COALESCE(route.approver_names, '') AS "eligibleApproverNamesText",
              cancellation.id AS "cancellationRequestId",
              cancellation.status AS "cancellationRequestStatus",
              cancellation.review_note AS "cancellationReviewNote",
              cancellation.created_at AS "cancellationRequestedAt",
              cancellation.reviewed_at AS "cancellationReviewedAt",
              cancellation.reviewer_name AS "cancellationReviewerName",
              COALESCE(cancellation_route.approver_names, '') AS "cancellationApproverNamesText",
              (
                lr.status = 'PENDING' AND lr.user_id <> $1
                AND (($2::boolean AND effective_routing.routing_type<>'UNASSIGNED_RESERVE_SABERS') OR EXISTS (
                  SELECT 1 FROM eligible_leave_request_approvers allowed
                  WHERE allowed.leave_request_id = lr.id AND allowed.approver_id = $1
                ))
              ) AS "canReview",
              (
                cancellation.status = 'PENDING' AND cancellation.requester_id <> $1
                AND (($2::boolean AND effective_routing.routing_type<>'UNASSIGNED_RESERVE_SABERS') OR EXISTS (
                  SELECT 1 FROM eligible_leave_cancellation_request_approvers allowed_cancellation
                  WHERE allowed_cancellation.cancellation_request_id = cancellation.id
                    AND allowed_cancellation.approver_id = $1
                ))
              ) AS "canReviewCancellation"
       FROM leave_requests lr
       JOIN users u ON u.id = lr.user_id
       JOIN leave_request_routing_contexts effective_routing ON effective_routing.leave_request_id=lr.id
       LEFT JOIN training_sessions linked_training ON linked_training.id = lr.training_session_id
       LEFT JOIN users approver ON approver.id = lr.approver_id
       LEFT JOIN users reviewer ON reviewer.id = lr.reviewed_by
       LEFT JOIN LATERAL (
         SELECT STRING_AGG(candidate.display_name, '、' ORDER BY candidate.display_name) AS approver_names
         FROM eligible_leave_request_approvers lra
         JOIN users candidate ON candidate.id = lra.approver_id
         WHERE lra.leave_request_id = lr.id
       ) route ON TRUE
       LEFT JOIN LATERAL (
         SELECT request.id, request.requester_id, request.status, request.review_note,
                request.created_at, request.reviewed_at, cancellation_reviewer.display_name AS reviewer_name
         FROM leave_cancellation_requests request
         LEFT JOIN users cancellation_reviewer ON cancellation_reviewer.id = request.reviewed_by
         WHERE request.leave_request_id = lr.id
         ORDER BY request.created_at DESC, request.id DESC
         LIMIT 1
       ) cancellation ON TRUE
       LEFT JOIN LATERAL (
         SELECT STRING_AGG(candidate.display_name, '、' ORDER BY candidate.display_name) AS approver_names
         FROM eligible_leave_cancellation_request_approvers assignment
         JOIN users candidate ON candidate.id = assignment.approver_id
         WHERE assignment.cancellation_request_id = cancellation.id
       ) cancellation_route ON TRUE
       WHERE lr.user_id = $1 OR $2::boolean OR EXISTS (
         SELECT 1 FROM eligible_leave_request_approvers visible
         WHERE visible.leave_request_id = lr.id AND visible.approver_id = $1
       ) OR EXISTS (
         SELECT 1
         FROM leave_cancellation_requests visible_cancellation
         JOIN eligible_leave_cancellation_request_approvers visible_assignment
           ON visible_assignment.cancellation_request_id = visible_cancellation.id
         WHERE visible_cancellation.leave_request_id = lr.id
           AND visible_assignment.approver_id = $1
       )
       ORDER BY CASE WHEN lr.status = 'PENDING' THEN 0 ELSE 1 END,
                lr.training_date DESC, lr.created_at DESC`,
      [user.id, canReadTeam(user)],
    );
    const today = shanghaiToday();
    return result.rows.map((row) => ({
      ...row,
      routingLabel: leaveRoutingLabel(row.routingType as LeaveRoutingType),
      isLegacyRouting: row.routingType === 'LEGACY_RELATION',
      canReview: user.role !== 'observer' && !row.sessionFinalized && row.canReview,
      canReviewCancellation: user.role !== 'observer' && !row.sessionFinalized && row.canReviewCancellation,
      eligibleApproverNames: row.eligibleApproverNamesText
        ? String(row.eligibleApproverNamesText).split('、')
        : [],
      cancellationApproverNames: row.cancellationApproverNamesText
        ? String(row.cancellationApproverNamesText).split('、')
        : [],
      isHistory: leaveBelongsInHistory(
        row.status as LeaveStatus,
        String(row.trainingDate),
        today,
      ),
      canCancelDirectly: user.role !== 'observer' && !row.sessionFinalized && row.userId === user.id
        && leaveCancellationMode(row.status as LeaveStatus) === 'DIRECT'
        && String(row.trainingDate) >= today,
      canRequestCancellation: user.role !== 'observer' && !row.sessionFinalized && row.userId === user.id
        && leaveCancellationMode(row.status as LeaveStatus) === 'REQUEST'
        && String(row.trainingDate) >= today
        && row.cancellationRequestStatus !== 'PENDING',
      eligibleApproverNamesText: undefined,
      cancellationApproverNamesText: undefined,
    }));
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateLeaveDto) {
    try {
      const created = await this.db.transaction(async (client) => {
        const semester = await client.query<{ id: string; member_type: MemberType; starts_on: string; ends_on: string }>(
          `SELECT s.id, sm.member_type,
                  TO_CHAR(s.starts_on, 'YYYY-MM-DD') AS starts_on, TO_CHAR(s.ends_on, 'YYYY-MM-DD') AS ends_on
           FROM semesters s
           JOIN semester_memberships sm
             ON sm.semester_id = s.id AND sm.user_id = $1 AND sm.is_active = TRUE
           WHERE s.is_active = TRUE AND s.status = 'ACTIVE' LIMIT 1 FOR UPDATE OF s`,
          [user.id],
        );
        const current = semester.rows[0];
        if (!current) throw new BadRequestException('当前学期未开放新的请假申请');
        const training = (await client.query<{ session_date: string; training_period: TrainingPeriod; leave_rule_snapshot: TrainingLeaveRule | null; available: boolean }>(
          `SELECT TO_CHAR(ts.session_date,'YYYY-MM-DD') AS session_date,ts.training_period,ts.leave_rule_snapshot,
             ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL AS available
           FROM training_sessions ts WHERE ts.id=$1 AND ts.semester_id=$2 AND ts.session_type='TRAINING'
             AND ${trainingAudienceSql('ts', '$3')} AND ${outsideDeparturePeriodSql('ts', '$3', true)}
             FOR SHARE OF ts`, [dto.trainingSessionId, current.id, user.id],
        )).rows[0];
        if (!training || !training.available) throw new BadRequestException('请选择当前学期已发布且未关闭、未封账、未取消的本人训练场次');
        if (dto.trainingDate && dto.trainingDate !== training.session_date) throw new BadRequestException('请假日期与所选训练场次不一致');
        this.validateSemesterDate(training.session_date, current.starts_on, current.ends_on);
        const policy = await this.policies.get(current.id, client);
        const rule = training.leave_rule_snapshot ?? trainingLeaveRule(policy.config, policy.version, training.training_period);
        const period = training.training_period;

        const routing = await this.resolveRouting(client, current.id, user.id, current.member_type, dto.trainingSessionId);
        if (routing.blockingReason) {
          throw new BadRequestException(routing.blockingReason ?? '当前没有可用的请假审批人');
        }

        const result = await client.query<{ id: string }>(
          `INSERT INTO leave_requests(
             user_id, semester_id, approver_id, routing_type, leave_type, training_date,
             training_period, reason, leave_rule_snapshot, training_session_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
           RETURNING id`,
          [
            user.id,
            current.id,
            routing.approvers[0]?.id ?? null,
            routing.routingType,
            dto.leaveType,
            training.session_date,
            period,
            dto.reason.trim(),
            JSON.stringify(rule),
            dto.trainingSessionId,
          ],
        );
        for (const approver of routing.approvers) {
          await client.query(
            `INSERT INTO leave_request_approvers(
               leave_request_id, approver_id, approver_type
             ) VALUES ($1, $2, $3)`,
            [result.rows[0].id, approver.id, approver.approverType],
          );
        }
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'leave.create', 'leave_request', $2, $3::jsonb)`,
          [user.id, result.rows[0].id, JSON.stringify({
            trainingDate: training.session_date,
            trainingSessionId: dto.trainingSessionId,
            routingType: routing.routingType,
            approverIds: routing.approvers.map((approver) => approver.id),
          })],
        );
        return { id: result.rows[0].id, routing };
      });
      return {
        id: created.id,
        message: created.routing.approvers.length ? `请假申请已提交给${created.routing.routingLabel}`
          : `请假申请已提交，等待配置有效审批人后交由${created.routing.routingLabel}处理`,
      };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('该训练场次已经存在请假记录');
      }
      throw error;
    }
  }

  @Patch(':id/review')
  async review(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewLeaveDto,
  ) {
    await this.db.transaction(async (client) => {
      await this.lockLeaveSemester(client, id);
      const result = await client.query<LeaveDetailRow & { starts_on: string; ends_on: string }>(
        `SELECT lr.*, effective_routing.routing_type AS effective_routing_type, COALESCE(sm.member_type, u.member_type) AS member_type,
                TO_CHAR(lr.training_date, 'YYYY-MM-DD') AS training_date,
                TO_CHAR(s.starts_on, 'YYYY-MM-DD') AS starts_on, TO_CHAR(s.ends_on, 'YYYY-MM-DD') AS ends_on,
                s.status AS semester_status FROM leave_requests lr
         JOIN users u ON u.id = lr.user_id
         JOIN semesters s ON s.id = lr.semester_id
         JOIN leave_request_routing_contexts effective_routing ON effective_routing.leave_request_id=lr.id
         LEFT JOIN semester_memberships sm ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
         WHERE lr.id = $1 FOR UPDATE OF lr, s`,
        [id],
      );
      const leave = result.rows[0];
      if (!leave) throw new NotFoundException('请假记录不存在');
      await assertLeaveSessionMutable(client, leave.id);
      if (leave.semester_status === 'CLOSED') throw new BadRequestException('该学期已经封账，不能再审批请假');
      if (leave.status !== 'PENDING') throw new BadRequestException('该申请已经处理');
      const eligible = await client.query(
        `SELECT 1 FROM eligible_leave_request_approvers
         WHERE leave_request_id = $1 AND approver_id = $2`,
        [id, user.id],
      );
      if (!canReviewRoutedLeave(user.role === 'admin', Boolean(eligible.rows[0]), leave.user_id === user.id, leave.effective_routing_type)) {
        throw new BadRequestException('该申请不属于你的审批范围');
      }
      if (dto.status === 'APPROVED') this.validateSemesterDate(leave.training_date, leave.starts_on, leave.ends_on);

      await client.query(
        `UPDATE leave_requests SET status = $1, review_note = $2,
                reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $4`,
        [dto.status, dto.reviewNote?.trim() || null, user.id, id],
      );

      if (dto.status === 'APPROVED') {
        const policy = await this.policies.get(leave.semester_id, client);
        // A pending request can precede publication. Resolve that date's actual training before grading.
        const training = await this.trainingForDate(client, leave.semester_id, leave.training_date, leave.training_session_id, leave.user_id);
        const period = training?.training_period ?? leave.training_period;
        const rule = leave.leave_rule_snapshot ?? training?.leave_rule_snapshot ?? trainingLeaveRule(policy.config, policy.version, period);
        await client.query('UPDATE leave_requests SET training_period=$2,leave_rule_snapshot=$3::jsonb WHERE id=$1', [leave.id, period, JSON.stringify(rule)]);
        await assertNoManualIncident(client, leave.semester_id, leave.user_id, leave.training_date, rule.taskPenalty !== undefined ? 'TASK' : 'TRAINING');
        const points = snapshotLeavePoints(rule, leave.member_type, leave.leave_type);
        const sessions = await client.query<{ id: string }>(
          `SELECT ts.id FROM training_sessions ts WHERE ts.semester_id = $1 AND ts.session_date = $2::date
            AND (ts.session_type = 'TRAINING' OR ts.id = $3) AND ts.status <> 'CANCELLED' AND ts.finalized_at IS NULL
            AND ($3::uuid IS NULL OR ts.id = $3) AND ${trainingAudienceSql('ts', '$4')}
            AND ${outsideDeparturePeriodSql('ts', '$4', true)}`,
          [leave.semester_id, leave.training_date, leave.training_session_id, leave.user_id]);
        if (!sessions.rowCount) throw new BadRequestException('请先发布对应训练，再审批请假');
        for (const trainingSession of sessions.rows) {
          await client.query(
            `INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by, score_points, policy_version, notified_at)
             VALUES ($1, $2, 'LEAVE_APPROVED', '请假审批自动同步', $3, $4, $5, NOW())
             ON CONFLICT (session_id, user_id) DO UPDATE SET status = 'LEAVE_APPROVED', notes = '请假审批自动同步',
               recorded_by = EXCLUDED.recorded_by, updated_at = NOW(), score_event_id = NULL,
               score_points = EXCLUDED.score_points, policy_version = EXCLUDED.policy_version, notified_at = NOW()`,
            [trainingSession.id, leave.user_id, user.id, points, rule.version]);
        }
      }

      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'leave.review', 'leave_request', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ status: dto.status })],
      );
    });
    return { message: dto.status === 'APPROVED' ? '已批准，预扣分已登记，将在场次封账后正式扣分' : '已驳回申请' };
  }

  @Post(':id/cancellation-request')
  async requestCancellation(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    try {
      const result = await this.db.transaction(async (client) => {
        await this.lockLeaveSemester(client, id);
        const leaveResult = await client.query<LeaveDetailRow>(
          `SELECT lr.*, COALESCE(sm.member_type, u.member_type) AS member_type,
                  s.status AS semester_status
           FROM leave_requests lr
           JOIN users u ON u.id = lr.user_id
           JOIN semesters s ON s.id = lr.semester_id
           LEFT JOIN semester_memberships sm
             ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
           WHERE lr.id = $1 FOR UPDATE OF lr, s`,
          [id],
        );
        const leave = leaveResult.rows[0];
        if (!leave || leave.user_id !== user.id) throw new NotFoundException('请假记录不存在');
        if (leave.semester_status === 'CLOSED') throw new BadRequestException('该学期已经封账，不能申请销假');
        if (leaveCancellationMode(leave.status as LeaveStatus) !== 'REQUEST') {
          throw new BadRequestException('只有已经批准且尚未结束的请假可以申请撤销');
        }
        await this.ensureCancellationWindow(client, leave);

        const routing = await this.resolveRouting(
          client,
          leave.semester_id,
          leave.user_id,
          leave.member_type,
          leave.training_session_id,
        );
        if (routing.blockingReason) {
          throw new BadRequestException(routing.blockingReason || '当前没有可处理销假申请的直属审批人');
        }
        const request = await client.query<{ id: string }>(
          `INSERT INTO leave_cancellation_requests(leave_request_id, requester_id)
           VALUES ($1, $2) RETURNING id`,
          [leave.id, user.id],
        );
        for (const approver of routing.approvers) {
          await client.query(
            `INSERT INTO leave_cancellation_request_approvers(
               cancellation_request_id, approver_id, approver_type
             ) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [request.rows[0].id, approver.id, approver.approverType],
          );
        }
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'leave.cancellation_request.create', 'leave_cancellation_request', $2, $3::jsonb)`,
          [user.id, request.rows[0].id, JSON.stringify({
            leaveRequestId: leave.id,
            routingType: routing.routingType,
            approverIds: routing.approvers.map((approver) => approver.id),
          })],
        );
        return routing;
      });
      return { message: result.approvers.length
        ? `销假申请已提交给${result.routingLabel}，原请假在审批通过前继续生效`
        : `销假申请已提交，等待配置有效审批人后交由${result.routingLabel}处理，原请假在审批通过前继续生效` };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('该请假已有待审批的销假申请，请勿重复提交');
      }
      throw error;
    }
  }

  @Patch('cancellation-requests/:requestId/review')
  async reviewCancellation(
    @CurrentUser() user: AuthUser,
    @Param('requestId') requestId: string,
    @Body() dto: ReviewLeaveCancellationDto,
  ) {
    await this.db.transaction(async (client) => {
      await client.query(
        `SELECT s.id FROM semesters s JOIN leave_requests lr ON lr.semester_id = s.id
         JOIN leave_cancellation_requests cr ON cr.leave_request_id = lr.id
         WHERE cr.id = $1 FOR UPDATE OF s`, [requestId],
      );
      const result = await client.query<LeaveCancellationDetailRow>(
        `SELECT lr.*, effective_routing.routing_type AS effective_routing_type, COALESCE(sm.member_type, applicant.member_type) AS member_type,
                semester.status AS semester_status,
                cancellation.id AS cancellation_id,
                cancellation.status AS cancellation_status,
                cancellation.requester_id AS cancellation_requester_id,
                EXISTS (
                  SELECT 1 FROM eligible_leave_cancellation_request_approvers assigned
                  WHERE assigned.cancellation_request_id = cancellation.id
                    AND assigned.approver_id = $2
                ) AS is_assigned
         FROM leave_cancellation_requests cancellation
         JOIN leave_requests lr ON lr.id = cancellation.leave_request_id
         JOIN leave_request_routing_contexts effective_routing ON effective_routing.leave_request_id=lr.id
         JOIN users applicant ON applicant.id = lr.user_id
         JOIN semesters semester ON semester.id = lr.semester_id
         LEFT JOIN semester_memberships sm
           ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
         WHERE cancellation.id = $1
         FOR UPDATE OF cancellation, lr, semester`,
        [requestId, user.id],
      );
      const leave = result.rows[0];
      if (!leave) throw new NotFoundException('销假申请不存在');
      await assertLeaveSessionMutable(client, leave.id);
      if (leave.semester_status === 'CLOSED') throw new BadRequestException('该学期已经封账，不能处理销假申请');
      if (leave.cancellation_status !== 'PENDING') throw new BadRequestException('该销假申请已经处理');
      if (!canReviewRoutedLeave(
        user.role === 'admin',
        leave.is_assigned,
        leave.cancellation_requester_id === user.id,
        leave.effective_routing_type,
      )) {
        throw new BadRequestException('该销假申请不属于你的审批范围');
      }
      const reviewNote = dto.reviewNote?.trim() || null;
      if (dto.status === 'REJECTED' && !reviewNote) {
        throw new BadRequestException('驳回销假申请时必须填写原因');
      }
      if (dto.status === 'APPROVED') {
        if (leave.status !== 'APPROVED') throw new BadRequestException('原请假状态已经变化，不能再次销假');
        await this.ensureCancellationWindow(client, leave);
        await this.applyApprovedLeaveCancellation(client, leave, user.id, requestId);
      }
      await client.query(
        `UPDATE leave_cancellation_requests
         SET status = $1, review_note = $2, reviewed_by = $3,
             reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $4`,
        [dto.status, reviewNote, user.id, requestId],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'leave.cancellation_request.review', 'leave_cancellation_request', $2, $3::jsonb)`,
        [user.id, requestId, JSON.stringify({ status: dto.status, leaveRequestId: leave.id })],
      );
    });
    return {
      message: dto.status === 'APPROVED'
        ? '销假申请已批准，原请假及相关预扣分已经撤销'
        : '销假申请已驳回，原请假继续生效',
    };
  }

  @Patch(':id/cancel')
  async cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.db.transaction(async (client) => {
      await this.lockLeaveSemester(client, id);
      const result = await client.query<LeaveDetailRow>(
        `SELECT lr.*, COALESCE(sm.member_type, u.member_type) AS member_type,
                s.status AS semester_status
         FROM leave_requests lr JOIN users u ON u.id = lr.user_id
         JOIN semesters s ON s.id = lr.semester_id
         LEFT JOIN semester_memberships sm ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
         WHERE lr.id = $1 FOR UPDATE OF lr, s`,
        [id],
      );
      const leave = result.rows[0];
      if (!leave || leave.user_id !== user.id) throw new NotFoundException('请假记录不存在');
      if (leave.semester_status === 'CLOSED') throw new BadRequestException('该学期已经封账，不能撤销请假');
      if (leaveCancellationMode(leave.status as LeaveStatus) !== 'DIRECT') {
        if (leave.status === 'APPROVED') {
          throw new BadRequestException('已批准请假不能直接撤销，请提交销假申请');
        }
        throw new BadRequestException('当前状态不能撤销');
      }
      await this.ensureCancellationWindow(client, leave);
      await client.query(
        `UPDATE leave_requests SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1`,
        [id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'leave.cancel', 'leave_request', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ previousStatus: leave.status, direct: true })],
      );
    });
    return { message: '待审批请假已撤销，历史操作仍会保留' };
  }

  private async lockLeaveSemester(client: PoolClient, id: string) {
    // Keep the same lock order as training deletion and attendance registration.
    await client.query(
      `SELECT s.id FROM semesters s JOIN leave_requests lr ON lr.semester_id = s.id
       WHERE lr.id = $1 FOR UPDATE OF s`, [id],
    );
  }

  private async ensureCancellationWindow(client: PoolClient, leave: LeaveDetailRow) {
    await assertLeaveSessionMutable(client, leave.id);
    const today = shanghaiToday();
    if (leave.training_date < today) throw new BadRequestException('训练结束后不能撤销请假');
    if (leave.training_date !== today) return;
    const started = await client.query(
      `SELECT 1 FROM training_sessions ts
       WHERE ts.semester_id = $1 AND ts.session_date = $2::date
         AND ts.status <> 'CANCELLED' AND (ts.session_type = 'TRAINING' OR ts.id = $3) AND ($3::uuid IS NULL OR ts.id = $3)
         AND ts.scheduled_at IS NOT NULL AND ts.scheduled_at <= NOW()
         AND ${trainingAudienceSql('ts', '$4')}
       LIMIT 1`,
      [leave.semester_id, leave.training_date, leave.training_session_id, leave.user_id],
    );
    if (started.rows[0]) throw new BadRequestException('训练已经开始，不能撤销请假');
  }

  private async applyApprovedLeaveCancellation(
    client: PoolClient,
    leave: LeaveDetailRow,
    actorId: string,
    cancellationRequestId: string,
  ) {
    await client.query(
      `UPDATE leave_requests SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1`,
      [leave.id],
    );
    const original = await client.query<{ id: string; points: string; policy_version: string }>(
      `SELECT id, points::text, policy_version FROM score_events
       WHERE source_type = 'leave_request' AND source_id = $1
         AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id = score_events.id)
       ORDER BY created_at LIMIT 1`,
      [leave.id],
    );
    if (original.rows[0]) {
      await client.query(
        `INSERT INTO score_events(
           user_id, semester_id, source_type, source_id, event_type, points,
           description, policy_version, occurred_on, created_by, reversed_event_id
         ) VALUES ($1, $2, 'leave_cancellation', $3, 'LEAVE_REVERSAL', $4,
           '销假申请获批，返还原扣分', $5, $6, $7, $8)`,
        [
          leave.user_id,
          leave.semester_id,
          leave.id,
          -Number(original.rows[0].points),
          original.rows[0].policy_version,
          leave.training_date,
          actorId,
          original.rows[0].id,
        ],
      );
    }
    await client.query(
      `UPDATE attendance_records ar SET
         status = 'PRESENT', notes = '销假申请已批准，待训练负责人确认',
         recorded_by = $4, updated_at = NOW(), score_event_id = NULL, score_points = CASE WHEN ts.task_size IS NOT NULL THEN (ts.task_rule_snapshot->>'points')::numeric ELSE 0 END,
         policy_version=COALESCE(ts.task_rule_snapshot->>'version',ar.policy_version), notified_at = NOW()
       FROM training_sessions ts
       WHERE ar.session_id = ts.id AND ar.user_id = $1
         AND ts.semester_id = $2 AND ts.session_date = $3::date AND ts.finalized_at IS NULL AND ts.status <> 'CANCELLED'
         AND ($5::uuid IS NULL OR ts.id = $5) AND ar.status = 'LEAVE_APPROVED'
         AND ${trainingAudienceSql('ts', '$1')}`,
      [leave.user_id, leave.semester_id, leave.training_date, actorId, leave.training_session_id],
    );
    await client.query(
      `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
       VALUES ($1, 'leave.cancel', 'leave_request', $2, $3::jsonb)`,
      [actorId, leave.id, JSON.stringify({
        previousStatus: 'APPROVED',
        direct: false,
        cancellationRequestId,
      })],
    );
  }

  private async resolveRouting(
    client: PoolClient,
    semesterId: string,
    applicantId: string,
    memberType: MemberType,
    trainingSessionId?: string | null,
  ): Promise<LeaveRouting> {
    const isReserve = memberType === 'reserve_first' || memberType === 'reserve_second';
    if (trainingSessionId) {
      const training = (await client.query<{ target_group_id: string | null; session_type: string }>(
        "SELECT target_group_id,session_type FROM training_sessions WHERE id=$1 AND semester_id=$2",
        [trainingSessionId, semesterId],
      )).rows[0];
      if (training?.target_group_id || training?.session_type === 'TASK') {
        const approvers = (await client.query<RoutingApprover>(
          `SELECT approver_id AS id,display_name AS "displayName",'PRESIDIUM'::text AS "approverType"
           FROM eligible_presidium_leave_reviewers WHERE semester_id=$1 AND approver_id<>$2
           ORDER BY display_name,approver_id`, [semesterId, applicantId],
        )).rows;
        return { routingType: 'COMPETITION_PRESIDIUM', routingLabel: leaveRoutingLabel('COMPETITION_PRESIDIUM'),
          approvers, blockingReason: approvers.length || isReserve ? null : '当前学期没有其他有效主席团级别账号可审批，请联系系统管理员' };
      }
    }
    const saber = await client.query(
      `SELECT 1 FROM member_position_assignments
       WHERE semester_id = $1 AND user_id = $2
         AND position_code = 'SABER_BEARER' AND ended_at IS NULL`,
      [semesterId, applicantId],
    );
    const isSaberBearer = Boolean(saber.rows[0]);
    const hasSquad = !isReserve || Boolean((await client.query(
      `SELECT 1 FROM training_squad_memberships membership
       JOIN training_squads squad ON squad.id=membership.squad_id AND squad.semester_id=membership.semester_id AND squad.status='ACTIVE'
       WHERE membership.semester_id=$1 AND membership.user_id=$2 AND membership.ended_at IS NULL LIMIT 1`,
      [semesterId, applicantId],
    )).rowCount);
    const organizationRoutingType = organizationLeaveRoutingType(memberType, isSaberBearer, hasSquad);
    let approvers: RoutingApprover[] = [];

    if (organizationRoutingType === 'SQUAD_CAPTAINS') {
      const result = await client.query<RoutingApprover>(
        `SELECT DISTINCT captain.id, captain.display_name AS "displayName",
                'SQUAD_CAPTAIN'::text AS "approverType"
         FROM training_squad_memberships tsm
         JOIN training_squads squad
           ON squad.id = tsm.squad_id AND squad.semester_id = tsm.semester_id
          AND squad.status = 'ACTIVE'
         JOIN eligible_training_squad_captains assignment
           ON assignment.squad_id = squad.id AND assignment.ended_at IS NULL
         JOIN users captain
           ON captain.id = assignment.user_id AND captain.is_active = TRUE
         JOIN semester_memberships captain_membership
           ON captain_membership.semester_id = squad.semester_id
          AND captain_membership.user_id = captain.id
          AND captain_membership.is_active = TRUE
          AND captain_membership.member_type = 'formal'
          AND captain_membership.duty_group = 'TRAINING'
         WHERE tsm.semester_id = $1 AND tsm.user_id = $2 AND tsm.ended_at IS NULL
           AND captain.id <> $2
         ORDER BY captain.display_name, captain.id`,
        [semesterId, applicantId],
      );
      approvers = result.rows;
    }

    if (
      organizationRoutingType === 'SABER_BEARERS'
      || organizationRoutingType === 'UNASSIGNED_RESERVE_SABERS'
      || organizationRoutingType === 'SABER_PEERS_OR_COMMAND'
    ) {
      const sabers = await client.query<RoutingApprover>(
        `SELECT bearer.id, bearer.display_name AS "displayName",
                'SABER_BEARER'::text AS "approverType"
         FROM member_position_assignments assignment
         JOIN users bearer ON bearer.id = assignment.user_id AND bearer.is_active = TRUE
         JOIN semester_memberships bearer_membership
           ON bearer_membership.semester_id = assignment.semester_id
          AND bearer_membership.user_id = bearer.id
          AND bearer_membership.is_active = TRUE
          AND bearer_membership.member_type = 'formal'
          AND bearer_membership.duty_group = 'TRAINING'
         JOIN organization_positions position ON position.code=assignment.position_code AND position.is_active=TRUE
         WHERE assignment.semester_id = $1
           AND assignment.position_code = 'SABER_BEARER'
           AND assignment.ended_at IS NULL AND bearer.id <> $2
           AND (bearer.account_permanent OR bearer.left_on IS NULL OR bearer.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
         ORDER BY bearer.display_name, bearer.id`,
        [semesterId, applicantId],
      );
      approvers = sabers.rows;

      if (organizationRoutingType === 'SABER_PEERS_OR_COMMAND') {
        const command = await client.query<RoutingApprover>(
          `SELECT command_user.id, command_user.display_name AS "displayName",
                  assignment.position_code::text AS "approverType"
           FROM member_position_assignments assignment
           JOIN users command_user
             ON command_user.id = assignment.user_id
            AND command_user.is_active = TRUE AND command_user.role = 'admin'
           WHERE assignment.semester_id = $1
             AND assignment.position_code IN ('CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR')
             AND assignment.ended_at IS NULL AND command_user.id <> $2
           ORDER BY command_user.display_name, command_user.id, assignment.position_code`,
          [semesterId, applicantId],
        );
        approvers = [...approvers, ...command.rows];
      }
    }

    approvers = [...new Map(approvers.map((approver) => [approver.id, approver])).values()];
    if ((approvers.length || isReserve) && organizationRoutingType) {
      return {
        routingType: organizationRoutingType,
        routingLabel: leaveRoutingLabel(organizationRoutingType),
        approvers,
        blockingReason: null,
      };
    }

    const legacy = await client.query<RoutingApprover>(
      `SELECT approver.id, approver.display_name AS "displayName",
              'LEGACY_RELATION'::text AS "approverType"
       FROM approval_relations relation
       JOIN users approver
         ON approver.id = relation.approver_id
        AND approver.is_active = TRUE AND approver.role = 'admin'
       JOIN semester_memberships approver_membership
         ON approver_membership.semester_id = relation.semester_id
        AND approver_membership.user_id = relation.approver_id
        AND approver_membership.is_active = TRUE
       WHERE relation.semester_id = $1 AND relation.member_id = $2
         AND approver.id <> $2
       ORDER BY approver.display_name, approver.id`,
      [semesterId, applicantId],
    );
    if (legacy.rows.length) {
      return {
        routingType: 'LEGACY_RELATION',
        routingLabel: leaveRoutingLabel('LEGACY_RELATION'),
        approvers: legacy.rows,
        blockingReason: null,
      };
    }

    return {
      routingType: organizationRoutingType ?? 'LEGACY_RELATION',
      routingLabel: organizationRoutingType
        ? leaveRoutingLabel(organizationRoutingType)
        : leaveRoutingLabel('LEGACY_RELATION'),
      approvers: [],
      blockingReason: this.routingUnavailableReason(memberType, isSaberBearer),
    };
  }

  private routingUnavailableReason(memberType: MemberType, isSaberBearer: boolean) {
    if (memberType === 'formal' && isSaberBearer) {
      return '当前没有其他刀手、大队长或教练员可审批，请联系系统管理员完善职务设置';
    }
    if (memberType === 'formal') {
      return '当前学期尚未任命有效刀手，请联系系统管理员完善职务设置';
    }
    return '当前身份尚未配置组织审批规则，也没有可用的历史审批关系，请联系系统管理员';
  }
}
