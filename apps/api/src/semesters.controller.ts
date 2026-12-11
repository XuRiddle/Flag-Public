import { assertGlobalCapability, isGlobalCapability } from './organization-access';
import { canReadTeam } from './observer-policy';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsDateString, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { DatabaseError, PoolClient } from 'pg';
import { AllowObserverRead, AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { ScoringSummaryService } from './scoring-summary.service';
import { ScoringConfigService } from './scoring-config.service';
import { assertAdministratorAvailable, lockAdministratorAvailability } from './administrator-availability';
import { reserveTypeForSemester } from './member-profile-policy';
import { openDepartureSql } from './member-departure';
import type { AuthUser, MemberType } from './types';

type SemesterStatus = 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';

class CreateSemesterDto {
  @IsString() @MinLength(4) @MaxLength(80) name!: string;
  @IsDateString() startsOn!: string;
  @IsDateString() endsOn!: string;
  @IsNumber() @Min(0) @Max(500) baseHours!: number;
  @IsOptional() @IsBoolean() copyCurrentMembers?: boolean;
  @IsOptional() @IsBoolean() activate?: boolean;
}

@Controller('semesters')
@UseGuards(AppAuthGuard)
export class SemestersController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService, private readonly policies: ScoringConfigService) {}

  @Get('current')
  @AllowObserverRead()
  @Roles('member', 'admin', 'observer')
  async current(@CurrentUser() user: AuthUser) {
    const result = await this.db.query(
      `SELECT id, name, TO_CHAR(starts_on, 'YYYY-MM-DD') AS "startsOn",
              TO_CHAR(ends_on, 'YYYY-MM-DD') AS "endsOn",
              base_volunteer_hours::float8 AS "baseHours", status,
              closed_at AS "closedAt"
       FROM semesters WHERE is_active = TRUE LIMIT 1`,
    );
    const row = result.rows[0];
    if (!row) return null;
    if (user.role === 'admin') return row;
    const { baseHours, ...visible } = row;
    return visible;
  }

  @Get()
  async list(@CurrentUser() actor: AuthUser) {
    if (actor.role !== 'admin') assertGlobalCapability(actor,'report.export');
    const result = await this.db.query(
      `SELECT s.id, s.name, TO_CHAR(s.starts_on, 'YYYY-MM-DD') AS "startsOn",
              TO_CHAR(s.ends_on, 'YYYY-MM-DD') AS "endsOn",
              s.base_volunteer_hours::float8 AS "baseHours", s.is_active AS "isActive",
              s.status, s.review_started_at AS "reviewStartedAt", s.closed_at AS "closedAt",
              (SELECT COUNT(*)::int FROM semester_memberships sm
               WHERE sm.semester_id = s.id AND sm.is_active = TRUE) AS "memberCount",
              (SELECT COUNT(*)::int FROM leave_requests lr
               WHERE lr.semester_id = s.id) AS "leaveCount",
              (SELECT COUNT(*)::int FROM leave_requests lr
               WHERE lr.semester_id = s.id AND lr.status = 'PENDING') AS "pendingLeaveCount",
              (SELECT COUNT(*)::int FROM leave_cancellation_requests cr
               JOIN leave_requests lr ON lr.id = cr.leave_request_id
               WHERE lr.semester_id = s.id AND cr.status = 'PENDING') AS "pendingCancellationCount",
              (SELECT COUNT(*)::int FROM training_sessions ts
               WHERE ts.semester_id = s.id) AS "sessionCount",
              (SELECT COUNT(*)::int FROM training_sessions ts
               WHERE ts.semester_id = s.id AND ts.status <> 'CANCELLED' AND finalized_at IS NULL) AS "openSessionCount",
              (SELECT COUNT(*)::int FROM score_events se
               WHERE se.semester_id = s.id) AS "scoreEventCount",
              (SELECT COUNT(*)::int FROM semester_final_results sfr
               WHERE sfr.semester_id = s.id) AS "finalizedMemberCount"
       FROM semesters s
       ORDER BY s.starts_on DESC`,
    );
    return result.rows;
  }

  @Get(':id/results')
  async results(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (user.role !== 'admin') assertGlobalCapability(user,'report.export');
    const summary = await this.summaries.get(id);
    return { semester: summary.semester, finalized: summary.semester.status === 'CLOSED',
      members: summary.members.filter((row) => row.semesterActive && (canReadTeam(user) || isGlobalCapability(user,'report.export') || row.id === user.id)) };
  }

  @Post()
  @Roles('admin')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateSemesterDto) {
    if (dto.endsOn < dto.startsOn) throw new BadRequestException('学期结束日期不能早于开始日期');
    try {
      const id = await this.db.transaction(async (client) => {
        if (dto.activate) await lockAdministratorAvailability(client);
        const current = await client.query<{ id: string; status: SemesterStatus }>(
          'SELECT id, status FROM semesters WHERE is_active = TRUE LIMIT 1 FOR UPDATE',
        );
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO semesters(name, starts_on, ends_on, base_volunteer_hours, is_active, status)
           VALUES ($1, $2, $3, $4, FALSE, 'DRAFT') RETURNING id`,
          [dto.name.trim(), dto.startsOn, dto.endsOn, dto.baseHours],
        );
        const semesterId = inserted.rows[0].id;
        await this.policies.inherit(client, current.rows[0]?.id ?? null, semesterId, dto.baseHours, actor.id);
        if (dto.copyCurrentMembers !== false && current.rows[0]) {
          await client.query(
            `INSERT INTO semester_memberships(
               semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
             )
             SELECT $1, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
             FROM semester_memberships WHERE semester_id = $2
             ON CONFLICT (semester_id, user_id) DO NOTHING`,
            [semesterId, current.rows[0].id],
          );
          await client.query(
            `INSERT INTO approval_relations(semester_id, member_id, approver_id)
             SELECT $1, member_id, approver_id
             FROM approval_relations WHERE semester_id = $2
             ON CONFLICT (semester_id, member_id) DO NOTHING`,
            [semesterId, current.rows[0].id],
          );
        }
        if (dto.activate) {
          await this.activateInsideTransaction(
            client,
            semesterId,
            current.rows[0]?.id ?? null,
            current.rows[0]?.status ?? null,
          );
        }
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'semester.create', 'semester', $2, $3::jsonb)`,
          [actor.id, semesterId, JSON.stringify({ name: dto.name, activate: dto.activate ?? false })],
        );
        return semesterId;
      });
      return { id, message: dto.activate ? '新学期已创建并启用' : '新学期已创建，尚未启用' };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') throw new ConflictException('已经存在同名学期');
      throw error;
    }
  }

  @Patch(':id/activate')
  @Roles('admin')
  async activate(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    await this.db.transaction(async (client) => {
      await lockAdministratorAvailability(client);
      const target = await client.query<{ id: string; status: SemesterStatus }>(
        'SELECT id, status FROM semesters WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!target.rows[0]) throw new NotFoundException('学期不存在');
      if (target.rows[0].status === 'CLOSED') throw new BadRequestException('已封账学期不能重新启用');
      const current = await client.query<{ id: string; status: SemesterStatus }>(
        'SELECT id, status FROM semesters WHERE is_active = TRUE AND id <> $1 LIMIT 1 FOR UPDATE',
        [id],
      );
      await this.activateInsideTransaction(
        client,
        id,
        current.rows[0]?.id ?? null,
        current.rows[0]?.status ?? null,
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'semester.activate', 'semester', $2, $3::jsonb)`,
        [actor.id, id, JSON.stringify({ previousSemesterId: current.rows[0]?.id ?? null })],
      );
    });
    return { message: '新学期已启用，后续业务将写入该学期' };
  }

  @Patch(':id/start-review')
  @Roles('admin')
  async startReview(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    await this.db.transaction(async (client) => {
      const semester = await client.query<{ status: SemesterStatus; is_active: boolean }>(
        'SELECT status, is_active FROM semesters WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!semester.rows[0]) throw new NotFoundException('学期不存在');
      if (!semester.rows[0].is_active || semester.rows[0].status !== 'ACTIVE') {
        throw new BadRequestException('只有当前进行中的学期可以进入结算复核');
      }
      await client.query(
        `UPDATE semesters SET status = 'REVIEW', review_started_at = NOW(), review_started_by = $1
         WHERE id = $2`,
        [actor.id, id],
      );
      await this.audit(client, actor.id, 'semester.review_start', id, {});
    });
    return { message: '已进入结算复核，可继续处理待审批和考勤异常；确认无误后即可封账' };
  }

  @Patch(':id/resume')
  @Roles('admin')
  async resume(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    await this.db.transaction(async (client) => {
      const result = await client.query(
        `UPDATE semesters SET status = 'ACTIVE'
         WHERE id = $1 AND is_active = TRUE AND status = 'REVIEW'
         RETURNING id`,
        [id],
      );
      if (!result.rows[0]) throw new BadRequestException('该学期当前不在结算复核状态');
      await this.audit(client, actor.id, 'semester.review_cancel', id, {});
    });
    return { message: '已退出结算复核，学期恢复进行中' };
  }

  @Patch(':id/close')
  @Roles('admin')
  async close(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    const finalizedCount = await this.db.transaction(async (client) => {
      const semester = await client.query<{
        status: SemesterStatus;
        is_active: boolean;
      }>('SELECT status, is_active FROM semesters WHERE id = $1 FOR UPDATE', [id]);
      if (!semester.rows[0]) throw new NotFoundException('学期不存在');
      if (!semester.rows[0].is_active || semester.rows[0].status !== 'REVIEW') {
        throw new BadRequestException('请先让当前学期进入结算复核');
      }

      const blockers = await client.query<{ pending_leaves: number; pending_cancellations: number; open_sessions: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM leave_requests WHERE semester_id = $1 AND status = 'PENDING') AS pending_leaves,
           (SELECT COUNT(*)::int FROM leave_cancellation_requests cr
            JOIN leave_requests lr ON lr.id = cr.leave_request_id
            WHERE lr.semester_id = $1 AND cr.status = 'PENDING') AS pending_cancellations,
           (SELECT COUNT(*)::int FROM training_sessions
            WHERE semester_id = $1 AND status <> 'CANCELLED' AND finalized_at IS NULL) AS open_sessions`,
        [id],
      );
      const pendingLeaves = blockers.rows[0]?.pending_leaves ?? 0;
      const pendingCancellations = blockers.rows[0]?.pending_cancellations ?? 0;
      const openSessions = blockers.rows[0]?.open_sessions ?? 0;
      if (pendingLeaves || pendingCancellations || openSessions) {
        throw new BadRequestException(`封账前仍需处理：${pendingLeaves} 条待审批请假、${pendingCancellations} 条待审批销假、${openSessions} 个未封账场次`);
      }

      const summary = await this.summaries.get(id, client);
      const toClose = summary.members.filter((m) => m.semesterActive);
      await client.query('DELETE FROM semester_final_results WHERE semester_id=$1', [id]);
      for (const member of toClose) {
        await client.query(
          `INSERT INTO semester_final_results(
            semester_id,user_id,username,display_name,student_no,role,member_type,grade_label,org_unit,phone,email,
            joined_on,left_on,is_active,approver_name,base_score,addition,deduction,final_score,coefficient,base_hours,
            volunteer_hours,policy_version,college,policy_snapshot)
          SELECT $1,u.id,u.username,u.display_name,u.student_no,u.role,sm.member_type,sm.grade_label,sm.org_unit,u.phone,u.email,
            u.joined_on,u.left_on,u.is_active,approver.display_name,$3,$4,$5,$6,$7,$8,$9,$10,sm.college,$11::jsonb
          FROM users u JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$1
          LEFT JOIN approval_relations ar ON ar.member_id=u.id AND ar.semester_id=$1
          LEFT JOIN users approver ON approver.id=ar.approver_id WHERE u.id=$2`,
          [id,member.id,member.baseScore,member.addition,member.deduction,member.score,member.coefficient,
            member.baseHours,member.volunteerHours,member.policyVersion,JSON.stringify(summary.config)],
        );
      }

      await client.query(
        `UPDATE semesters SET status = 'CLOSED', closed_at = NOW(), closed_by = $1
         WHERE id = $2`,
        [actor.id, id],
      );
      await this.audit(client, actor.id, 'semester.close', id, { finalizedCount: toClose.length });
      return toClose.length;
    });
    return { message: `学期已封账，${finalizedCount} 名队员的最终志愿时长已锁定`, finalizedCount };
  }

  private async activateInsideTransaction(
    client: PoolClient,
    targetId: string,
    sourceId: string | null,
    sourceStatus: SemesterStatus | null,
  ) {
    if (sourceId && sourceStatus !== 'CLOSED') {
      throw new BadRequestException('请先完成当前学期封账，再启用新学期');
    }
    const target = await client.query<{ status: SemesterStatus; starts_on: string }>(
      "SELECT status, TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on FROM semesters WHERE id = $1 FOR UPDATE",
      [targetId],
    );
    if (!target.rows[0]) throw new NotFoundException('学期不存在');
    if (target.rows[0].status !== 'DRAFT') throw new BadRequestException('只有待启用学期可以切换为当前学期');

    const membership = await client.query('SELECT 1 FROM semester_memberships WHERE semester_id = $1 LIMIT 1', [targetId]);
    if (!membership.rows[0] && sourceId) {
      await client.query(
        `INSERT INTO semester_memberships(
           semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
         )
         SELECT $1, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
         FROM semester_memberships WHERE semester_id = $2
         ON CONFLICT (semester_id, user_id) DO NOTHING`,
        [targetId, sourceId],
      );
    }
    if (sourceId) {
      await client.query(
        `INSERT INTO approval_relations(semester_id, member_id, approver_id)
         SELECT $1, ar.member_id, ar.approver_id
         FROM approval_relations ar
         JOIN semester_memberships sm
           ON sm.semester_id = $1 AND sm.user_id = ar.member_id
         WHERE ar.semester_id = $2
         ON CONFLICT (semester_id, member_id) DO NOTHING`,
        [targetId, sourceId],
      );
    }
    const reserves = await client.query<{ user_id: string; member_type: MemberType; joined_on: string | null }>(
      `SELECT sm.user_id, sm.member_type, TO_CHAR(u.joined_on, 'YYYY-MM-DD') AS joined_on
       FROM semester_memberships sm JOIN users u ON u.id = sm.user_id
       WHERE sm.semester_id = $1 AND sm.member_type IN ('reserve_first', 'reserve_second')`,
      [targetId],
    );
    for (const member of reserves.rows) {
      const memberType = reserveTypeForSemester(member.member_type, member.joined_on, target.rows[0].starts_on);
      if (memberType !== member.member_type) {
        await client.query(
          'UPDATE semester_memberships SET member_type = $1, updated_at = NOW() WHERE semester_id = $2 AND user_id = $3',
          [memberType, targetId, member.user_id],
        );
      }
    }
    // 草稿可能在账号退役前准备；启用时不能恢复其在役身份或旧管理权限。
    await client.query(`UPDATE semester_memberships sm SET is_active=FALSE,account_role='observer',
      member_type='retired',duty_group=NULL,org_unit='参观者',updated_at=NOW()
      FROM users u WHERE sm.semester_id=$1 AND sm.user_id=u.id AND u.role='observer'`, [targetId]);
    await client.query(`UPDATE semester_memberships sm SET is_active=FALSE,updated_at=NOW()
      WHERE sm.semester_id=$1 AND ${openDepartureSql('sm.user_id')}`, [targetId]);
    await client.query('UPDATE semesters SET is_active = FALSE WHERE is_active = TRUE');
    await client.query(
      `UPDATE semesters SET is_active = TRUE, status = 'ACTIVE',
              review_started_at = NULL, review_started_by = NULL,
              closed_at = NULL, closed_by = NULL
       WHERE id = $1`,
      [targetId],
    );
    await client.query(
      `UPDATE users u SET member_type = sm.member_type, grade_label = sm.grade_label,
         org_unit = sm.org_unit, role = COALESCE(sm.account_role, u.role),
         is_active = sm.is_active,
         left_on = CASE
           WHEN sm.is_active = FALSE AND sm.member_type = 'retired' THEN COALESCE(u.left_on, CURRENT_DATE)
           ELSE u.left_on
         END,
         updated_at = NOW()
       FROM semester_memberships sm
       WHERE sm.semester_id = $1 AND sm.user_id = u.id AND u.role <> 'observer' AND NOT ${openDepartureSql('u.id')}`,
      [targetId],
    );
    await assertAdministratorAvailable(client);
  }

  private async audit(
    client: PoolClient,
    actorId: string,
    action: string,
    semesterId: string,
    details: Record<string, unknown>,
  ) {
    await client.query(
      `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'semester', $3, $4::jsonb)`,
      [actorId, action, semesterId, JSON.stringify(details)],
    );
  }
}
