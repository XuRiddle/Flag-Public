import { BadRequestException, Body, ConflictException, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { DeductionsService } from './deductions.service';
import { ScoringConfigService } from './scoring-config.service';
import { scoreSections } from './score-settings';
import { COLLEGES, DEDUCTION_REASONS, policyPenalty, type DeductionReason } from './volunteer-policy';
import type { AuthUser } from './types';

class SavePolicyDto {
  @IsString() @MaxLength(40) expectedVersion!: string;
  @IsObject() config!: Record<string, unknown>;
}
class SaveSectionsDto {
  @IsString() @MaxLength(40) expectedVersion!: string;
  @IsObject() sections!: Record<string, unknown>;
}
class SaveTrainingPolicyDto {
  @IsString() @MaxLength(40) expectedVersion!: string;
  @IsObject() defaults!: Record<string, unknown>;
  @IsObject() penalties!: Record<string, unknown>;
}
class DeductionDto {
  @IsOptional() @IsString() @MaxLength(40) expectedVersion?: string;
  @IsUUID() userId!: string;
  @IsUUID() submissionId!: string;
  @IsIn(Object.keys(DEDUCTION_REASONS)) reason!: DeductionReason;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) occurredOn!: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1000) points?: number;
}

@Controller('scoring')
@UseGuards(AppAuthGuard)
export class ScoringAdminController {
  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService, private readonly deductions: DeductionsService) {}

  @Get('score-settings')
  @Roles('admin', 'observer')
  async scoreSettings() {
    const { semester, version, config } = await this.policies.current();
    return { semester, version, sections: scoreSections(config) };
  }

  @Patch('score-settings/:semesterId')
  @Roles('admin')
  saveSections(@CurrentUser() actor: AuthUser, @Param('semesterId', ParseUUIDPipe) id: string, @Body() dto: SaveSectionsDto) {
    return this.policies.saveSections(id, actor.id, dto.expectedVersion, dto.sections);
  }

  @Get('config')
  @Roles('admin', 'observer')
  async config() { return { ...await this.policies.current(), colleges: COLLEGES }; }

  @Get('rules')
  @Roles('admin')
  rules() { return this.policies.current(); }

  @Get('training-config')
  @Roles('admin', 'observer')
  async trainingConfig() {
    const policy = await this.policies.current();
    return { semester: policy.semester, version: policy.version, defaults: policy.config.trainingDefaults,
      penalties: { WEEKDAY_LEAVE: policy.config.penalties.WEEKDAY_LEAVE, WEEKEND_LEAVE: policy.config.penalties.WEEKEND_LEAVE } };
  }

  @Patch('training-config/:semesterId')
  @Roles('admin')
  saveTraining(@CurrentUser() actor: AuthUser, @Param('semesterId', ParseUUIDPipe) id: string, @Body() dto: SaveTrainingPolicyDto) {
    return this.policies.saveTraining(id, actor.id, dto.expectedVersion, dto.defaults, dto.penalties);
  }

  @Get('config/:semesterId')
  @Roles('admin', 'observer')
  configForSemester(@Param('semesterId', ParseUUIDPipe) id: string) { return this.policies.get(id); }

  @Patch('config/:semesterId')
  @Roles('admin')
  save(@CurrentUser() actor: AuthUser, @Param('semesterId', ParseUUIDPipe) id: string, @Body() dto: SavePolicyDto) {
    return this.policies.save(id, actor.id, dto.expectedVersion, dto.config);
  }

  @Get('deduction-options')
  async options(@CurrentUser() actor: AuthUser) {
    const policy = await this.policies.current();
    const targets = policy.semester.status === 'CLOSED' ? [] : await this.deductions.scope(actor, policy.semester.id);
    const members = targets.length ? (await this.db.query(`SELECT id,display_name AS "displayName",username,college FROM users WHERE id=ANY($1::uuid[]) ORDER BY display_name,username`, [targets.map((m) => m.id)])).rows : [];
    return { semester: { id: policy.semester.id, name: policy.semester.name, status: policy.semester.status,
      startsOn: policy.semester.startsOn, endsOn: policy.semester.endsOn }, policyVersion: policy.version,
      targets: members.map((row) => {
        const target = targets.find((m) => m.id === row.id)!;
        const signedPresets = {
          TRAINING_LATE: policyPenalty(policy.config, target.memberType, 'UNEXCUSED_LATE'),
          ABSENT: policyPenalty(policy.config, target.memberType, 'ABSENT'),
          TASK_LATE: policyPenalty(policy.config, target.memberType, 'TASK_LATE'),
        };
        const presets = Object.fromEntries(Object.entries(signedPresets).map(([key, points]) => [key, -points]));
        return { ...row, memberType: target.memberType, presets, signedPresets };
      }), reasons: Object.entries(DEDUCTION_REASONS).map(([value, label]) => ({ value, label })) };
  }

  @Post('deductions')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: DeductionDto) {
    if (dto.reason === 'OTHER' && (!dto.points || !dto.description?.trim())) throw new BadRequestException('其他扣分必须填写具体理由和大于零的扣分分值');
    if (dto.reason !== 'OTHER' && dto.points !== undefined) throw new BadRequestException('预设分值由主席团配置，不能自行传入分数');
    const day = new Date(`${dto.occurredOn}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== dto.occurredOn) throw new BadRequestException('计分日期无效');
    return this.db.transaction(async (client) => {
      const semester = (await client.query(`SELECT id,status,TO_CHAR(starts_on,'YYYY-MM-DD') AS start,TO_CHAR(ends_on,'YYYY-MM-DD') AS finish
        FROM semesters WHERE is_active=TRUE FOR UPDATE`)).rows[0];
      if (!semester || !['ACTIVE', 'REVIEW'].includes(semester.status)) throw new BadRequestException('当前学期已封账或尚未启用');
      if (dto.occurredOn < semester.start || dto.occurredOn > semester.finish) throw new BadRequestException('计分日期必须位于当前学期内');
      const target = await this.deductions.assert(actor, semester.id, dto.userId, client);
      const existing = (await client.query('SELECT id,points::float8 AS points,metadata FROM score_events WHERE source_type=\'manual_deduction\' AND source_id=$1 AND created_by=$2', [dto.submissionId, actor.id])).rows[0];
      const input = { userId: dto.userId, reason: dto.reason, occurredOn: dto.occurredOn, description: dto.description?.trim() || '', points: dto.points ?? null };
      if (existing) {
        if (Object.entries(input).some(([key, val]) => existing.metadata.input?.[key] !== val)) throw new ConflictException('提交编号已用于其他计分，请重新打开表单');
        return { id: existing.id, points: existing.points, message: '该事项已登记，没有重复计分' };
      }
      const policy = await this.policies.get(semester.id, client);
      if (dto.expectedVersion !== undefined && dto.expectedVersion !== policy.version) throw new ConflictException('计分规则已更新，请重新打开表单核对分值');
      const key = dto.reason === 'TRAINING_LATE' ? 'UNEXCUSED_LATE' : dto.reason === 'ABSENT' ? 'ABSENT' : 'TASK_LATE';
      const points = dto.reason === 'OTHER' ? -dto.points! : policyPenalty(policy.config, target.memberType, key);
      if (!points) throw new BadRequestException('该项当前配置为 0 分，无需登记');
      if (dto.reason !== 'OTHER') {
        const attendance = await client.query(`SELECT 1 FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
          WHERE ar.user_id = $1 AND ts.semester_id = $2 AND ts.session_date = $3::date AND ts.session_type = $4
            AND ts.status <> 'CANCELLED' AND ((ar.status <> 'PRESENT' AND ar.score_points <> 0) OR ts.finalized_at IS NOT NULL) LIMIT 1`,
        [dto.userId, semester.id, dto.occurredOn, dto.reason === 'TASK_LATE' ? 'TASK' : 'TRAINING']);
        if (attendance.rowCount) throw new ConflictException('该队员同日已有待入账考勤或已封账记录，请通过原场次核对，避免重复计分');
        if (dto.reason !== 'TASK_LATE' && (await client.query(
          "SELECT 1 FROM leave_requests WHERE user_id=$1 AND semester_id=$2 AND training_date=$3 AND status='APPROVED'",
          [dto.userId, semester.id, dto.occurredOn],
        )).rowCount) throw new ConflictException('该队员当日请假已获批准，请先核对请假记录');
        const conflict = await client.query(`SELECT 1 FROM score_events e WHERE e.user_id=$1 AND e.semester_id=$2 AND e.occurred_on=$3
          AND e.points<>0 AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id=e.id)
          AND ((e.source_type='manual_deduction' AND e.metadata->>'incidentGroup'=$4)
            OR (e.source_type='attendance_record' AND e.event_type=ANY($5::text[]))) LIMIT 1`,
        [dto.userId, semester.id, dto.occurredOn, dto.reason === 'TASK_LATE' ? 'TASK' : 'TRAINING', dto.reason === 'TASK_LATE' ? ['TASK_LATE', 'TASK_MISSED_DUE_TO_LATE'] : ['EXPLAINED_LATE', 'UNEXCUSED_LATE', 'ABSENT']]);
        if (conflict.rowCount) throw new ConflictException('该队员同日已有相关请假或纪律计分，请先核对并更正原记录，避免重复计分');
      }
      const result = (await client.query(`INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,occurred_on,created_by,metadata)
        VALUES ($1,$2,'manual_deduction',$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`,
      [dto.userId, semester.id, dto.submissionId, `DEDUCTION_${dto.reason}`, points,
        `${DEDUCTION_REASONS[dto.reason]}${dto.description?.trim() ? '：' + dto.description.trim() : ''}`, policy.version, dto.occurredOn, actor.id,
        JSON.stringify({ input, incidentGroup: dto.reason === 'OTHER' ? null : dto.reason === 'TASK_LATE' ? 'TASK' : 'TRAINING', memberType: target.memberType })])).rows[0];
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES ($1,'score.deduct','score_event',$2,$3::jsonb)`, [actor.id, result.id, JSON.stringify({ ...input, appliedPoints: points, policyVersion: policy.version })]);
      return { id: result.id, points, message: `已登记 ${points > 0 ? '+' : ''}${points} 分` };
    });
  }
}
