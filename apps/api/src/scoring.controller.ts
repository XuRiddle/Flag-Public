import { ScoringSummaryService } from './scoring-summary.service';
import { readEdition } from './result-versions';
import { ScoringConfigService } from './scoring-config.service';
import { DeductionsService } from './deductions.service';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsDateString, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { OrganizationAccessService } from './organization-access';
import { DatabaseService } from './database.service';
import { currentSquadScoringMemberIds, scoreReadCapability, scoreWorkspaceAccess } from './scoring-access';
import {
  achievementFactors,
  manualEventLabels,
  manualEventPoints,
  type AchievementLevel,
  type ManualScoreEventType,
} from './scoring-policy';
import type { AuthUser, MemberType } from './types';

const manualTypes = Object.keys(manualEventLabels) as ManualScoreEventType[];
const achievementLevels = Object.keys(achievementFactors) as AchievementLevel[];
const achievementLabels: Record<AchievementLevel, string> = {
  FIRST: '一等奖', SECOND: '二等奖', THIRD: '三等奖', PARTICIPATION: '参与但未获奖',
};

class CreateScoreEventDto {
  @IsString() userId!: string;
  @IsIn(manualTypes) eventType!: ManualScoreEventType;
  @IsDateString() occurredOn!: string;
  @IsOptional() @IsIn(achievementLevels) achievementLevel?: AchievementLevel;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(100) customPoints?: number;
  @IsOptional() @IsString() @MaxLength(240) description?: string;
  @IsOptional() @IsString() @MaxLength(40) expectedVersion?: string;
}

@Controller('scoring')
@UseGuards(AppAuthGuard)
export class ScoringController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService, private readonly policies: ScoringConfigService, private readonly deductions: DeductionsService) {}

  @Get('options')
  @Header('Cache-Control', 'no-store')
  @RequireCapabilities('score.manage')
  async options() {
    const { config, version } = await this.policies.current();
    return {
      eventTypes: manualTypes.map(value => {
        const choice = { value, label: manualEventLabels[value] };
        if (value === 'MANUAL_ADJUSTMENT') return choice;
        if (!value.includes('COMPETITION')) return { ...choice, points: config.manualScores[value] };
        const pointsByLevel = Object.fromEntries(achievementLevels.map(level => [level, {
          reserve: manualEventPoints('reserve_first', value, level, undefined, config),
          other: manualEventPoints('formal', value, level, undefined, config),
        }]));
        return { ...choice, pointsByLevel };
      }),
      achievementLevels: achievementLevels.map(value => ({
        value, label: achievementLabels[value], factor: config.achievementFactors[value],
      })),
      policyVersion: version,
    };
  }

  private async scoreLedgerMembers(user: AuthUser, semesterId: string): Promise<string[] | null> {
    const capability = scoreReadCapability(user);
    const authorized = await new OrganizationAccessService(this.db).managedUserIds(user,capability,semesterId);
    if (user.role === 'admin' || capability !== 'score.workspace.read') return authorized;
    const grants = (user.organizationGrants ?? []).filter(grant=>grant.capabilityCode===capability);
    const inheritedTrainingWorkspace = grants.length>0 && grants.every(grant=>grant.positionCode==='SABER_BEARER' && grant.scopeType==='GLOBAL')
      && !(user.capabilityOverrides ?? []).some(rule=>rule.capabilityCode===capability && rule.effect==='ALLOW');
    if (!inheritedTrainingWorkspace) return authorized;
    // This inherited workspace includes team training totals, but its individual
    // score ledgers historically covered the officer and their disciplinary roster.
    const ids = [...new Set([user.id,...(await this.deductions.scope(user,semesterId)).map(member=>member.id)])];
    return authorized===null ? ids : ids.filter(id=>authorized.includes(id));
  }

  @Get('summary')
  @Header('Cache-Control', 'no-store')
  async summary(@CurrentUser() user: AuthUser) {
    const access = scoreWorkspaceAccess(user);
    if (!access) throw new ForbiddenException('当前账号没有查看计分明细的权限');
    const current = (await this.db.query<{id:string}>('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0];
    if (!current) return { semester: null, members: [] };
    const configured = user.globalCapabilities !== undefined;
    const memberIds = configured ? await this.scoreLedgerMembers(user,current.id)
      : access === 'squad' ? await currentSquadScoringMemberIds(this.db, user.id, current.id) : null;
    const [summary, targets] = await Promise.all([
      this.summaries.get(current.id, this.db, memberIds),
      this.deductions.scope(user, current.id),
    ]);
    const managed = new Set(targets.map((member) => member.id));
    return { semester: { ...summary.semester, baseScore: summary.config.baseScore }, policyVersion: summary.version,
      members: summary.members.filter((m) => m.isActive && (configured || access !== 'managed' || m.id === user.id || managed.has(m.id)))
        .map((m) => ({ ...m, canDeduct: summary.semester.status !== 'CLOSED' && managed.has(m.id) })) };
  }

  @Get('members/:id/events')
  @Header('Cache-Control', 'no-store')
  async events(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const access = scoreWorkspaceAccess(user);
    if (!access) throw new ForbiddenException('当前账号没有查看计分明细的权限');
    const current = (await this.db.query<{ id: string; status:string }>('SELECT id,status FROM semesters WHERE is_active=TRUE')).rows[0];
    if (!current) return [];
    if (user.globalCapabilities !== undefined) {
      const permitted = await this.scoreLedgerMembers(user,current.id);
      if (permitted && !permitted.includes(id)) throw new ForbiddenException('当前账号没有查看该队员计分明细的权限');
    } else if (access === 'squad') {
      const memberIds = await currentSquadScoringMemberIds(this.db, user.id, current.id);
      if (!memberIds.includes(id)) throw new ForbiddenException('该队员不在你的分队管理范围内');
    } else if (access === 'managed' && user.id !== id) {
      const managed = await this.deductions.scope(user, current.id);
      if (!managed.some((member) => member.id === id)) throw new ForbiddenException('当前账号没有查看该队员计分明细的权限');
    }
    const result = await this.db.query(
      `SELECT se.id, se.event_type AS "eventType", se.points::float8 AS points,
              se.description, se.source_type AS "sourceType",
              TO_CHAR(se.occurred_on, 'YYYY-MM-DD') AS "occurredOn",
              se.policy_version AS "policyVersion", se.metadata,
              creator.display_name AS "createdByName", se.created_at AS "createdAt",
              EXISTS (SELECT 1 FROM score_events reversal WHERE reversal.reversed_event_id = se.id) AS reversed
       FROM score_events se
       LEFT JOIN users creator ON creator.id = se.created_by
       WHERE se.user_id = $1 AND se.semester_id = $2
       ORDER BY se.occurred_on DESC, se.created_at DESC`,
      [id, current.id],
    );
    if (current.status === 'CLOSED') {
      const edition = await readEdition(this.db,current.id);
      const version = edition.revisions[0];
      if (!version) return result.rows;
      const originals = new Map(result.rows.map(row=>[row.id,row]));
      for (const change of edition.adjustments) {
        if (change.userId !== id) continue;
        const matched = change.eventId && originals.get(change.eventId);
        if (matched) {
          matched.points = change.points;
          matched.policyVersion = version.policyVersion;
        } else if (!change.eventId) {
          result.rows.unshift({ id: change.id, eventType:change.eventType, points:change.points, description:change.description,
            sourceType:'attendance_record', occurredOn:change.date, policyVersion:version.policyVersion,
            createdByName:'结算重算', createdAt:version.createdAt, reversed:false, metadata:{} });
        }
      }
      return result.rows;
    }
    const pending = await this.db.query(`SELECT ar.id, ar.status AS "eventType", ar.score_points::float8 AS points,
      ts.name || '：' || CASE ar.status WHEN 'LEAVE_APPROVED' THEN '已批准请假'
        WHEN 'LEAVE_PERSONAL' THEN '人工登记事假' WHEN 'LEAVE_SICK' THEN '人工登记病假'
        WHEN 'PRESENT' THEN CASE WHEN ts.session_type='TASK' THEN '正常出任务' ELSE '正常出勤' END ELSE '考勤异常' END AS description,
      'attendance_pending' AS "sourceType", TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "occurredOn",
      ar.policy_version AS "policyVersion", recorder.display_name AS "createdByName", FALSE AS reversed, TRUE AS "isPending"
      FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
      LEFT JOIN users recorder ON recorder.id = ar.recorded_by
      WHERE ar.user_id = $1 AND ts.semester_id = $2 AND ar.score_points <> 0
        AND ts.finalized_at IS NULL AND ts.status <> 'CANCELLED'
      ORDER BY ts.session_date DESC`, [id, current.id]);
    return [...pending.rows, ...result.rows];
  }

  @Post('events')
  @RequireCapabilities('score.manage')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateScoreEventDto) {
    if (dto.eventType === 'MANUAL_ADJUSTMENT' && (!dto.customPoints || !dto.description?.trim())) {
      throw new BadRequestException('人工调整必须填写非零分值和原因');
    }
    return this.db.transaction(async (client) => {
      const semester = await client.query<{ id: string; starts_on: string; ends_on: string }>(
        `SELECT id, TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on,
                TO_CHAR(ends_on, 'YYYY-MM-DD') AS ends_on
         FROM semesters WHERE is_active = TRUE AND status IN ('ACTIVE', 'REVIEW') LIMIT 1 FOR UPDATE`,
      );
      if (!semester.rows[0]) throw new BadRequestException('当前学期已经封账或尚未启用');
      if (dto.occurredOn < semester.rows[0].starts_on || dto.occurredOn > semester.rows[0].ends_on) {
        throw new BadRequestException('计分日期必须位于当前学期范围内');
      }
      const member = await client.query<{ member_type: MemberType; display_name: string }>(
        `SELECT sm.member_type, u.display_name
         FROM semester_memberships sm JOIN users u ON u.id = sm.user_id
         WHERE sm.user_id = $1 AND sm.semester_id = $2 AND sm.is_active = TRUE AND u.is_active = TRUE`,
        [dto.userId, semester.rows[0].id],
      );
      if (!member.rows[0]) throw new NotFoundException('队员不存在');
      await new OrganizationAccessService(this.db).assertMemberScope(actor,'score.manage',dto.userId,semester.rows[0].id,client);

      const policy = await this.policies.get(semester.rows[0].id, client);
      if (dto.expectedVersion !== undefined && dto.expectedVersion !== policy.version) {
        throw new ConflictException('计分配置已更新，请重新打开登记窗口核对分值');
      }
      const points = manualEventPoints(
        member.rows[0].member_type,
        dto.eventType,
        dto.achievementLevel,
        dto.customPoints,
        policy.config,
      );
      if (!points) throw new BadRequestException('该项为 0 分，无需登记');
      if (points < 0) await this.deductions.assert(actor, semester.rows[0].id, dto.userId, client);
      const description = dto.description?.trim() || manualEventLabels[dto.eventType];
      const result = await client.query<{ id: string }>(
        `INSERT INTO score_events(
           user_id, semester_id, source_type, event_type, points, description,
           policy_version, occurred_on, created_by, metadata
         ) VALUES ($1, $2, 'manual_event', $3, $4, $5, $6, $7, $8, $9::jsonb)
         RETURNING id`,
        [
          dto.userId, semester.rows[0].id, dto.eventType, points, description,
          policy.version, dto.occurredOn, actor.id,
          JSON.stringify({ achievementLevel: dto.achievementLevel ?? null, memberType: member.rows[0].member_type }),
        ],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'score_event.create', 'score_event', $2, $3::jsonb)`,
        [actor.id, result.rows[0].id, JSON.stringify({ userId: dto.userId, eventType: dto.eventType, points })],
      );
      return { id: result.rows[0].id, points, message: `计分记录已添加：${points > 0 ? '+' : ''}${points} 分` };
    });
  }

  @Post('events/:id/reverse')
  @RequireCapabilities('score.manage')
  async reverse(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    return this.db.transaction(async (client) => {
      const result = await client.query<{
        user_id: string;
        semester_id: string;
        points: string;
        description: string;
        occurred_on: string;
        event_type: string;
        policy_version: string;
        source_type: string;
        semester_status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';
      }>(
        `SELECT se.user_id, se.semester_id, se.points::text, se.description,
                se.occurred_on, se.event_type, se.policy_version, se.source_type, s.status AS semester_status
         FROM score_events se JOIN semesters s ON s.id = se.semester_id
         WHERE se.id = $1 FOR UPDATE OF se, s`,
        [id],
      );
      const event = result.rows[0];
      if (!event) throw new NotFoundException('计分记录不存在');
      await new OrganizationAccessService(this.db).assertMemberScope(actor,'score.manage',event.user_id,event.semester_id,client);
      if (event.semester_status === 'CLOSED') throw new BadRequestException('该学期已经封账，不能再冲销计分');
      if (event.event_type.includes('REVERSAL')) throw new BadRequestException('不能再次撤销一条冲销记录');
      if (!['manual_event','manual_deduction'].includes(event.source_type)) throw new BadRequestException('请通过原考勤或请假流程更正自动计分');
      const reversed = await client.query('SELECT 1 FROM score_events WHERE reversed_event_id = $1 LIMIT 1', [id]);
      if (reversed.rowCount) throw new BadRequestException('该计分记录已经撤销');

      await client.query(
        `INSERT INTO score_events(
           user_id, semester_id, source_type, event_type, points, description,
           policy_version, occurred_on, created_by, reversed_event_id
         ) VALUES ($1, $2, 'manual_reversal', 'MANUAL_REVERSAL', $3, $4, $5, $6, $7, $8)`,
        [
          event.user_id, event.semester_id, -Number(event.points), `撤销：${event.description}`,
          event.policy_version, event.occurred_on, actor.id, id,
        ],
      );
      await client.query(
        "INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES ($1,'score.reverse','score_event',$2,$3::jsonb)",
        [actor.id,id,JSON.stringify({userId:event.user_id,points:-Number(event.points),policyVersion:event.policy_version})],
      );
      return { message: '原计分记录已通过冲销流水撤回' };
    });
  }
}
