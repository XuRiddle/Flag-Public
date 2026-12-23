import { assertGlobalCapability, isGlobalCapability } from './organization-access';
import { canReadTeam } from './observer-policy';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Equals, IsBoolean, IsDateString, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { planEdition, storeEdition } from './result-versions';
import type { DatabaseError, PoolClient } from 'pg';
import { AllowObserverRead, AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { reportStudentNumbers, ScoringSummaryService } from './scoring-summary.service';
import { ScoringConfigService } from './scoring-config.service';
import { assertAdministratorAvailable, lockAdministratorAvailability } from './administrator-availability';
import { reserveTypeForSemester } from './member-profile-policy';
import { nextSemesterSuggestion } from './semester-transition-policy';
import { copySemesterRoster, eligibleAccountSql } from './semester-transition-roster';
import type { AuthUser, MemberType } from './types';

type SemesterStatus = 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';

class ConfirmRecalculationDto {
  @Matches(/^[a-f0-9]{64}$/) token!: string;
  @Equals('确认重算') confirmation!: string;
}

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
              sessions.*,
              (SELECT COUNT(*)::int FROM score_events se
               WHERE se.semester_id = s.id) AS "scoreEventCount",
              (SELECT COUNT(*)::int FROM semester_final_results sfr
               WHERE sfr.semester_id = s.id) AS "finalizedMemberCount"
       FROM semesters s
       CROSS JOIN LATERAL (
         SELECT COUNT(*)::int AS "sessionCount",
           COUNT(*) FILTER (WHERE pending)::int AS "openSessionCount",
           COUNT(*) FILTER (WHERE pending AND session_type='TRAINING')::int AS "openTrainingCount",
           COUNT(*) FILTER (WHERE pending AND session_type='TASK')::int AS "openTaskCount",
           (ARRAY_AGG(id ORDER BY session_date, scheduled_at, id) FILTER (WHERE pending AND session_type='TRAINING'))[1] AS "firstOpenTrainingId",
           (ARRAY_AGG(id ORDER BY session_date, scheduled_at, id) FILTER (WHERE pending AND session_type='TASK'))[1] AS "firstOpenTaskId"
         FROM (SELECT id,session_type,session_date,scheduled_at,status <> 'CANCELLED' AND finalized_at IS NULL AS pending
               FROM training_sessions WHERE semester_id=s.id) term_sessions
       ) sessions
       ORDER BY s.starts_on DESC`,
    );
    return result.rows.map(row => row.isActive
      ? { ...row, suggestion: nextSemesterSuggestion(row.name, row.endsOn, row.baseHours) }
      : row);
  }

  @Get(':id/results')
  @Header('Cache-Control', 'no-store')
  async results(@CurrentUser() user: AuthUser, @Param('id',ParseUUIDPipe) id: string, @Query('revisionId') revisionId?: string) {
    if (user.role !== 'admin') assertGlobalCapability(user,'report.export');
    const summary = await this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const result = await this.summaries.get(id, client, null, revisionId);
      const team = canReadTeam(user) || isGlobalCapability(user,'report.export');
      const members = result.members.filter(row => row.semesterActive && (team || row.id === user.id));
      const numbers = await reportStudentNumbers(client, id, !!result.edition, members.map(m => m.id));
      return { ...result, members: members.map(m => ({ ...m, missingStudentNo: !numbers.get(m.id)?.trim() })) };
    });
    if (revisionId && !summary.edition) throw new BadRequestException('仅已结算学期有结算版本');
    return { semester: summary.semester, finalized: summary.semester.status === 'CLOSED',
      revisions: summary.edition?.revisions ?? [], revisionId: summary.edition?.revisionId ?? 'original',
      ...(user.role === 'admin' ? { config:summary.config } : {}),
      members: summary.members };
  }

  @Post(':id/recalculate-preview')
  @Roles('admin')
  @Header('Cache-Control', 'no-store')
  async previewRecalculation(@CurrentUser() actor: AuthUser, @Param('id',ParseUUIDPipe) id:string) {
    return this.recalculate(actor,id);
  }

  @Post(':id/recalculate')
  @Roles('admin')
  async confirmRecalculation(@CurrentUser() actor: AuthUser, @Param('id',ParseUUIDPipe) id:string,
    @Body() dto: ConfirmRecalculationDto) {
    return this.recalculate(actor,id,dto.token);
  }

  private async recalculate(actor: AuthUser, id:string, token?:string) {
    assertGlobalCapability(actor,'report.export');
    assertGlobalCapability(actor,'score.manage');
    return this.db.transaction(async client => {
      const { rows:[active] } = await client.query('SELECT id FROM semesters WHERE is_active FOR UPDATE');
      if (!active) throw new BadRequestException('尚无生效中的学期制度');
      const { rows:[target] } = await client.query('SELECT status FROM semesters WHERE id=$1 FOR UPDATE',[id]);
      if (!target) throw new NotFoundException('学期不存在');
      if (target.status !== 'CLOSED') throw new BadRequestException('仅已结算学期可生成新的结算版本');
      const source = await this.policies.get(active.id,client);
      const original = await this.summaries.get(id,client,null,'original');
      const plan = await planEdition(client,actor.id,id,original.members,source);
      if (!token) return plan.preview;
      return storeEdition(client,actor.id,id,source,plan,token);
    });
  }

  @Post()
  @Roles('admin')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateSemesterDto) {
    if (dto.name.trim().length < 4) throw new BadRequestException('学期名称至少需要 4 个字符');
    if (dto.endsOn < dto.startsOn) throw new BadRequestException('学期结束日期不能早于开始日期');
    try {
      const id = await this.db.transaction(async (client) => {
        if (dto.activate) await lockAdministratorAvailability(client);
        const current = await client.query<{ id: string; status: SemesterStatus; ends_on: string }>(
          "SELECT id, status, TO_CHAR(ends_on,'YYYY-MM-DD') AS ends_on FROM semesters WHERE is_active = TRUE LIMIT 1 FOR UPDATE",
        );
        if (current.rows[0] && dto.startsOn.slice(0, 10) <= current.rows[0].ends_on) {
          throw new BadRequestException('新学期开始日期必须晚于当前学期结束日期');
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO semesters(name, starts_on, ends_on, base_volunteer_hours, is_active, status)
           VALUES ($1, $2, $3, $4, FALSE, 'DRAFT') RETURNING id`,
          [dto.name.trim(), dto.startsOn, dto.endsOn, dto.baseHours],
        );
        const semesterId = inserted.rows[0].id;
        await this.policies.inherit(client, current.rows[0]?.id ?? null, semesterId, dto.baseHours, actor.id);
        if (dto.copyCurrentMembers !== false && current.rows[0]) {
          await copySemesterRoster(client, current.rows[0].id, semesterId, actor.id);
        }
        if (dto.activate) {
          await this.activateInsideTransaction(
            client,
            actor.id,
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
        actor.id,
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
      // A term may only settle once. Later recalculations append a separate version.
      if ((await client.query('SELECT 1 FROM semester_final_results WHERE semester_id=$1 LIMIT 1', [id])).rowCount) {
        throw new ConflictException('该学期已有原始结算记录，请先核对学期状态，原结果已保留');
      }
      const saved = await client.query(
        `INSERT INTO semester_final_results(
          semester_id,user_id,username,display_name,student_no,role,member_type,grade_label,org_unit,phone,email,
          joined_on,left_on,is_active,approver_name,base_score,addition,deduction,final_score,coefficient,base_hours,
          volunteer_hours,policy_version,college,policy_snapshot)
        SELECT $1,u.id,u.username,u.display_name,u.student_no,u.role,sm.member_type,sm.grade_label,sm.org_unit,u.phone,u.email,
          u.joined_on,u.left_on,u.is_active,approver.display_name,r."baseScore",r.addition,r.deduction,r.score,r.coefficient,
          r."baseHours",r."volunteerHours",r."policyVersion",sm.college,$3::jsonb
        FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, "baseScore" numeric, addition numeric, deduction numeric,
          score numeric, coefficient numeric, "baseHours" numeric, "volunteerHours" numeric, "policyVersion" text)
        JOIN users u ON u.id=r.id
        JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$1 AND sm.is_active
        LEFT JOIN approval_relations ar ON ar.member_id=u.id AND ar.semester_id=$1
        LEFT JOIN users approver ON approver.id=ar.approver_id`,
        [id, JSON.stringify(toClose), JSON.stringify(summary.config)],
      );
      if (saved.rowCount !== toClose.length) throw new ConflictException('结算名单已变更，请重新核对');

      await client.query(
        `UPDATE semesters SET status = 'CLOSED', closed_at = NOW(), closed_by = $1
         WHERE id = $2`,
        [actor.id, id],
      );
      await this.audit(client, actor.id, 'semester.close', id, { finalizedCount: toClose.length });
      return toClose.length;
    });
    return { message: `学期已封账，已保留 ${finalizedCount} 名队员的原始结算结果`, finalizedCount };
  }

  private async activateInsideTransaction(
    client: PoolClient,
    actorId: string,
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
    if (sourceId && (await client.query('SELECT 1 FROM semesters WHERE id=$1 AND ends_on >= $2::date',
      [sourceId,target.rows[0].starts_on])).rowCount) {
      throw new BadRequestException('草稿日期已过期或与当前学期重叠，请核对学期起止日期');
    }

    // Include members who joined during preparation without overwriting any
    // existing decisions, including explicit departures in the draft.
    if (sourceId) {
      await copySemesterRoster(client, sourceId, targetId, actorId);
    }
    // Serialize account edits with this final recheck. A draft may predate a
    // departure, account expiry, observer conversion or a security downgrade.
    await client.query(`SELECT u.id FROM users u JOIN semester_memberships sm ON sm.user_id=u.id
      WHERE sm.semester_id=$1 ORDER BY u.id FOR UPDATE OF u`, [targetId]);
    await client.query(`UPDATE semester_memberships sm SET is_active=FALSE,account_role=u.role,
      member_type=CASE WHEN u.role='observer' THEN 'retired' ELSE sm.member_type END,
      duty_group=CASE WHEN u.role='observer' THEN NULL ELSE sm.duty_group END,
      org_unit=CASE WHEN u.role='observer' THEN '参观者' ELSE sm.org_unit END,updated_at=NOW()
      FROM users u WHERE sm.semester_id=$1 AND sm.user_id=u.id AND NOT (${eligibleAccountSql})`, [targetId]);
    // Never restore the account role from a previous semester. Only the
    // positions chosen for this semester should change the effective role.
    const changedRole = await client.query(`SELECT 1 FROM semester_memberships sm JOIN users u ON u.id=sm.user_id
      WHERE sm.semester_id=$1 AND sm.is_active AND sm.account_role IS NOT NULL AND sm.account_role<>u.role LIMIT 1`, [targetId]);
    if (changedRole.rowCount) throw new BadRequestException('草稿中的账号级别与当前账号不一致，请按当前名单重新生成换届方案');
    const stale = await client.query(`SELECT 1 FROM member_position_assignments a
      JOIN semester_memberships sm ON sm.semester_id=a.semester_id AND sm.user_id=a.user_id AND sm.is_active
      JOIN organization_positions p ON p.code=a.position_code
      WHERE a.semester_id=$1 AND a.ended_at IS NULL AND (
        NOT p.is_active OR NOT organization_department_active(p.department_id)
        OR p.department_id<>COALESCE(a.department_id,p.department_id)
        OR EXISTS (SELECT 1 FROM member_position_assignments old
          WHERE old.user_id=a.user_id AND old.position_code=a.position_code
            AND (old.semester_id=$2 OR old.semester_id IS NULL) AND old.ended_at>a.started_at)
      ) UNION ALL SELECT 1 FROM member_department_memberships d
        JOIN semester_memberships sm ON sm.semester_id=d.semester_id AND sm.user_id=d.user_id AND sm.is_active
        WHERE d.semester_id=$1 AND d.ended_at IS NULL AND NOT organization_department_active(d.department_id)
      LIMIT 1`, [targetId, sourceId]);
    if (stale.rowCount) throw new BadRequestException('草稿涉及已停用的部门、职务或后来被撤销的任命，请重新生成换届方案');
    await client.query(`DELETE FROM approval_relations ar WHERE ar.semester_id=$1
      AND EXISTS (SELECT 1 FROM semester_memberships sm WHERE sm.semester_id=$1
        AND sm.user_id IN (ar.member_id,ar.approver_id) AND NOT sm.is_active)`, [targetId]);
    const reserves = await client.query<{ user_id: string; member_type: MemberType; joined_on: string | null }>(
      `SELECT sm.user_id, sm.member_type, TO_CHAR(u.joined_on, 'YYYY-MM-DD') AS joined_on
       FROM semester_memberships sm JOIN users u ON u.id = sm.user_id
       WHERE sm.semester_id = $1 AND sm.is_active AND sm.member_type IN ('reserve_first', 'reserve_second')`,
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
    // Match the regular departure workflow. The account retains its last
    // in-service profile for reactivation while its new roster entry is retired.
    await client.query(`WITH departed AS (
      INSERT INTO member_departures(user_id,semester_id,departed_by)
      SELECT u.id,$1,$2 FROM users u JOIN semester_memberships sm ON u.id=sm.user_id
      WHERE sm.semester_id=$1 AND NOT sm.is_active AND sm.member_type='retired' AND ${eligibleAccountSql}
      RETURNING user_id
    ) UPDATE users SET is_active=FALSE,auth_version=auth_version+1,updated_at=NOW()
      WHERE id IN (SELECT user_id FROM departed)`, [targetId, actorId]);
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
         org_unit = sm.org_unit, updated_at = NOW()
       FROM semester_memberships sm
       WHERE sm.semester_id = $1 AND sm.user_id = u.id AND sm.is_active AND ${eligibleAccountSql}`,
      [targetId],
    );
    await assertAdministratorAvailable(client);
    const manager = await client.query(`SELECT 1 FROM users u WHERE ${eligibleAccountSql}
      AND organization_is_full_team_administrator(u.id,$1) LIMIT 1`, [targetId]);
    if (!manager.rowCount) throw new BadRequestException('新学期没有具备完整全队权限的管理员，请先核对长期任职或新学期职务');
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
