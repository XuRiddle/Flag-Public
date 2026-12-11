import { canReadTeam } from './observer-policy';
import { canConfigureAllSquads } from './squad-policy';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { DatabaseError, PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { DatabaseService } from './database.service';
import type { AuthUser, MemberType } from './types';

class AssignReserveDto {
  @IsUUID() userId!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class ApplyToSquadDto {
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class ReviewRequestDto {
  @IsIn(['ACCEPT', 'REJECT']) decision!: 'ACCEPT' | 'REJECT';
}

class ExitSquadDto {
  @IsString() @MinLength(2) @MaxLength(300) reason!: string;
}

class KickMemberDto {
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

interface ActiveSemester {
  id: string;
  name: string;
  status: string;
}

@Controller('squad-memberships')
@UseGuards(AppAuthGuard)
export class SquadMembershipsController {
  constructor(private readonly db: DatabaseService) {}

  @Get('context')
  async context(@CurrentUser() user: AuthUser) {
    const canConfigure = canConfigureAllSquads(user);
    const canReadManaged = user.capabilities.includes('organization.squad.read.managed');
    const canManage = user.capabilities.includes('organization.squad.manage') || canConfigure;
    const canJoin = user.capabilities.includes('organization.squad.join')
      && (user.memberType === 'reserve_first' || user.memberType === 'reserve_second');
    if (!canReadManaged && !canJoin && !canConfigure) {
      throw new ForbiddenException('当前账号没有分队成员管理权限');
    }

    const semesterResult = await this.db.query<ActiveSemester>(
      'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
    );
    const semester = semesterResult.rows[0] ?? null;
    if (!semester) {
      return {
        semester: null,
        canConfigure,
        canReadManaged,
        canManage,
        canJoin,
        managedSquads: [],
        myMembership: null,
        myInvitations: [],
        myApplications: [],
        availableSquads: [],
      };
    }

    const managedSquads = canReadManaged || canConfigure
      ? await this.loadManagedSquads(semester.id, user.id, canConfigure || canReadTeam(user))
      : [];
    const reserveContext = canJoin
      ? await this.loadReserveContext(semester.id, user.id)
      : {
          myMembership: null,
          myInvitations: [],
          myApplications: [],
          availableSquads: [],
        };

    return {
      semester,
      canConfigure,
      canReadManaged,
      canManage,
      canJoin,
      managedSquads,
      ...reserveContext,
    };
  }

  @Get('squads/:squadId/candidates')
  async candidates(
    @CurrentUser() actor: AuthUser,
    @Param('squadId', ParseUUIDPipe) squadId: string,
    @Query('search') search = '',
  ) {
    const semester = await this.requireWorkflowSemester();
    const squad = await this.requireManagedSquad(actor, squadId, semester.id, true);
    const keyword = search.trim();
    const result = await this.db.query(
      `SELECT u.id, u.username, u.display_name AS "displayName",
              sm.member_type AS "memberType", own_sq.name AS "squadronName",
              current_membership.squad_id AS "currentSquadId", current_squad.name AS "currentSquadName"
       FROM semester_memberships sm
       JOIN users u ON u.id = sm.user_id AND u.is_active = TRUE
       LEFT JOIN squadron_memberships own_sqm
         ON own_sqm.user_id = u.id AND own_sqm.ended_at IS NULL
       LEFT JOIN squadrons own_sq ON own_sq.id = own_sqm.squadron_id
       LEFT JOIN training_squad_memberships current_membership
         ON current_membership.user_id = u.id AND current_membership.semester_id = $1 AND current_membership.ended_at IS NULL
       LEFT JOIN training_squads current_squad ON current_squad.id = current_membership.squad_id
       WHERE sm.semester_id = $1 AND sm.is_active = TRUE
         AND sm.member_type IN ('reserve_first', 'reserve_second')
         AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
         AND (u.joined_on IS NULL OR u.joined_on <= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
         AND (own_sqm.squadron_id IS NULL OR own_sqm.squadron_id = $2)
         AND ($3 = '' OR u.username ILIKE '%' || $3 || '%'
              OR u.display_name ILIKE '%' || $3 || '%')
       ORDER BY u.display_name, u.username
       LIMIT 30`,
      [semester.id, squad.trainee_squadron_id, keyword],
    );
    const checked = await Promise.all(result.rows.map(async member =>
      await this.mayAssignSquadMember(actor,squadId,semester.id,member.id) ? member : null));
    return checked.filter(member=>member!==null);
  }

  // The old URL also assigns immediately, so cached clients cannot create new invitations.
  @Post(['squads/:squadId/members', 'squads/:squadId/invitations'])
  async assignMember(
    @CurrentUser() actor: AuthUser,
    @Param('squadId', ParseUUIDPipe) squadId: string,
    @Body() dto: AssignReserveDto,
  ) {
    try {
      const result = await this.db.transaction(async (client) => {
        const semester = await this.requireWorkflowSemester(client);
        await this.lockMember(client, semester.id, dto.userId);
        const squad = await this.requireManagedSquad(actor, squadId, semester.id, true, client);
        if (!await this.mayAssignSquadMember(actor,squadId,semester.id,dto.userId,client)) {
          throw new ForbiddenException('该队员不在当前职务的任命范围内。');
        }
        await this.requireEligibleReserve(client, semester.id, dto.userId, squad.trainee_squadron_id);
        const existing = (await client.query<{ id: string; squad_id: string }>(
          `SELECT id,squad_id FROM training_squad_memberships
           WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL FOR UPDATE`,
          [semester.id, dto.userId],
        )).rows[0];
        if (existing && existing.squad_id !== squadId) {
          await client.query(`UPDATE training_squad_memberships
            SET ended_at=clock_timestamp(),ended_by=$2,end_reason=$3 WHERE id=$1`,
          [existing.id, actor.id, dto.note?.trim() || '管理者直接配置到其他分队']);
        }
        const cancelled = await client.query<{ id: string }>(
          `UPDATE training_squad_join_requests SET status='CANCELLED',reviewed_by=$3,reviewed_at=clock_timestamp()
           WHERE semester_id=$1 AND user_id=$2 AND status='PENDING' RETURNING id`,
          [semester.id, dto.userId, actor.id],
        );
        await client.query(`UPDATE training_squad_exit_requests request SET status='CANCELLED',reviewed_by=$3,reviewed_at=clock_timestamp()
          FROM training_squad_memberships membership WHERE request.membership_id=membership.id
          AND membership.semester_id=$1 AND membership.user_id=$2 AND request.status='PENDING'`,
        [semester.id, dto.userId, actor.id]);
        const membership = existing?.squad_id === squadId ? existing : (await client.query<{ id: string }>(
          `INSERT INTO training_squad_memberships(semester_id,squad_id,user_id,source,joined_at)
           VALUES($1,$2,$3,'DIRECT',clock_timestamp()) RETURNING id`, [semester.id, squadId, dto.userId],
        )).rows[0];
        await this.audit(client, actor.id, 'organization.squad.member.assign', 'training_squad_membership', membership.id, {
          squadId, userId: dto.userId, previousSquadId: existing?.squad_id ?? null,
          note: dto.note?.trim() || null, cancelledRequestIds: cancelled.rows.map(row => row.id),
        });
        return membership;
      });
      return { ...result, message: '队员已直接加入分队，相关待处理入队和退队申请已结束' };
    } catch (error) {
      this.rethrowWorkflowConflict(error, '分队归属刚刚发生变化，请刷新后重试');
    }
  }

  @Post('squads/:squadId/applications')
  async apply(
    @CurrentUser() actor: AuthUser,
    @Param('squadId') squadId: string,
    @Body() dto: ApplyToSquadDto,
  ) {
    if (!actor.capabilities.includes('organization.squad.join')) {
      throw new ForbiddenException('只有当前有效的预备役队员可以申请加入分队');
    }
    try {
      const result = await this.db.transaction(async (client) => {
        const semester = await this.requireWorkflowSemester(client);
        await this.lockMember(client, semester.id, actor.id);
        const squad = await this.requireActiveSquad(client, squadId, semester.id);
        await this.requireEligibleReserve(client, semester.id, actor.id, squad.trainee_squadron_id);
        await this.requireNoActiveMembership(client, semester.id, actor.id);
        const created = await client.query<{ id: string }>(
          `INSERT INTO training_squad_join_requests(
             semester_id, squad_id, user_id, request_type, note, created_by
           ) VALUES ($1, $2, $3, 'APPLICATION', $4, $3)
           RETURNING id`,
          [semester.id, squadId, actor.id, dto.note?.trim() || null],
        );
        await this.audit(client, actor.id, 'organization.squad.apply', 'training_squad_join_request', created.rows[0].id, {
          squadId,
        });
        return created.rows[0];
      });
      return { ...result, message: '入队申请已提交，等待分队长确认' };
    } catch (error) {
      this.rethrowWorkflowConflict(error, '你已经向该分队提交过待处理申请');
    }
  }

  @Patch('join-requests/:requestId/review')
  async reviewJoinRequest(
    @CurrentUser() actor: AuthUser,
    @Param('requestId') requestId: string,
    @Body() dto: ReviewRequestDto,
  ) {
    try {
      await this.db.transaction(async (client) => {
        const semester = await this.requireWorkflowSemester(client);
        await this.lockJoinRequestMember(client, semester.id, requestId);
        const requestResult = await client.query<{
          id: string;
          squad_id: string;
          user_id: string;
          request_type: 'INVITATION' | 'APPLICATION';
          status: string;
          squad_status: string;
          trainee_squadron_id: string;
        }>(
          `SELECT request.id, request.squad_id, request.user_id,
                  request.request_type, request.status, squad.status AS squad_status,
                  squad.trainee_squadron_id
           FROM training_squad_join_requests request
           JOIN training_squads squad ON squad.id = request.squad_id
           WHERE request.id = $1 AND request.semester_id = $2
           FOR UPDATE`,
          [requestId, semester.id],
        );
        const request = requestResult.rows[0];
        if (!request) throw new NotFoundException('入队请求不存在');
        if (request.status !== 'PENDING') throw new ConflictException('该入队请求已经处理');
        if (request.request_type === 'INVITATION') {
          if (request.user_id !== actor.id) throw new ForbiddenException('只有受邀队员本人可以确认邀请');
        } else {
          await this.requireManagedSquad(actor, request.squad_id, semester.id, false, client);
          if (!await this.mayAssignSquadMember(actor,request.squad_id,semester.id,request.user_id,client)) {
            throw new ForbiddenException('该申请人不在当前职务的管理范围内。');
          }
        }

        if (dto.decision === 'ACCEPT') {
          if (request.squad_status !== 'ACTIVE') throw new ConflictException('该分队已经归档，不能再接收入队');
          await this.requireEligibleReserve(
            client,
            semester.id,
            request.user_id,
            request.trainee_squadron_id,
          );
          await this.requireNoActiveMembership(client, semester.id, request.user_id);
          await client.query(
            `INSERT INTO training_squad_memberships(
               semester_id, squad_id, user_id, source, joined_at
             ) VALUES ($1, $2, $3, $4, clock_timestamp())`,
            [
              semester.id,
              request.squad_id,
              request.user_id,
              request.request_type === 'INVITATION' ? 'INVITATION' : 'APPLICATION',
            ],
          );
          await client.query(
            `UPDATE training_squad_join_requests
             SET status = 'CANCELLED', reviewed_by = $3, reviewed_at = NOW()
             WHERE semester_id = $1 AND user_id = $2 AND status = 'PENDING' AND id <> $4`,
            [semester.id, request.user_id, actor.id, request.id],
          );
        }
        await client.query(
          `UPDATE training_squad_join_requests
           SET status = $2, reviewed_by = $3, reviewed_at = NOW()
           WHERE id = $1`,
          [request.id, dto.decision === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED', actor.id],
        );
        await this.audit(
          client,
          actor.id,
          dto.decision === 'ACCEPT' ? 'organization.squad.join.accept' : 'organization.squad.join.reject',
          'training_squad_join_request',
          request.id,
          { squadId: request.squad_id, userId: request.user_id, requestType: request.request_type },
        );
      });
      return { message: dto.decision === 'ACCEPT' ? '入队请求已通过，分队归属已经生效' : '入队请求已驳回' };
    } catch (error) {
      this.rethrowWorkflowConflict(error, '该队员已经加入本学期的其他分队');
    }
  }

  @Patch('join-requests/:requestId/cancel')
  async cancelJoinRequest(@CurrentUser() actor: AuthUser, @Param('requestId') requestId: string) {
    await this.db.transaction(async (client) => {
      const semester = await this.requireWorkflowSemester(client);
      await this.lockJoinRequestMember(client, semester.id, requestId);
      const requestResult = await client.query<{
        id: string;
        squad_id: string;
        user_id: string;
        request_type: 'INVITATION' | 'APPLICATION';
        status: string;
      }>(
        `SELECT id, squad_id, user_id, request_type, status
         FROM training_squad_join_requests
         WHERE id = $1 AND semester_id = $2
         FOR UPDATE`,
        [requestId, semester.id],
      );
      const request = requestResult.rows[0];
      if (!request) throw new NotFoundException('入队请求不存在');
      if (request.status !== 'PENDING') throw new ConflictException('该入队请求已经处理');
      if (request.request_type === 'APPLICATION') {
        if (request.user_id !== actor.id) throw new ForbiddenException('只能撤回自己的入队申请');
      } else {
        await this.requireManagedSquad(actor, request.squad_id, semester.id, false, client);
      }
      await client.query(
        `UPDATE training_squad_join_requests
         SET status = 'CANCELLED', reviewed_by = $2, reviewed_at = NOW()
         WHERE id = $1`,
        [request.id, actor.id],
      );
      await this.audit(client, actor.id, 'organization.squad.join.cancel', 'training_squad_join_request', request.id, {});
    });
    return { message: '待处理的入队请求已撤回' };
  }

  @Post('exit-requests')
  async requestExit(@CurrentUser() actor: AuthUser, @Body() dto: ExitSquadDto) {
    if (!actor.capabilities.includes('organization.squad.join')) {
      throw new ForbiddenException('只有预备役分队成员可以申请退队');
    }
    try {
      const result = await this.db.transaction(async (client) => {
        const semester = await this.requireWorkflowSemester(client);
        await this.lockMember(client, semester.id, actor.id);
        const membershipResult = await client.query<{ id: string; squad_id: string }>(
          `SELECT id, squad_id FROM training_squad_memberships
           WHERE semester_id = $1 AND user_id = $2 AND ended_at IS NULL
           FOR UPDATE`,
          [semester.id, actor.id],
        );
        const membership = membershipResult.rows[0];
        if (!membership) throw new BadRequestException('你当前没有可申请退出的分队');
        const created = await client.query<{ id: string }>(
          `INSERT INTO training_squad_exit_requests(membership_id, reason, created_by)
           VALUES ($1, $2, $3) RETURNING id`,
          [membership.id, dto.reason.trim(), actor.id],
        );
        await this.audit(client, actor.id, 'organization.squad.exit.apply', 'training_squad_exit_request', created.rows[0].id, {
          squadId: membership.squad_id,
        });
        return created.rows[0];
      });
      return { ...result, message: '退队申请已提交，等待分队长处理' };
    } catch (error) {
      this.rethrowWorkflowConflict(error, '你已经提交过待处理的退队申请');
    }
  }

  @Patch('exit-requests/:requestId/review')
  async reviewExitRequest(
    @CurrentUser() actor: AuthUser,
    @Param('requestId') requestId: string,
    @Body() dto: ReviewRequestDto,
  ) {
    await this.db.transaction(async (client) => {
      const semester = await this.requireWorkflowSemester(client);
      await this.lockExitRequestMember(client, semester.id, requestId);
      const requestResult = await client.query<{
        id: string;
        membership_id: string;
        squad_id: string;
        user_id: string;
        status: string;
        ended_at: Date | null;
      }>(
        `SELECT request.id, request.membership_id, membership.squad_id,
                membership.user_id, request.status, membership.ended_at
         FROM training_squad_exit_requests request
         JOIN training_squad_memberships membership ON membership.id = request.membership_id
         WHERE request.id = $1 AND membership.semester_id = $2
         FOR UPDATE`,
        [requestId, semester.id],
      );
      const request = requestResult.rows[0];
      if (!request) throw new NotFoundException('退队申请不存在');
      if (request.status !== 'PENDING') throw new ConflictException('该退队申请已经处理');
      await this.requireManagedSquad(actor, request.squad_id, semester.id, false, client);
      if (dto.decision === 'ACCEPT') {
        if (request.ended_at) throw new ConflictException('该队员已经不在此分队中');
        await client.query(
          `UPDATE training_squad_memberships
           SET ended_at = clock_timestamp(), ended_by = $2, end_reason = '队员申请退队'
           WHERE id = $1`,
          [request.membership_id, actor.id],
        );
      }
      await client.query(
        `UPDATE training_squad_exit_requests
         SET status = $2, reviewed_by = $3, reviewed_at = NOW()
         WHERE id = $1`,
        [request.id, dto.decision === 'ACCEPT' ? 'APPROVED' : 'REJECTED', actor.id],
      );
      await this.audit(
        client,
        actor.id,
        dto.decision === 'ACCEPT' ? 'organization.squad.exit.approve' : 'organization.squad.exit.reject',
        'training_squad_exit_request',
        request.id,
        { squadId: request.squad_id, userId: request.user_id },
      );
    });
    return { message: dto.decision === 'ACCEPT' ? '退队申请已通过，分队归属已经结束' : '退队申请已驳回' };
  }

  @Patch('exit-requests/:requestId/cancel')
  async cancelExitRequest(@CurrentUser() actor: AuthUser, @Param('requestId') requestId: string) {
    const result = await this.db.query(
      `UPDATE training_squad_exit_requests request
       SET status = 'CANCELLED', reviewed_by = $2, reviewed_at = NOW()
       FROM training_squad_memberships membership
       WHERE request.id = $1 AND request.membership_id = membership.id
         AND request.status = 'PENDING' AND membership.user_id = $2
       RETURNING request.id`,
      [requestId, actor.id],
    );
    if (!result.rows[0]) throw new NotFoundException('没有可撤回的退队申请');
    return { message: '退队申请已撤回' };
  }

  @Post('squads/:squadId/members/:userId/kick')
  async kickMember(
    @CurrentUser() actor: AuthUser,
    @Param('squadId') squadId: string,
    @Param('userId') userId: string,
    @Body() dto: KickMemberDto,
  ) {
    await this.db.transaction(async (client) => {
      const semester = await this.requireWorkflowSemester(client);
      await this.lockMember(client, semester.id, userId);
      await this.requireManagedSquad(actor, squadId, semester.id, false, client);
      const membershipResult = await client.query<{ id: string }>(
        `SELECT id FROM training_squad_memberships
         WHERE semester_id = $1 AND squad_id = $2 AND user_id = $3 AND ended_at IS NULL
         FOR UPDATE`,
        [semester.id, squadId, userId],
      );
      const membership = membershipResult.rows[0];
      if (!membership) throw new NotFoundException('该队员当前不在此分队');
      const reason = dto.reason?.trim() || '分队长移出队员';
      await client.query(
        `UPDATE training_squad_memberships
         SET ended_at = clock_timestamp(), ended_by = $2, end_reason = $3
         WHERE id = $1`,
        [membership.id, actor.id, reason],
      );
      await client.query(
        `UPDATE training_squad_exit_requests
         SET status = 'CANCELLED', reviewed_by = $2, reviewed_at = NOW()
         WHERE membership_id = $1 AND status = 'PENDING'`,
        [membership.id, actor.id],
      );
      await this.audit(client, actor.id, 'organization.squad.member.kick', 'training_squad_membership', membership.id, {
        squadId,
        userId,
        reason,
      });
    });
    return { message: '队员已移出分队，原归属记录已保留' };
  }

  private async loadManagedSquads(semesterId: string, actorId: string, canConfigure: boolean) {
    const squadsResult = await this.db.query<any>(
      `SELECT squad.id, squad.name, squad.status,
              squadron.code AS "traineeSquadronCode", squadron.name AS "traineeSquadronName",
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
         AND ($2::boolean OR organization_squad_allows($3,'organization.squad.manage',squad.id,squad.semester_id))
       GROUP BY squad.id, squadron.id
       ORDER BY CASE squad.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, squad.name`,
      [semesterId, canConfigure, actorId],
    );
    const ids = squadsResult.rows.map((row: any) => row.id);
    if (!ids.length) return [];
    const [membersResult, joinResult, exitResult] = await Promise.all([
      this.db.query<any>(
        `SELECT membership.id AS "membershipId", membership.squad_id AS "squadId",
                member_user.id, member_user.username, member_user.display_name AS "displayName",
                sm.member_type AS "memberType", membership.joined_at AS "joinedAt"
         FROM training_squad_memberships membership
         JOIN users member_user ON member_user.id = membership.user_id
         JOIN semester_memberships sm
           ON sm.semester_id = membership.semester_id AND sm.user_id = membership.user_id
         WHERE membership.squad_id = ANY($1::uuid[]) AND membership.ended_at IS NULL
         ORDER BY member_user.display_name, member_user.username`,
        [ids],
      ),
      this.db.query<any>(
        `SELECT request.id, request.squad_id AS "squadId", request.request_type AS "requestType",
                request.note, request.created_at AS "createdAt",
                member_user.id AS "userId", member_user.username, member_user.display_name AS "displayName",
                creator.display_name AS "createdByName"
         FROM training_squad_join_requests request
         JOIN users member_user ON member_user.id = request.user_id
         JOIN users creator ON creator.id = request.created_by
         WHERE request.squad_id = ANY($1::uuid[]) AND request.status = 'PENDING'
         ORDER BY request.created_at`,
        [ids],
      ),
      this.db.query<any>(
        `SELECT request.id, membership.squad_id AS "squadId", request.reason,
                request.created_at AS "createdAt", member_user.id AS "userId",
                member_user.username, member_user.display_name AS "displayName"
         FROM training_squad_exit_requests request
         JOIN training_squad_memberships membership ON membership.id = request.membership_id
         JOIN users member_user ON member_user.id = membership.user_id
         WHERE membership.squad_id = ANY($1::uuid[]) AND request.status = 'PENDING'
         ORDER BY request.created_at`,
        [ids],
      ),
    ]);
    return squadsResult.rows.map((squad: any) => ({
      ...squad,
      members: membersResult.rows.filter((row: any) => row.squadId === squad.id),
      joinRequests: joinResult.rows.filter((row: any) => row.squadId === squad.id),
      exitRequests: exitResult.rows.filter((row: any) => row.squadId === squad.id),
    }));
  }

  private async loadReserveContext(semesterId: string, userId: string) {
    const [membershipResult, invitationResult, applicationResult, squadronResult] = await Promise.all([
      this.db.query<any>(
        `SELECT membership.id AS "membershipId", membership.joined_at AS "joinedAt",
                squad.id, squad.name, squadron.code AS "traineeSquadronCode",
                squadron.name AS "traineeSquadronName",
                COALESCE(
                  JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT(
                    'id', captain.id,
                    'username', captain.username,
                    'displayName', captain.display_name
                  )) FILTER (WHERE captain.id IS NOT NULL),
                  '[]'::jsonb
                ) AS captains,
                pending_exit.id AS "pendingExitRequestId",
                pending_exit.reason AS "pendingExitReason"
         FROM training_squad_memberships membership
         JOIN training_squads squad ON squad.id = membership.squad_id
         JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
         LEFT JOIN eligible_training_squad_captains assignment
           ON assignment.squad_id = squad.id AND assignment.ended_at IS NULL
         LEFT JOIN users captain ON captain.id = assignment.user_id
         LEFT JOIN training_squad_exit_requests pending_exit
           ON pending_exit.membership_id = membership.id AND pending_exit.status = 'PENDING'
         WHERE membership.semester_id = $1 AND membership.user_id = $2
           AND membership.ended_at IS NULL
         GROUP BY membership.id, squad.id, squadron.id, pending_exit.id
         LIMIT 1`,
        [semesterId, userId],
      ),
      this.db.query<any>(
        `SELECT request.id, request.note, request.created_at AS "createdAt",
                squad.id AS "squadId", squad.name AS "squadName",
                squadron.name AS "traineeSquadronName",
                creator.display_name AS "invitedByName"
         FROM training_squad_join_requests request
         JOIN training_squads squad ON squad.id = request.squad_id
         JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
         JOIN users creator ON creator.id = request.created_by
         WHERE request.semester_id = $1 AND request.user_id = $2
           AND request.request_type = 'INVITATION' AND request.status = 'PENDING'
         ORDER BY request.created_at`,
        [semesterId, userId],
      ),
      this.db.query<any>(
        `SELECT request.id, request.status, request.note, request.created_at AS "createdAt",
                request.reviewed_at AS "reviewedAt", squad.id AS "squadId",
                squad.name AS "squadName", squadron.name AS "traineeSquadronName"
         FROM training_squad_join_requests request
         JOIN training_squads squad ON squad.id = request.squad_id
         JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
         WHERE request.semester_id = $1 AND request.user_id = $2
           AND request.request_type = 'APPLICATION'
         ORDER BY CASE request.status WHEN 'PENDING' THEN 0 ELSE 1 END, request.created_at DESC
         LIMIT 20`,
        [semesterId, userId],
      ),
      this.db.query<{ squadron_id: string | null }>(
        `SELECT sqm.squadron_id
         FROM semester_memberships sm
         LEFT JOIN squadron_memberships sqm
           ON sqm.user_id = sm.user_id AND sqm.ended_at IS NULL
         WHERE sm.semester_id = $1 AND sm.user_id = $2 AND sm.is_active = TRUE
         LIMIT 1`,
        [semesterId, userId],
      ),
    ]);
    const ownSquadronId = squadronResult.rows[0]?.squadron_id ?? null;
    const availableResult = await this.db.query<any>(
      `SELECT squad.id, squad.name, squadron.code AS "traineeSquadronCode",
              squadron.name AS "traineeSquadronName",
              COALESCE(
                JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT(
                  'id', captain.id,
                  'username', captain.username,
                  'displayName', captain.display_name
                )) FILTER (WHERE captain.id IS NOT NULL),
                '[]'::jsonb
              ) AS captains,
              EXISTS (
                SELECT 1 FROM training_squad_join_requests own_request
                WHERE own_request.semester_id = $1 AND own_request.squad_id = squad.id
                  AND own_request.user_id = $2 AND own_request.request_type = 'APPLICATION'
                  AND own_request.status = 'PENDING'
              ) AS "hasPendingApplication"
       FROM training_squads squad
       JOIN squadrons squadron ON squadron.id = squad.trainee_squadron_id
       LEFT JOIN eligible_training_squad_captains assignment
         ON assignment.squad_id = squad.id AND assignment.ended_at IS NULL
       LEFT JOIN users captain ON captain.id = assignment.user_id
       WHERE squad.semester_id = $1 AND squad.status = 'ACTIVE'
         AND ($3::uuid IS NULL OR squad.trainee_squadron_id = $3)
       GROUP BY squad.id, squadron.id
       ORDER BY squad.name`,
      [semesterId, userId, ownSquadronId],
    );
    return {
      myMembership: membershipResult.rows[0] ?? null,
      myInvitations: invitationResult.rows,
      myApplications: applicationResult.rows,
      availableSquads: availableResult.rows,
    };
  }

  private async requireWorkflowSemester(client?: PoolClient) {
    const sql = `SELECT id, name, status FROM semesters
                 WHERE is_active = TRUE AND status = 'ACTIVE'
                 LIMIT 1${client ? ' FOR SHARE' : ''}`;
    const result = client
      ? await client.query<ActiveSemester>(sql)
      : await this.db.query<ActiveSemester>(sql);
    if (!result.rows[0]) throw new BadRequestException('当前没有可办理分队成员流转的活动学期');
    return result.rows[0];
  }

  private async requireActiveSquad(client: PoolClient, squadId: string, semesterId: string) {
    const result = await client.query<{ id: string; trainee_squadron_id: string }>(
      `SELECT id, trainee_squadron_id FROM training_squads
       WHERE id = $1 AND semester_id = $2 AND status = 'ACTIVE'
       FOR UPDATE`,
      [squadId, semesterId],
    );
    if (!result.rows[0]) throw new NotFoundException('分队不存在或已归档');
    return result.rows[0];
  }

  private async requireManagedSquad(
    actor: AuthUser,
    squadId: string,
    semesterId: string,
    requireActive: boolean,
    client?: PoolClient,
  ) {
    const canConfigure = canConfigureAllSquads(actor);
    if (!canConfigure && !actor.capabilities.includes('organization.squad.manage')) {
      throw new ForbiddenException('当前账号没有配置分队成员的权限');
    }
    const sql = `SELECT squad.id, squad.trainee_squadron_id
       FROM training_squads squad
       WHERE squad.id = $1 AND squad.semester_id = $2
         AND (NOT $3::boolean OR squad.status = 'ACTIVE')
         AND ($4::boolean OR organization_squad_allows($5,'organization.squad.manage',squad.id,squad.semester_id))${client ? ' FOR UPDATE OF squad' : ''}`;
    const params = [squadId, semesterId, requireActive, canConfigure, actor.id];
    const result = client
      ? await client.query<{ id: string; trainee_squadron_id: string }>(sql, params)
      : await this.db.query<{ id: string; trainee_squadron_id: string }>(sql, params);
    if (!result.rows[0]) throw new ForbiddenException('该分队不在你的管理范围内');
    return result.rows[0];
  }

  private async mayAssignSquadMember(
    actor: AuthUser, squadId: string, semesterId: string, userId: string,
    runner: Pick<DatabaseService,'query'> = this.db,
  ) {
    if (canConfigureAllSquads(actor)) return true;
    const { rows: [result] } = await runner.query<{ allowed: boolean }>(
      `SELECT organization_position_allows($1,'organization.squad.manage',$2,$3)
         OR (
           EXISTS (SELECT 1 FROM effective_organization_position_grants
             WHERE user_id=$1 AND capability_code='organization.squad.manage' AND scope_type='ASSIGNED_SQUADS'
               AND (semester_id=$3 OR semester_id IS NULL))
           AND EXISTS (SELECT 1 FROM eligible_training_squad_captains WHERE user_id=$1 AND squad_id=$4 AND ended_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM user_capability_overrides override
             WHERE override.user_id=$1 AND override.capability_code='organization.squad.manage'
               AND override.effect='DENY' AND override.revoked_at IS NULL
               AND override.starts_at<=NOW() AND (override.ends_at IS NULL OR override.ends_at>NOW())
               AND organization_override_matches(override.scope_type,override.scope_id,$2,$3))
         ) AS allowed`, [actor.id,userId,semesterId,squadId],
    );
    return result?.allowed === true;
  }

  private async requireEligibleReserve(
    client: PoolClient,
    semesterId: string,
    userId: string,
    traineeSquadronId: string,
  ) {
    const result = await client.query<{ member_type: MemberType; squadron_id: string | null }>(
      `SELECT sm.member_type, sqm.squadron_id
       FROM semester_memberships sm
       JOIN users user_account ON user_account.id = sm.user_id AND user_account.is_active = TRUE
       LEFT JOIN squadron_memberships sqm
         ON sqm.user_id = sm.user_id AND sqm.ended_at IS NULL
       WHERE sm.semester_id = $1 AND sm.user_id = $2 AND sm.is_active = TRUE
         AND sm.member_type IN ('reserve_first', 'reserve_second')
         AND (user_account.account_permanent OR user_account.left_on IS NULL OR user_account.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
         AND (user_account.joined_on IS NULL OR user_account.joined_on <= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
       LIMIT 1`,
      [semesterId, userId],
    );
    const reserve = result.rows[0];
    if (!reserve) throw new BadRequestException('目标账号不是当前学期有效的预备役队员');
    if (reserve.squadron_id && reserve.squadron_id !== traineeSquadronId) {
      throw new BadRequestException('该队员所属中队与分队的目标中队不一致');
    }
  }

  private async requireNoActiveMembership(client: PoolClient, semesterId: string, userId: string) {
    const result = await client.query(
      `SELECT 1 FROM training_squad_memberships
       WHERE semester_id = $1 AND user_id = $2 AND ended_at IS NULL
       FOR UPDATE`,
      [semesterId, userId],
    );
    if (result.rows[0]) throw new ConflictException('该队员本学期已经加入一个分队');
  }

  private async lockMember(client: PoolClient, semesterId: string, userId: string) {
    // All entry, exit and review paths lock the same member before any request or squad rows.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`squad-membership:${semesterId}:${userId}`]);
  }

  private async lockJoinRequestMember(client: PoolClient, semesterId: string, requestId: string) {
    const request = (await client.query<{ user_id: string }>(
      'SELECT user_id FROM training_squad_join_requests WHERE id=$1 AND semester_id=$2', [requestId, semesterId],
    )).rows[0];
    if (!request) throw new NotFoundException('入队请求不存在');
    await this.lockMember(client, semesterId, request.user_id);
  }

  private async lockExitRequestMember(client: PoolClient, semesterId: string, requestId: string) {
    const request = (await client.query<{ user_id: string }>(
      `SELECT membership.user_id FROM training_squad_exit_requests request
       JOIN training_squad_memberships membership ON membership.id=request.membership_id
       WHERE request.id=$1 AND membership.semester_id=$2`, [requestId, semesterId],
    )).rows[0];
    if (!request) throw new NotFoundException('退队申请不存在');
    await this.lockMember(client, semesterId, request.user_id);
  }

  private async audit(
    client: PoolClient,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>,
  ) {
    await client.query(
      `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [actorId, action, entityType, entityId, JSON.stringify(details)],
    );
  }

  private rethrowWorkflowConflict(error: unknown, duplicateMessage: string): never {
    if ((error as DatabaseError).code === '23505') throw new ConflictException(duplicateMessage);
    throw error;
  }
}
