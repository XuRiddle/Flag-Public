import { OrganizationAccessService, hasUnrestrictedTermAccess } from './organization-access';
import type { CapabilityCode } from './authorization';
import { ScoringConfigService } from './scoring-config.service';
import { createHash } from 'node:crypto';
import { sessionTimeRange } from './training-time';
import { applySessionPriority, assertPriorityRevision, inspectSessionPriority } from './training-priority';
import { ownAttendance } from './attendance-statistics';
import { deleteAttendanceSession, sessionDeletionSnapshot, refundSessionScores } from './training-deletion';
import { policyAttendancePoints, trainingLeaveRule, snapshotLeavePoints } from './volunteer-policy';
import { TRAINING_PERIODS, validTrainingDate, validTrainingTime, type TrainingPeriod, type TrainingDefaults } from './training-policy';
import { settleSession } from './session-settlement';
import { automaticCloseAt, automaticSealAt, automaticallyClosable, automaticallySealable, automationSettingsJoin } from './attendance-automation';
import { existingTrainingAttendanceSql, openTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { defaultTaskRewards, TASK_SIZES, TASK_ATTENDANCE_STATUSES, taskAttendancePoints, taskAudience, type TaskSize, type TaskRule } from './task-policy';
import { assertAudienceRevision, competitionGroupAudience, eligibleTrainingGroupMembers, trainingGroupConflicts, validateGroupTrainingScope } from './competition-groups';
import { applyTrainingAudienceChange, inspectTrainingAudienceChange } from './training-audience-edit';
import type { TrainingLeaveRule } from './training-policy';
import { Type } from 'class-transformer';
import { assertNoManualIncident } from './deduction-duplicates';
import {
  BadRequestException,
  ForbiddenException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  isUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities, SQUAD_ATTENDANCE_RECORDS } from './authorization';
import { DatabaseService } from './database.service';
import { dayOfWeekForIsoDate, isoDatesMatchingWeekdays } from './date-utils';
import {
  attendanceLabels,
  type AttendanceStatus,
} from './scoring-policy';
import type { AuthUser, MemberType } from './types';

const attendanceStatuses = Object.keys(attendanceLabels) as AttendanceStatus[];
const attendanceListScope = `WITH squad_members AS MATERIALIZED (
  SELECT semester_id,user_id FROM current_squad_attendance_members
  WHERE captain_id=$2 AND $3::text='${SQUAD_ATTENDANCE_RECORDS}'
)`;

function attendanceListAllows(memberId: string) {
  return `($1::boolean OR CASE WHEN $3::text='${SQUAD_ATTENDANCE_RECORDS}' THEN EXISTS(
    SELECT 1 FROM squad_members WHERE semester_id=ts.semester_id AND user_id=${memberId}
  ) ELSE organization_position_allows($2,$3,${memberId},ts.semester_id) END)`;
}

class CreateSessionDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsIn(['TRAINING', 'TASK']) sessionType!: 'TRAINING' | 'TASK';
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) sessionDate!: string;
  @IsOptional() @IsIn(TRAINING_PERIODS) trainingPeriod?: TrainingPeriod;
  @IsOptional() @IsString() scheduledTime?: string;
  @IsOptional() @IsString() @MaxLength(5) endTime?: string;
  @IsOptional() @IsString() @MaxLength(120) location?: string;
  @IsOptional() @IsUUID() targetSquadronId?: string | null;
  @IsOptional() @IsUUID() targetGroupId?: string | null;
  @IsOptional() @IsIn(TASK_SIZES) taskSize?: TaskSize;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID('all', { each: true }) participantIds?: string[];
  @IsOptional() @IsString() @MaxLength(1000) taskNotes?: string;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) expectedAudienceRevision?: string;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) expectedPriorityRevision?: string;
  @IsOptional() @IsString() @MaxLength(40) expectedPolicyVersion?: string;
}

class WeekdayPlanDto {
  @IsInt() @Min(0) @Max(6) weekday!: number;
  @IsIn(TRAINING_PERIODS) trainingPeriod!: TrainingPeriod;
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/) scheduledTime!: string;
  @IsOptional() @IsString() @MaxLength(5) endTime?: string;
}

class PublicationRosterDto {
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) sessionDate!: string;
  @IsIn(TRAINING_PERIODS) trainingPeriod!: TrainingPeriod;
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/) scheduledTime!: string;
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) participantIds!: string[];
}

class BatchCreateSessionsDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) startDate!: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) endDate!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(7)
  @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  weekdays!: number[];
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => WeekdayPlanDto)
  weekdayPlans?: WeekdayPlanDto[];
  @IsOptional() @IsString() @MaxLength(40) expectedPolicyVersion?: string;
  @IsOptional() @IsString() @MaxLength(5) scheduledTime?: string;
  @IsOptional() @IsString() @MaxLength(5) endTime?: string;
  @IsOptional() @IsString() @MaxLength(120) location?: string;
  @IsOptional() @IsUUID() targetSquadronId?: string | null;
  @IsOptional() @IsUUID() targetGroupId?: string | null;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) expectedAudienceRevision?: string;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) expectedPriorityRevision?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => PublicationRosterDto)
  rosterSelections?: PublicationRosterDto[];
}

class UpdateSessionDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(5) scheduledTime?: string;
  @IsOptional() @IsString() @MaxLength(5) endTime?: string;
  @IsOptional() @IsString() @MaxLength(120) location?: string;
}

class PreviewAudienceChangeDto {
  @IsOptional() @IsUUID() targetSquadronId?: string | null;
  @IsOptional() @IsUUID() targetGroupId?: string | null;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID('all', { each: true }) participantIds?: string[];
}

class ApplyAudienceChangeDto extends PreviewAudienceChangeDto {
  @Matches(/^[a-f0-9]{64}$/) impactRevision!: string;
  @IsOptional() @IsIn(['CANCEL', 'TRANSFER']) resolution?: 'CANCEL' | 'TRANSFER';
  @IsOptional() @IsUUID() transferSessionId?: string;
}

class CancelSessionDto {
  @IsString() @MinLength(2) @MaxLength(300) reason!: string;
}

class DeleteSessionDto {
  @Matches(/^[a-f0-9]{64}$/) revision!: string;
  @IsIn(['删除训练', '删除任务']) confirmation!: string;
}

interface ActiveSemesterRow {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
}

interface AttendanceItemInput {
  userId: string;
  status: AttendanceStatus;
  notes?: string;
}

class SaveAttendanceDto {
  @IsArray() records!: AttendanceItemInput[];
  @IsOptional() @IsBoolean() closeSession?: boolean;
  @IsOptional() @IsBoolean() finalizeSession?: boolean;
  @IsOptional() @IsInt() @Min(0) expectedRevision?: number;
}

interface ExistingAttendanceRow {
  id: string;
  status: AttendanceStatus;
  notes: string | null;
  score_event_id: string | null;
}

@Controller('attendance')
@UseGuards(AppAuthGuard)
@RequireCapabilities('attendance.read.managed')
export class AttendanceController {
  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  private readCapability(actor: AuthUser): CapabilityCode {
    if (actor.capabilities.includes('attendance.read.managed')) return 'attendance.read.managed';
    if (actor.capabilities.includes('attendance.manage')) return 'attendance.manage';
    if (actor.capabilities.includes(SQUAD_ATTENDANCE_RECORDS)) return SQUAD_ATTENDANCE_RECORDS;
    throw new ForbiddenException('当前职务没有查看考勤的权限。');
  }

  private recordCapability(actor: AuthUser) {
    if (actor.capabilities.includes('attendance.manage')) return 'attendance.manage';
    return actor.capabilities.includes(SQUAD_ATTENDANCE_RECORDS) ? SQUAD_ATTENDANCE_RECORDS : null;
  }

  private async memberScope(actor: AuthUser, capability: CapabilityCode, semesterId: string,
    runner: Pick<DatabaseService, 'query'> = this.db) {
    if (capability !== SQUAD_ATTENDANCE_RECORDS) {
      return new OrganizationAccessService(this.db).managedUserIds(actor, capability, semesterId, runner);
    }
    const { rows } = await runner.query<{ user_id: string }>(
      'SELECT user_id FROM current_squad_attendance_members WHERE captain_id=$1 AND semester_id=$2', [actor.id, semesterId],
    );
    return rows.map(({ user_id }) => user_id);
  }

  private async assertRosterScope(actor: AuthUser, semesterId: string, memberIds: string[],
    runner: Pick<DatabaseService, 'query'> = this.db, capability: CapabilityCode = 'attendance.manage') {
    const scope = await this.memberScope(actor, capability, semesterId, runner);
    if (scope && memberIds.some(id => !scope.includes(id))) throw new ForbiddenException('参训名单包含当前职务管理范围以外的队员。');
  }

  private async restrictPublication(actor: AuthUser, semesterId: string, plan: Awaited<ReturnType<typeof inspectSessionPriority>>, runner: Pick<DatabaseService,'query'> = this.db) {
    const scope = await new OrganizationAccessService(this.db).managedUserIds(actor,'attendance.manage',semesterId,runner);
    if (scope) {
      if (plan.participantIds.some(id => !scope.includes(id))) throw new ForbiddenException('参训名单包含当前职务管理范围以外的队员，请选择范围内人员或小组。');
      plan.preview.members = plan.preview.members.filter(member => scope.includes(member.id));
    }
  }


  @Get('mine')
  @RequireCapabilities()
  async mine(@CurrentUser() user: AuthUser) {
    const semester = (await this.db.query<{ id: string; name: string }>('SELECT id, name FROM semesters WHERE is_active = TRUE')).rows[0] ?? null;
    return { semester, ...await ownAttendance(this.db, user.id, semester?.id ?? null) };
  }

  @Get('options')
  options() {
    return attendanceStatuses.map((value) => ({ value, label: attendanceLabels[value] }));
  }

  @Get('sessions')
  @RequireCapabilities()
  async sessions(@CurrentUser() actor: AuthUser) {
    const readCapability = this.readCapability(actor);
    const global = readCapability !== SQUAD_ATTENDANCE_RECORDS && hasUnrestrictedTermAccess(actor, readCapability);
    const result = await this.db.query(
      `${attendanceListScope}
       SELECT ts.id, ts.name, ts.session_type AS "sessionType",
              TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
              ts.training_period AS "trainingPeriod", ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt", ts.task_size AS "taskSize",
              ts.location, ts.status, ts.target_squadron_id AS "targetSquadronId",
              sq.name AS "targetSquadronName", ts.target_group_id AS "targetGroupId", ts.target_group_name AS "targetGroupName",
              ts.finalized_at AS "finalizedAt", ts.cancellation_reason AS "cancellationReason",
              ts.cancelled_at AS "cancelledAt", canceller.display_name AS "cancelledByName",
              creator.display_name AS "createdByName",
              COUNT(ar.id)::int AS "recordedCount",
              COUNT(ar.id) FILTER (WHERE ar.status = 'PRESENT')::int AS "presentCount",
              COUNT(ar.id) FILTER (WHERE ar.status NOT IN ('PRESENT', 'LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'))::int AS "exceptionCount"
       FROM training_sessions ts
       JOIN semesters s ON s.id = ts.semester_id AND s.is_active = TRUE
       LEFT JOIN squadrons sq ON sq.id = ts.target_squadron_id
       LEFT JOIN attendance_records ar ON ar.session_id = ts.id
         AND ${attendanceListAllows('ar.user_id')}
       LEFT JOIN users creator ON creator.id = ts.created_by
       LEFT JOIN users canceller ON canceller.id = ts.cancelled_by
       WHERE ts.status <> 'CANCELLED'
         AND ts.finalized_at IS NULL
         AND ($1::boolean OR EXISTS(SELECT 1 FROM semester_memberships visible_member
           WHERE visible_member.semester_id=ts.semester_id
             AND (${trainingAudienceSql('ts','visible_member.user_id')} OR EXISTS(SELECT 1 FROM attendance_records visible_record WHERE visible_record.session_id=ts.id AND visible_record.user_id=visible_member.user_id))
             AND ${attendanceListAllows('visible_member.user_id')}))
       GROUP BY ts.id, sq.name, creator.display_name, canceller.display_name
       ORDER BY ts.session_date ASC, ts.scheduled_at ASC NULLS LAST, ts.id ASC`,
      [global,actor.id,readCapability],
    );
    return result.rows;
  }

  @Get('sessions/history')
  @RequireCapabilities()
  async finalizedSessionHistory(@CurrentUser() actor: AuthUser) {
    const readCapability = this.readCapability(actor);
    const global = readCapability !== SQUAD_ATTENDANCE_RECORDS && hasUnrestrictedTermAccess(actor, readCapability);
    const result = await this.db.query(
      `${attendanceListScope}
       SELECT ts.id, ts.name, ts.session_type AS "sessionType",
              TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
              ts.training_period AS "trainingPeriod", ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",
              ts.location, ts.target_squadron_id AS "targetSquadronId",
              sq.name AS "targetSquadronName", ts.target_group_id AS "targetGroupId", ts.target_group_name AS "targetGroupName",
              ts.finalized_at AS "finalizedAt", ts.task_size AS "taskSize",
              s.name AS "semesterName", COUNT(ar.id)::int AS "recordedCount"
       FROM training_sessions ts
       JOIN semesters s ON s.id = ts.semester_id
       LEFT JOIN squadrons sq ON sq.id = ts.target_squadron_id
       LEFT JOIN attendance_records ar ON ar.session_id = ts.id
         AND ${attendanceListAllows('ar.user_id')}
       WHERE ts.finalized_at IS NOT NULL AND ts.status <> 'CANCELLED'
         AND ($1::boolean OR EXISTS(SELECT 1 FROM semester_memberships visible_member
           WHERE visible_member.semester_id=ts.semester_id
             AND (${trainingAudienceSql('ts','visible_member.user_id')} OR EXISTS(SELECT 1 FROM attendance_records visible_record WHERE visible_record.session_id=ts.id AND visible_record.user_id=visible_member.user_id))
             AND ${attendanceListAllows('visible_member.user_id')}))
       GROUP BY ts.id, sq.name, s.name
       ORDER BY ts.session_date ASC, ts.scheduled_at ASC NULLS LAST, ts.id ASC`,
      [global,actor.id,readCapability],
    );
    return result.rows;
  }

  @Get('sessions/cancelled')
  @RequireCapabilities()
  async cancelledSessionHistory(@CurrentUser() actor: AuthUser) {
    const readCapability = this.readCapability(actor);
    const global = readCapability !== SQUAD_ATTENDANCE_RECORDS && hasUnrestrictedTermAccess(actor, readCapability);
    const result = await this.db.query(
      `${attendanceListScope}
       SELECT ts.id, ts.name, ts.session_type AS "sessionType",
              TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
              ts.training_period AS "trainingPeriod", ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",
              ts.task_size AS "taskSize", ts.location, ts.status,
              ts.target_squadron_id AS "targetSquadronId", sq.name AS "targetSquadronName",
              ts.target_group_id AS "targetGroupId", ts.target_group_name AS "targetGroupName",
              s.name AS "semesterName", s.status AS "semesterStatus", ts.finalized_at AS "finalizedAt",
              ts.cancellation_reason AS "cancellationReason", ts.cancelled_at AS "cancelledAt",
              canceller.display_name AS "cancelledByName", COUNT(ar.id)::int AS "recordedCount"
       FROM training_sessions ts
       JOIN semesters s ON s.id = ts.semester_id
       LEFT JOIN squadrons sq ON sq.id = ts.target_squadron_id
       LEFT JOIN users canceller ON canceller.id = ts.cancelled_by
       LEFT JOIN attendance_records ar ON ar.session_id = ts.id
         AND ${attendanceListAllows('ar.user_id')}
       WHERE ts.status = 'CANCELLED'
         AND ($1::boolean OR EXISTS(SELECT 1 FROM semester_memberships visible_member
           WHERE visible_member.semester_id=ts.semester_id
             AND (${trainingAudienceSql('ts','visible_member.user_id')} OR EXISTS(SELECT 1 FROM attendance_records visible_record WHERE visible_record.session_id=ts.id AND visible_record.user_id=visible_member.user_id))
             AND ${attendanceListAllows('visible_member.user_id')}))
       GROUP BY ts.id, s.id, sq.name, canceller.display_name
       ORDER BY ts.session_date ASC, ts.scheduled_at ASC NULLS LAST, ts.id ASC`,
      [global,actor.id,readCapability],
    );
    return result.rows;
  }

  @Get('scheduling-context')
  async schedulingContext(@CurrentUser() user: AuthUser) {
    const semester = await this.activeSemester();
    const policy = semester ? await this.policies.get(semester.id) : null;
    const defaults = policy?.config.trainingDefaults;
    const { specialLeavePenalty, ...publicDefaults } = defaults ?? {};
    const squadrons = await this.db.query<{ id: string; name: string }>(
      `SELECT id, name FROM squadrons WHERE status = 'ACTIVE' ORDER BY entry_year, code`,
    );
    const groups = semester ? (await this.db.query(
      `SELECT cg.id, cg.name, cg.revision, COUNT(gm.user_id)::int AS "memberCount"
       FROM competition_groups cg LEFT JOIN competition_group_members gm ON gm.group_id = cg.id
       WHERE cg.semester_id = $1 AND cg.status = 'ACTIVE' GROUP BY cg.id ORDER BY cg.name`, [semester.id],
    )).rows : [];
    return { semester, defaults: defaults ? (user.role === 'admin' ? defaults : publicDefaults) : null,
      policyVersion: policy?.version ?? null, taskRewards: policy?.config.taskRewards ?? defaultTaskRewards(), squadrons: squadrons.rows, groups };
  }

  @Get('task-candidates')
  @RequireCapabilities('attendance.manage')
  async taskCandidates(@CurrentUser() actor: AuthUser) {
    const semester = await this.requireActiveSemester();
    const candidates = await eligibleTrainingGroupMembers(this.db, semester.id, undefined, undefined, false);
    const scope = await new OrganizationAccessService(this.db).managedUserIds(actor,'attendance.manage',semester.id);
    return scope ? candidates.filter(member=>scope.includes(member.id)) : candidates;
  }

  private async publicationPlan(runner: Pick<DatabaseService, 'query'>, semester: ActiveSemesterRow, dto: CreateSessionDto,
    policy: Awaited<ReturnType<ScoringConfigService['get']>>) {
    if (!validTrainingDate(dto.sessionDate) || dto.sessionDate < semester.startsOn || dto.sessionDate > semester.endsOn) throw new BadRequestException('场次日期必须位于当前学期范围内');
    if (dto.name.trim().length < 2) throw new BadRequestException('场次名称至少需要 2 个字符');
    const task = dto.sessionType === 'TASK' ? await taskAudience(runner,semester.id,dto.sessionDate,dto.taskSize,dto.participantIds) : null;
    if (task && (dto.trainingPeriod || dto.targetSquadronId || dto.targetGroupId)) throw new BadRequestException('任务请直接勾选出任务人员，不同时指定训练范围');
    if (!task && (dto.taskSize || dto.taskNotes)) throw new BadRequestException('训练场次不能指定任务类型或任务说明');
    const period = task ? 'TASK' : dto.trainingPeriod ?? (dayOfWeekForIsoDate(dto.sessionDate) === 0 ? 'WEEKEND' : 'WEEKDAY');
    validateGroupTrainingScope(dto.targetGroupId,dto.targetSquadronId,period);
    await this.assertActiveSquadron(runner,dto.targetSquadronId);
    const group = await competitionGroupAudience(runner,semester.id,dto.targetGroupId);
    if (period !== 'TASK' && !policy.config.trainingDefaults.enabledPeriods.includes(period)) throw new BadRequestException('该训练类型尚未启用，请联系管理员');
    const time = dto.scheduledTime || (period === 'WEEKDAY' ? policy.config.trainingDefaults.smallTime : period === 'WEEKEND' ? policy.config.trainingDefaults.largeTime : '');
    const range = sessionTimeRange(dto.sessionDate, time, dto.endTime, !task);
    const priority = await inspectSessionPriority(runner,{ semesterId:semester.id,sessionDate:dto.sessionDate,
      scheduledAt:range.scheduledAt,endsAt:range.endsAt,sessionType:dto.sessionType,targetSquadronId:dto.targetSquadronId ?? null,
      targetGroupId:dto.targetGroupId ?? null,participantIds:dto.participantIds,defaultMemberIds:task?.memberIds ?? group?.memberIds });
    const regular = period !== 'TASK' && period !== 'SPECIAL' ? await this.existingTrainingDates(semester.id,[dto.sessionDate],dto.targetSquadronId,runner) : new Map<string,string[]>();
    const duplicates = await runner.query<{ name:string }>(`SELECT name FROM training_sessions WHERE semester_id=$1 AND session_date=$2::date
      AND status<>'CANCELLED' AND (( $3='TASK' AND name=$4 AND training_period<>'SPECIAL' AND target_squadron_id IS NULL)
        OR ($3='SPECIAL' AND scheduled_at=$5::timestamptz AND
          (($6::uuid IS NOT NULL AND target_group_id=$6) OR ($6::uuid IS NULL AND target_group_id IS NULL AND name=$4
            AND ($7::uuid IS NULL OR target_squadron_id IS NULL OR target_squadron_id=$7)))))`,
    [semester.id,dto.sessionDate,period,dto.name.trim(),dto.sessionDate+'T'+time+':00+08:00',dto.targetGroupId ?? null,dto.targetSquadronId ?? null]);
    const existingNames = [...new Set([...(regular.get(dto.sessionDate) ?? []),...duplicates.rows.map(row=>row.name)])];
    return { priority,group,task,time,period,existingNames,...range };
  }

  @Post('sessions/preview')
  @RequireCapabilities('attendance.manage')
  async previewSession(@CurrentUser() actor: AuthUser, @Body() dto: CreateSessionDto) {
    const semester = await this.requireActiveSemester();
    const policy = await this.policies.get(semester.id);
    const plan = await this.publicationPlan(this.db,semester,dto,policy);
    await this.restrictPublication(actor,semester.id,plan.priority);
    const conflict = plan.existingNames.length>0 || plan.priority.preview.conflict;
    return { policyVersion:policy.version,audienceRevision:plan.task?.audienceRevision ?? plan.group?.audienceRevision,
      priorityRevision:plan.priority.revision,members:plan.priority.preview.members.filter(member=>member.selected),groupName:plan.group?.name,
      taskSize:dto.taskSize,taskRule:plan.task ? {version:policy.version,points:policy.config.taskRewards[dto.taskSize!]} : undefined,
      createCount:conflict?0:1,skippedCount:conflict?1:0,
      items:[{ sessionDate:dto.sessionDate,dayOfWeek:dayOfWeekForIsoDate(dto.sessionDate),trainingPeriod:plan.period,
        scheduledTime:plan.time,endTime:plan.endTime,conflict,existingNames:plan.existingNames,roster:plan.priority.preview }] };
  }

  @Post('sessions')
  @RequireCapabilities('attendance.manage')
  async createSession(@CurrentUser() user: AuthUser, @Body() dto: CreateSessionDto) {
    if (!validTrainingDate(dto.sessionDate)) throw new BadRequestException('场次日期无效');
    if (dto.scheduledTime && !validTrainingTime(dto.scheduledTime)) throw new BadRequestException('集合时间格式不正确');
    if (dto.name.trim().length < 2) throw new BadRequestException('场次名称至少需要 2 个字符');
    if (dto.sessionType === 'TASK' && dto.trainingPeriod) throw new BadRequestException('任务场次不能同时指定训练类型');
    if (dto.sessionType === 'TASK' && dto.targetSquadronId) throw new BadRequestException('任务场次暂不支持指定中队');
    if (dto.sessionType === 'TASK' && (!validTrainingTime(dto.scheduledTime ?? '') || dto.targetGroupId)) throw new BadRequestException('请填写任务集合时间，并直接勾选出任务人员');
    if (dto.sessionType === 'TRAINING' && (dto.taskSize || dto.taskNotes)) throw new BadRequestException('训练场次不能指定任务类型或任务名单');
    try {
      const id = await this.db.transaction(async (client) => {
        const semester = (await client.query<ActiveSemesterRow>(
          `SELECT id,name,TO_CHAR(starts_on,'YYYY-MM-DD') AS "startsOn",TO_CHAR(ends_on,'YYYY-MM-DD') AS "endsOn"
           FROM semesters WHERE is_active=TRUE AND status='ACTIVE' FOR UPDATE`,
        )).rows[0];
        if (!semester) throw new BadRequestException('当前学期未开放新建场次');
        if (dto.sessionDate < semester.startsOn || dto.sessionDate > semester.endsOn) throw new BadRequestException('场次日期必须位于当前学期范围内');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`training-schedule:${semester.id}`]);
        const policy = await this.policies.get(semester.id, client);
        if (dto.expectedPolicyVersion && dto.expectedPolicyVersion !== policy.version) throw new ConflictException('训练设置已变化，请重新预览');
        await this.assertActiveSquadron(client, dto.targetSquadronId);
        // Older clients omit the type. New publication forms always send an explicit selection.
        const trainingPeriod = dto.sessionType === 'TASK' ? 'TASK' : dto.trainingPeriod ?? (dayOfWeekForIsoDate(dto.sessionDate) === 0 ? 'WEEKEND' : 'WEEKDAY');
        validateGroupTrainingScope(dto.targetGroupId, dto.targetSquadronId, trainingPeriod);
        const group = await competitionGroupAudience(client, semester.id, dto.targetGroupId);
        const task = dto.sessionType === 'TASK' ? await taskAudience(client, semester.id, dto.sessionDate, dto.taskSize, dto.participantIds) : null;
        const taskRule: TaskRule | null = task ? { version: policy.version, points: policy.config.taskRewards[dto.taskSize!] } : null;
        assertAudienceRevision(dto.expectedAudienceRevision, task?.audienceRevision ?? group?.audienceRevision);
        let rule = null;
        if (trainingPeriod !== 'TASK') {
          if (!policy.config.trainingDefaults.enabledPeriods.includes(trainingPeriod)) throw new BadRequestException('该训练类型尚未启用，请由管理员在训练默认信息设置中启用');
          try { rule = trainingLeaveRule(policy.config, policy.version, trainingPeriod); }
          catch (error) { throw new BadRequestException((error as Error).message); }
          const existing = await this.existingTrainingDates(semester.id, [dto.sessionDate], dto.targetSquadronId, client);
          if (trainingPeriod !== 'SPECIAL' && existing.has(dto.sessionDate)) throw new ConflictException('该日期已经安排小训练或大训练；特殊训练可另行发布');
          await this.assertCompatibleLeaves(client, semester.id, dto.sessionDate, trainingPeriod, dto.targetSquadronId);
        }
        const time = dto.scheduledTime || (trainingPeriod === 'WEEKDAY' ? policy.config.trainingDefaults.smallTime : trainingPeriod === 'WEEKEND' ? policy.config.trainingDefaults.largeTime : '');
        if (trainingPeriod === 'SPECIAL' && !time) throw new BadRequestException('请为特殊训练填写集合时间');
        const scheduledAt = time ? `${dto.sessionDate}T${time}:00+08:00` : null;
        const allocation = await this.publicationPlan(client,semester,dto,policy);
        await this.restrictPublication(user,semester.id,allocation.priority,client);
        if (allocation.existingNames.length) throw new ConflictException('该日期已经存在有效场次：'+allocation.existingNames.join('、'));
        assertPriorityRevision(dto.expectedPriorityRevision,allocation.priority);
        const result = await client.query<{ id: string }>(
          `INSERT INTO training_sessions(
             semester_id, name, session_type, session_date, training_period,
             scheduled_at, location, created_by, leave_rule_snapshot, target_squadron_id, target_group_id, target_group_name,
             task_size, task_rule_snapshot, task_notes, ends_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14::jsonb, $15, $16)
           RETURNING id`,
          [
            semester.id, dto.name.trim(), dto.sessionType, dto.sessionDate,
            trainingPeriod, scheduledAt, dto.location?.trim() || policy.config.trainingDefaults.location, user.id, rule ? JSON.stringify(rule) : null,
            dto.targetSquadronId ?? null,
            group?.id ?? null, group?.name ?? null,
            task ? dto.taskSize : null, taskRule ? JSON.stringify(taskRule) : null, dto.taskNotes?.trim() ?? '',
            allocation.endsAt,
          ],
        );
        await applySessionPriority(client,this.policies,user.id,result.rows[0].id,allocation.priority);
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'attendance.session.create', 'training_session', $2, $3::jsonb)`,
          [user.id, result.rows[0].id, JSON.stringify({ sessionDate: dto.sessionDate, sessionType: dto.sessionType, trainingPeriod,
            scheduledTime: time, endTime: allocation.endTime, targetSquadronId: dto.targetSquadronId ?? null, targetGroupId: group?.id ?? null,
            participantIds: allocation.priority.participantIds, priorityImpact: {excluded: allocation.priority.preview.excludedCount,transferred: allocation.priority.preview.transferCount,leaves: allocation.priority.preview.transferLeaveCount}, taskSize: dto.taskSize, taskRule, policyVersion: policy.version })],
        );
        return result.rows[0].id;
      });
      return { id, message: '训练或任务场次已创建' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('该日期已经存在同名的有效场次');
      }
      throw error;
    }
  }

  @Post('sessions/batch-preview')
  @RequireCapabilities('attendance.manage')
  async previewBatch(@CurrentUser() actor: AuthUser, @Body() dto: BatchCreateSessionsDto) {
    const semester = await this.requireActiveSemester();
    await this.assertActiveSquadron(this.db, dto.targetSquadronId);
    const dates = this.batchDates(dto, semester);
    const policy = await this.policies.get(semester.id);
    const plans = this.weekdayPlans(dto, policy.config.trainingDefaults);
    for (const plan of plans) validateGroupTrainingScope(dto.targetGroupId, dto.targetSquadronId, plan.trainingPeriod);
    const group = await competitionGroupAudience(this.db, semester.id, dto.targetGroupId);
    for (const plan of plans) {
      if (!policy.config.trainingDefaults.enabledPeriods.includes(plan.trainingPeriod)) throw new BadRequestException('所选训练类型尚未启用，请重新选择或联系管理员');
      try { trainingLeaveRule(policy.config, policy.version, plan.trainingPeriod); }
      catch (error) { throw new BadRequestException((error as Error).message); }
    }
    const items = await this.batchItems(dto, semester.id, dates, plans, this.db, group?.memberIds);
    await this.assertRosterScope(actor,semester.id,group?.memberIds ?? []);
    for (const item of items) await this.restrictPublication(actor,semester.id,item.priority);
    for (const item of items.filter((row) => !row.conflict)) await this.assertCompatibleLeaves(this.db, semester.id, item.sessionDate, item.trainingPeriod, dto.targetSquadronId);
    return {
      semester,
      policyVersion: policy.version,
      audienceRevision: group?.audienceRevision,
      members: group?.members ?? [], groupName: group?.name,
      priorityRevision: this.batchPriorityRevision(items),
      items: items.map(({ priority, ...item }) => ({ ...item, roster: priority.preview })),
      createCount: items.filter((item) => !item.conflict).length,
      skippedCount: items.filter((item) => item.conflict).length,
    };
  }

  @Post('sessions/batch')
  @RequireCapabilities('attendance.manage')
  async createBatch(@CurrentUser() actor: AuthUser, @Body() dto: BatchCreateSessionsDto) {
    const result = await this.db.transaction(async (client) => {
      const semesterResult = await client.query<ActiveSemesterRow>(
        `SELECT id, name, TO_CHAR(starts_on, 'YYYY-MM-DD') AS "startsOn",
                TO_CHAR(ends_on, 'YYYY-MM-DD') AS "endsOn"
         FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1 FOR UPDATE`,
      );
      const semester = semesterResult.rows[0];
      if (!semester) throw new BadRequestException('当前学期未开放批量新建场次');
      const dates = this.batchDates(dto, semester);
      const policy = await this.policies.get(semester.id, client);
      await this.assertActiveSquadron(client, dto.targetSquadronId);
      const plans = this.weekdayPlans(dto, policy.config.trainingDefaults);
      for (const plan of plans) validateGroupTrainingScope(dto.targetGroupId, dto.targetSquadronId, plan.trainingPeriod);
      const group = await competitionGroupAudience(client, semester.id, dto.targetGroupId);
      assertAudienceRevision(dto.expectedAudienceRevision, group?.audienceRevision);
      if (dto.expectedPolicyVersion && dto.expectedPolicyVersion !== policy.version) throw new ConflictException('训练扣分设置已更新，请重新预览后发布');
      if (plans.some((plan) => !policy.config.trainingDefaults.enabledPeriods.includes(plan.trainingPeriod))) throw new BadRequestException('所选训练类型已停用，请重新选择或联系管理员');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`training-schedule:${semester.id}`]);
      const items = await this.batchItems(dto, semester.id, dates, plans, client, group?.memberIds);
      await this.assertRosterScope(actor,semester.id,group?.memberIds ?? [],client);
      for (const item of items) await this.restrictPublication(actor,semester.id,item.priority,client);
      if (dto.expectedPriorityRevision && dto.expectedPriorityRevision !== this.batchPriorityRevision(items)) throw new ConflictException('参训名单、场次或请假已变化，请重新预览排期');
      const createdIds: string[] = [];
      for (const plan of items) {
        if (plan.conflict) continue;
        const { sessionDate, trainingPeriod } = plan;
        await this.assertCompatibleLeaves(client, semester.id, sessionDate, trainingPeriod, dto.targetSquadronId);
        let rule;
        try { rule = trainingLeaveRule(policy.config, policy.version, trainingPeriod); }
        catch (error) { throw new BadRequestException((error as Error).message); }
        const scheduledAt = plan.scheduledTime
          ? `${sessionDate}T${plan.scheduledTime}:00+08:00`
          : null;
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO training_sessions(
             semester_id, name, session_type, session_date, training_period,
             scheduled_at, location, created_by, leave_rule_snapshot, target_squadron_id, target_group_id, target_group_name, ends_at
           ) VALUES ($1, $2, 'TRAINING', $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            semester.id, dto.name.trim(), sessionDate, trainingPeriod,
            scheduledAt, dto.location?.trim() || policy.config.trainingDefaults.location, actor.id, JSON.stringify(rule),
            dto.targetSquadronId ?? null,
            group?.id ?? null, group?.name ?? null,
            sessionTimeRange(sessionDate, plan.scheduledTime, plan.endTime, true).endsAt,
          ],
        );
        if (inserted.rows[0]) {
          createdIds.push(inserted.rows[0].id);
          await applySessionPriority(client,this.policies,actor.id,inserted.rows[0].id,plan.priority);
        }
      }
      const skipped = items.length - createdIds.length;
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'attendance.sessions.batch_create', 'semester', $2, $3::jsonb)`,
        [actor.id, semester.id, JSON.stringify({
          name: dto.name.trim(), startDate: dto.startDate, endDate: dto.endDate,
          weekdays: dto.weekdays, weekdayPlans: plans, targetSquadronId: dto.targetSquadronId ?? null,
          targetGroupId: group?.id ?? null, participantIds: group?.memberIds,
          policyVersion: policy.version, created: createdIds.length, skipped,
        })],
      );
      return { createdIds, skipped };
    });
    return {
      firstId: result.createdIds[0] ?? null,
      created: result.createdIds.length,
      skipped: result.skipped,
      message: result.createdIds.length
        ? `已创建 ${result.createdIds.length} 个训练场次，跳过 ${result.skipped} 个重复场次`
        : `没有新增场次，所选的 ${result.skipped} 个场次均已安排`,
    };
  }

  @Patch('sessions/:id')
  @RequireCapabilities('attendance.manage')
  async updateSession(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateSessionDto,
  ) {
    if (dto.name === undefined && dto.scheduledTime === undefined && dto.endTime === undefined && dto.location === undefined) {
      throw new BadRequestException('请至少修改一项场次信息');
    }
    const normalizedName = dto.name?.trim();
    if (dto.name !== undefined && (!normalizedName || normalizedName.length < 2)) {
      throw new BadRequestException('场次名称至少需要 2 个字符');
    }
    if (dto.scheduledTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dto.scheduledTime)) {
      throw new BadRequestException('集合时间格式不正确');
    }
    try {
      await this.db.transaction(async (client) => {
        await this.lockSessionSemester(client, id);
        await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
        const current = await client.query<{
          session_date: string;
          session_type: string;
          scheduled_time: string | null;
          end_time: string | null;
          status: 'PLANNED' | 'OPEN' | 'CLOSED' | 'CANCELLED';
          semester_status: 'DRAFT' | 'ACTIVE' | 'REVIEW' | 'CLOSED';
          recorded_count: number;
          leave_count: number;
          finalized_at: string | null;
          target_group_id: string | null;
          roster_frozen: boolean;
          task_size: TaskSize | null;
          target_squadron_id: string | null;
          semester_id: string;
        }>(
          `SELECT TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date, ts.status, ts.session_type,
                  TO_CHAR(ts.scheduled_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS scheduled_time,
                  TO_CHAR(ts.ends_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS end_time,
                  s.status AS semester_status, ts.finalized_at, ts.target_group_id, ts.roster_frozen, ts.task_size, ts.target_squadron_id, ts.semester_id,
                  (SELECT COUNT(*)::int FROM leave_requests lr WHERE (lr.training_session_id = ts.id OR
                    (lr.training_session_id IS NULL AND ts.session_type = 'TRAINING' AND lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date
                     AND ${trainingAudienceSql('ts', 'lr.user_id')}))) AS leave_count,
                  (SELECT COUNT(*)::int FROM attendance_records ar WHERE ar.session_id = ts.id) AS recorded_count
           FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
           WHERE ts.id = $1 FOR UPDATE OF ts, s`,
          [id],
        );
        const session = current.rows[0];
        if (!session) throw new NotFoundException('训练场次不存在');
        if (session.semester_status === 'CLOSED' || session.semester_status === 'DRAFT') {
          throw new BadRequestException('当前学期状态不允许修改场次');
        }
        if (session.finalized_at) throw new BadRequestException('已封账的场次不能修改');
        if (session.status === 'CLOSED') throw new BadRequestException('已关闭的场次不能修改');
        if (session.leave_count > 0) throw new BadRequestException('已有请假记录，不能再编辑场次信息');
        if (session.status === 'CANCELLED') throw new BadRequestException('已取消的场次不能修改');
        if (session.recorded_count > 0) throw new BadRequestException('已经产生考勤记录，不能再修改场次信息');
        const timeChanged = dto.scheduledTime !== undefined || dto.endTime !== undefined;
        const range = timeChanged ? sessionTimeRange(session.session_date,
          (dto.scheduledTime === undefined ? session.scheduled_time : dto.scheduledTime) ?? '',
          dto.endTime === undefined ? session.end_time : dto.endTime, session.session_type === 'TRAINING') : null;
        const scheduledAt = range?.scheduledAt ?? null;
        if (dto.scheduledTime !== undefined) {
          if ((session.target_group_id || session.task_size) && !scheduledAt) throw new BadRequestException('备赛训练和任务必须保留集合时间');
          const memberIds = (await client.query<{ user_id: string }>(
            'SELECT user_id FROM training_session_participants WHERE session_id = $1', [id],
          )).rows.map((item) => item.user_id);
          const conflicts = await trainingGroupConflicts(client, { semesterId: session.semester_id, sessionDate: session.session_date,
            scheduledAt, targetSquadronId: session.target_squadron_id, targetGroupId: session.target_group_id,
            memberIds: session.roster_frozen || session.target_group_id || session.task_size ? memberIds : undefined, excludeId: id });
          if (conflicts.length) throw new ConflictException(`调整后参训人员在相同集合时间已有场次：${conflicts.map((item) => item.name).join('、')}`);
        }
        await client.query(
          `UPDATE training_sessions SET
             name = CASE WHEN $1::boolean THEN $2 ELSE name END,
             scheduled_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE scheduled_at END,
             location = CASE WHEN $5::boolean THEN $6 ELSE location END,
             ends_at = CASE WHEN $8::boolean THEN $9::timestamptz ELSE ends_at END,
             updated_at = NOW(), revision = revision + 1
           WHERE id = $7`,
          [
            dto.name !== undefined, normalizedName ?? null,
            dto.scheduledTime !== undefined, scheduledAt,
            dto.location !== undefined, dto.location?.trim() || null,
            id,
            timeChanged, range?.endsAt ?? null,
          ],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'attendance.session.update', 'training_session', $2, $3::jsonb)`,
          [actor.id, id, JSON.stringify({
            changedFields: Object.keys(dto), name: normalizedName ?? undefined,
            scheduledTime: dto.scheduledTime, endTime: dto.endTime, location: dto.location?.trim(),
          })],
        );
      });
      return { message: '场次信息已更新' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('该日期已经存在同名的有效场次');
      }
      throw error;
    }
  }

  @Post('sessions/:id/audience-preview')
  @RequireCapabilities('attendance.manage')
  async previewAudienceChange(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewAudienceChangeDto) {
    if (dto.targetSquadronId === undefined && dto.targetGroupId === undefined) throw new BadRequestException('请选择训练人员范围');
    const targetSquadronId = dto.targetSquadronId ?? null;
    return this.db.transaction(async (client) => {
      await this.lockSessionSemester(client, id);
      await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
      const plan = await inspectTrainingAudienceChange(client, id, targetSquadronId, dto.targetGroupId ?? null, dto.participantIds);
      await this.assertRosterScope(actor,plan.source.semester_id,plan.proposedIds,client);
      return plan.preview;
    });
  }

  @Patch('sessions/:id/audience')
  @RequireCapabilities('attendance.manage')
  async updateAudience(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyAudienceChangeDto,
  ) {
    if (dto.targetSquadronId === undefined && dto.targetGroupId === undefined) throw new BadRequestException('请选择训练人员范围');
    const targetSquadronId = dto.targetSquadronId ?? null;
    try {
      return await this.db.transaction(async (client) => {
        await this.lockSessionSemester(client, id);
        await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
        const plan = await inspectTrainingAudienceChange(client, id, targetSquadronId, dto.targetGroupId ?? null, dto.participantIds);
        await this.assertRosterScope(actor,plan.source.semester_id,plan.proposedIds,client);
        if (plan.impactRevision !== dto.impactRevision) {
          throw new ConflictException('训练或请假记录已变化，请重新预览人员范围');
        }
        return applyTrainingAudienceChange(client, this.policies, actor.id, plan, dto.resolution, dto.transferSessionId);
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('人员范围与现有训练或请假记录冲突，请重新预览');
      }
      throw error;
    }
  }

  @Post('sessions/:id/cancel')
  @RequireCapabilities('attendance.manage')
  async cancelSession(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: CancelSessionDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 2) throw new BadRequestException('请填写取消原因');
    const result = await this.db.transaction(async (client) => {
      await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
      const snapshot = await sessionDeletionSnapshot(client, id);
      if (snapshot.session.status === 'CANCELLED') throw new BadRequestException('该场次已经取消');
      await refundSessionScores(client, actor.id, snapshot, 'session_cancellation');
      const leaves = await client.query(`UPDATE leave_requests SET status = 'CANCELLED',
        review_note = CONCAT_WS(E'\n', NULLIF(review_note, ''), $2::text), updated_at = NOW()
        WHERE id = ANY($1::uuid[]) AND status IN ('PENDING', 'APPROVED')`,
      [snapshot.leaveIds, '训练场次取消：' + reason]);
      await client.query(`UPDATE leave_cancellation_requests SET status = 'CANCELLED',
        review_note = $2, reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
        WHERE id = ANY($1::uuid[]) AND status = 'PENDING'`, [snapshot.cancellationIds, '训练场次取消：' + reason, actor.id]);
      await client.query(`UPDATE attendance_records SET score_points = 0, score_event_id = NULL,
        updated_at = NOW() WHERE session_id = $1`, [id]);
      await client.query(`UPDATE training_sessions SET status = 'CANCELLED', cancellation_reason = $2,
        cancelled_at = NOW(), cancelled_by = $3, updated_at = NOW(), revision = revision + 1 WHERE id = $1`, [id, reason, actor.id]);
      await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
        VALUES ($1, 'attendance.session.cancel', 'training_session', $2, $3::jsonb)`,
      [actor.id, id, JSON.stringify({ reason, cancelledLeaves: leaves.rowCount, ...snapshot.preview })]);
      return { cancelledLeaves: leaves.rowCount, sessionType: snapshot.session.session_type };
    });
    return {
      cancelledLeaves: result.cancelledLeaves,
      message: result.sessionType === 'TASK' ? '任务已取消并移入取消场次存档，相关待入账加减分已清除'
        : '场次已取消并移入取消场次存档，相关预扣分已清除、已扣分已返还，历史记录已保留',
    };
  }

  @Get('sessions/:id/deletion-preview')
  @RequireCapabilities('attendance.manage')
  async deletionPreview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.transaction(async (client) => {
      await new OrganizationAccessService(this.db).assertSessionScope(user,'attendance.manage',id,client);
      const preview = (await sessionDeletionSnapshot(client, id)).preview;
      if (user.role === 'admin') return preview;
      const { pendingDeduction, pendingReward, leaveRefundPoints, attendanceRefundPoints, ...visible } = preview;
      return visible;
    });
  }

  @Delete('sessions/:id')
  @RequireCapabilities('attendance.manage')
  async deleteSession(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeleteSessionDto,
  ) {
    return this.db.transaction(async (client) => {
      await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
      const snapshot = await sessionDeletionSnapshot(client, id);
      const isTask = snapshot.session.session_type === 'TASK';
      if (dto.confirmation !== (isTask ? '删除任务' : '删除训练')) {
        throw new BadRequestException('确认内容与所选场次类型不符');
      }
      if (snapshot.preview.revision !== dto.revision) {
        throw new ConflictException(`${isTask ? '任务' : '训练'}或关联记录已变化，请重新预览并确认删除`);
      }
      const result = await deleteAttendanceSession(client, actor.id, snapshot);
      if (actor.role === 'admin') return result;
      const { leaveRefundPoints, attendanceRefundPoints, message, ...visible } = result;
      return {
        ...visible,
        message: isTask ? message : '训练及关联请假、考勤记录已彻底抹除，相关计分已同步处理',
      };
    });
  }

  @Get('sessions/:id')
  @RequireCapabilities()
  async session(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const sessionResult = await this.db.query<{
      id: string;
      semesterId: string;
      name: string;
      sessionType: 'TRAINING' | 'TASK';
      sessionDate: string;
      trainingPeriod: TrainingPeriod | 'TASK';
      scheduledAt: Date | null;
      location: string | null;
      status: string;
      semesterStatus: string;
      finalizedAt: string | null;
      automaticCloseAt: Date | null;
      automaticSealAt: Date | null;
      revision: number;
      leaveCount: number;
      recordedCount: number;
      cancellationReason: string | null;
      cancelledAt: Date | null;
      cancelledByName: string | null;
      targetSquadronId: string | null;
      targetSquadronName: string | null;
      targetGroupId: string | null;
      targetGroupName: string | null;
      participantIds: string[];
      taskSize: TaskSize | null;
      taskRule: TaskRule | null;
      taskNotes: string;
    }>(
      `SELECT ts.id, ts.semester_id AS "semesterId", ts.name, ts.session_type AS "sessionType",
              TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS "sessionDate",
              ts.training_period AS "trainingPeriod", ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",
              ts.location, ts.status, ts.task_size AS "taskSize", ts.task_rule_snapshot AS "taskRule", ts.task_notes AS "taskNotes",
              ts.target_squadron_id AS "targetSquadronId",
              sq.name AS "targetSquadronName", ts.target_group_id AS "targetGroupId", ts.target_group_name AS "targetGroupName",
              ARRAY(SELECT tp.user_id FROM training_session_participants tp WHERE tp.session_id = ts.id ORDER BY tp.user_id) AS "participantIds",
              s.name AS "semesterName", s.status AS "semesterStatus", ts.finalized_at AS "finalizedAt", ts.revision,
              CASE WHEN ts.session_type='TRAINING' AND s.status IN ('ACTIVE','REVIEW') AND ts.finalized_at IS NULL
                 AND ${automaticallyClosable} THEN ${automaticCloseAt} END AS "automaticCloseAt",
              CASE WHEN ts.session_type='TRAINING' AND s.status IN ('ACTIVE','REVIEW') AND ts.finalized_at IS NULL
                 AND ${automaticallySealable} THEN ${automaticSealAt} END AS "automaticSealAt",
              (SELECT COUNT(*)::int FROM leave_requests lr WHERE
                (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND ts.session_type = 'TRAINING' AND lr.semester_id = ts.semester_id
                 AND lr.training_date = ts.session_date AND ${trainingAudienceSql('ts', 'lr.user_id')}))) AS "leaveCount",
              (SELECT COUNT(*)::int FROM attendance_records ar WHERE ar.session_id = ts.id) AS "recordedCount",
              ts.cancellation_reason AS "cancellationReason", ts.cancelled_at AS "cancelledAt",
              canceller.display_name AS "cancelledByName"
       FROM training_sessions ts
       JOIN semesters s ON s.id = ts.semester_id
       ${automationSettingsJoin}
       LEFT JOIN squadrons sq ON sq.id = ts.target_squadron_id
       LEFT JOIN users canceller ON canceller.id = ts.cancelled_by
       WHERE ts.id = $1`,
      [id],
    );
    const session = sessionResult.rows[0];
    if (!session) throw new NotFoundException('训练场次不存在');
    const access = new OrganizationAccessService(this.db);
    const scope = await this.memberScope(user, this.readCapability(user), session.semesterId);
    if (scope) {
      const visible = (await this.db.query(`SELECT 1 FROM training_sessions ts
        JOIN semester_memberships sm ON sm.semester_id=ts.semester_id
        WHERE ts.id=$1 AND sm.user_id=ANY($2::uuid[])
          AND (${trainingAudienceSql('ts','sm.user_id')} OR EXISTS(SELECT 1 FROM attendance_records ar WHERE ar.session_id=ts.id AND ar.user_id=sm.user_id)) LIMIT 1`,[id,scope])).rows[0];
      if (!visible) throw new ForbiddenException('该场次不在当前职务可查看的范围内。');
      session.participantIds = session.participantIds.filter(memberId => scope.includes(memberId));
      const counts = (await this.db.query<{ recorded_count:number; leave_count:number }>(`SELECT
        (SELECT COUNT(*)::int FROM attendance_records WHERE session_id=$1 AND user_id=ANY($2::uuid[])) AS recorded_count,
        (SELECT COUNT(*)::int FROM leave_requests lr JOIN training_sessions ts ON ts.id=$1
          WHERE lr.user_id=ANY($2::uuid[]) AND (lr.training_session_id=ts.id OR (lr.training_session_id IS NULL AND ts.session_type='TRAINING'
            AND lr.semester_id=ts.semester_id AND lr.training_date=ts.session_date AND ${trainingAudienceSql('ts','lr.user_id')}))) AS leave_count`,[id,scope])).rows[0];
      session.recordedCount = counts.recorded_count; session.leaveCount = counts.leave_count;
    }

    if (session.status === 'CANCELLED') {
      return {
        session,
        members: [],
        options: (session.taskSize ? TASK_ATTENDANCE_STATUSES : attendanceStatuses).map((value) => ({ value, label: session.taskSize && value === 'PRESENT' ? '正常出任务' : session.taskSize && value === 'ABSENT' ? '任务缺勤' : attendanceLabels[value] })),
      };
    }

    const members = await this.db.query<{
      id: string;
      username: string;
      displayName: string;
      memberType: MemberType;
      gradeLabel: string | null;
      orgUnit: string | null;
      attendanceStatus: AttendanceStatus | null;
      notes: string | null;
      scorePoints: number | null;
      hasApprovedLeave: boolean;
    }>(
      `SELECT u.id, u.username, u.display_name AS "displayName",
              COALESCE(sm.member_type, u.member_type) AS "memberType",
              COALESCE(sm.grade_label, u.grade_label) AS "gradeLabel",
              COALESCE(sm.org_unit, u.org_unit) AS "orgUnit",
              ar.status AS "attendanceStatus", ar.notes, ar.score_points::float8 AS "scorePoints",
              EXISTS (
                SELECT 1 FROM leave_requests lr
                WHERE lr.user_id = u.id AND lr.status = 'APPROVED'
                  AND (lr.training_session_id = $1 OR (lr.training_session_id IS NULL AND ts.session_type = 'TRAINING' AND lr.training_date = $2::date AND lr.semester_id = $3))
              ) AS "hasApprovedLeave"
       FROM users u
       LEFT JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $3
       JOIN training_sessions ts ON ts.id = $1
       LEFT JOIN attendance_records ar ON ar.user_id = u.id AND ar.session_id = $1
       WHERE ((ts.finalized_at IS NOT NULL AND ar.id IS NOT NULL)
           OR (ts.finalized_at IS NULL AND ${openTrainingRosterSql('ts', 'u', 'sm', 'ar.id IS NOT NULL')})
         ) AND ($4::uuid[] IS NULL OR u.id=ANY($4::uuid[]))
       ORDER BY u.grade_label DESC NULLS LAST, u.org_unit, u.username`,
      [id, session.sessionDate, session.semesterId,scope],
    );
    const recordCapability = this.recordCapability(user);
    const manageScope = recordCapability && !session.finalizedAt && ['ACTIVE', 'REVIEW'].includes(session.semesterStatus)
      ? await this.memberScope(user, recordCapability, session.semesterId) : [];
    const editableMemberIds = manageScope === null ? null : new Set(manageScope);
    const scoreScope = user.role === 'admin' ? null : user.capabilities.includes('score.read.managed')
      ? await access.managedUserIds(user,'score.read.managed',session.semesterId) : [];
    let canManageEntireAudience = false;
    if (user.capabilities.includes('attendance.manage')) {
      try { await access.assertSessionScope(user,'attendance.manage',id); canManageEntireAudience = true; }
      catch (error) { if (!(error instanceof ForbiddenException)) throw error; }
    }
    return {
      session: { ...session,canManageEntireAudience,memberScopeLimited:scope !== null },
      members: members.rows.map((member) => ({
        ...member,
        canEditAttendance: editableMemberIds === null || editableMemberIds.has(member.id),
        scorePoints: scoreScope === null || scoreScope.includes(member.id) ? member.scorePoints : undefined,
        attendanceStatus:
          member.attendanceStatus ?? (member.hasApprovedLeave ? 'LEAVE_APPROVED' : 'PRESENT'),
      })),
      options: (session.taskSize ? [...TASK_ATTENDANCE_STATUSES, ...(members.rows.some(member=>member.hasApprovedLeave) ? ['LEAVE_APPROVED' as const] : [])] : attendanceStatuses).map((value) => ({ value, label: session.taskSize && value === 'PRESENT' ? '正常出任务' : session.taskSize && value === 'ABSENT' ? '任务缺勤' : attendanceLabels[value] })),
    };
  }

  @Put('sessions/:id/records')
  @RequireCapabilities()
  async save(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: SaveAttendanceDto,
  ) {
    const capability = this.recordCapability(actor);
    if (!capability) throw new ForbiddenException('当前职务没有登记考勤的权限。');
    if (capability === SQUAD_ATTENDANCE_RECORDS && (dto.closeSession || dto.finalizeSession)) {
      throw new ForbiddenException('关闭和封账场次需要整场考勤管理权限。');
    }
    const memberIds = this.validateRecords(dto.records);
    await this.db.transaction(async (client) => {
      if (capability === SQUAD_ATTENDANCE_RECORDS) {
        await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
      }
      await this.lockSessionSemester(client, id);
      const session = (await client.query<{
        semester_id: string; session_date: string; name: string; session_type: 'TRAINING' | 'TASK';
        training_period: TrainingPeriod; leave_rule_snapshot: TrainingLeaveRule | null;
        status: string; finalized_at: string | null; semester_status: string; revision: number;
        target_squadron_id: string | null;
        task_size: TaskSize | null; task_rule_snapshot: TaskRule | null;
      }>(`SELECT ts.*, s.status AS semester_status FROM training_sessions ts
        JOIN semesters s ON s.id = ts.semester_id WHERE ts.id = $1 FOR UPDATE OF ts, s`, [id])).rows[0];
      if (!session) throw new NotFoundException('训练场次不存在');
      await this.assertRosterScope(actor, session.semester_id, memberIds, client, capability);
      if (dto.closeSession || dto.finalizeSession) await new OrganizationAccessService(this.db).assertSessionScope(actor,'attendance.manage',id,client);
      if (!['ACTIVE', 'REVIEW'].includes(session.semester_status)) throw new BadRequestException('当前学期不允许修改考勤');
      if (session.finalized_at) throw new BadRequestException('该场次已经封账，不能再修改相关记录');
      if (session.status === 'CANCELLED') throw new BadRequestException('该场次已经取消，不能登记考勤');
      if (dto.finalizeSession && session.status !== 'CLOSED') throw new BadRequestException('请先保存并关闭场次，再核对封账');
      if (((dto.finalizeSession || capability === SQUAD_ATTENDANCE_RECORDS) && dto.expectedRevision === undefined)
        || (dto.expectedRevision !== undefined && dto.expectedRevision !== session.revision)) {
        throw new ConflictException('考勤或请假记录已变化，请重新加载本场后核对保存');
      }
      const policy = await this.policies.get(session.semester_id, client);
      const { rows: members } = await client.query<{ user_id: string; member_type: MemberType }>(
        `SELECT sm.user_id, sm.member_type FROM semester_memberships sm JOIN users u ON u.id = sm.user_id
         JOIN training_sessions ts ON ts.semester_id = sm.semester_id
         WHERE sm.user_id = ANY($1::uuid[]) AND ts.id = $2
           AND ${openTrainingRosterSql('ts', 'u', 'sm', existingTrainingAttendanceSql('ts', 'u.id'))}`,
        [memberIds, id],
      );
      const memberTypes = new Map(members.map((member) => [member.user_id, member.member_type]));
      for (const input of dto.records) {
        const memberType = memberTypes.get(input.userId.toLowerCase());
        if (!memberType) throw new BadRequestException('考勤名单中存在不属于本场范围的队员');
        const leave = (await client.query<{
          leave_type: string; leave_rule_snapshot: TrainingLeaveRule | null;
        }>(`SELECT leave_type, leave_rule_snapshot FROM leave_requests WHERE user_id = $1 AND status = 'APPROVED'
          AND (training_session_id = $2 OR (training_session_id IS NULL AND $5::text = 'TRAINING' AND semester_id = $3 AND training_date = $4::date))`,
        [input.userId, id, session.semester_id, session.session_date, session.session_type])).rows[0];
        if (input.status === 'LEAVE_APPROVED' && !leave) throw new BadRequestException('没有已批准的请假，请选择事假或病假进行人工登记');
        if (session.session_type === 'TASK' && ['LEAVE_PERSONAL', 'LEAVE_SICK'].includes(input.status)) {
          throw new BadRequestException('任务场次不支持训练请假选项');
        }
        const old = (await client.query<ExistingAttendanceRow>(
          'SELECT id, status, notes, score_event_id FROM attendance_records WHERE session_id = $1 AND user_id = $2 FOR UPDATE',
          [id, input.userId])).rows[0];
        const notes = input.notes?.trim() || null;
        if (old?.status === input.status) {
          if (old.notes !== notes) await client.query('UPDATE attendance_records SET notes = $2, recorded_by = $3, updated_at = NOW() WHERE id = $1', [old.id, notes, actor.id]);
          continue;
        }
        let points = policyAttendancePoints(policy.config, memberType, input.status);
        let version = policy.version;
        if (session.task_size) {
          if (!session.task_rule_snapshot) throw new BadRequestException('任务计分规则缺失，请联系管理员');
          points = input.status === 'LEAVE_APPROVED' && leave ? snapshotLeavePoints(leave.leave_rule_snapshot!,memberType,leave.leave_type) : taskAttendancePoints(session.task_rule_snapshot, input.status);
          version = session.task_rule_snapshot.version;
        }
        if (['LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'].includes(input.status)) {
          const rule = (input.status === 'LEAVE_APPROVED' ? leave?.leave_rule_snapshot : null)
            ?? session.leave_rule_snapshot ?? trainingLeaveRule(policy.config, policy.version, session.training_period);
          points = snapshotLeavePoints(rule, memberType,
            input.status === 'LEAVE_APPROVED' ? leave!.leave_type : input.status === 'LEAVE_SICK' ? 'SICK' : 'PERSONAL');
          version = rule.version;
        }
        if (points < 0) await assertNoManualIncident(client, session.semester_id, input.userId, session.session_date, session.session_type);
        await client.query(`INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by, score_points, policy_version, notified_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $3::varchar <> 'PRESENT' OR $6::numeric <> 0 THEN NOW() ELSE NULL END)
          ON CONFLICT (session_id, user_id) DO UPDATE SET status = EXCLUDED.status, notes = EXCLUDED.notes,
            recorded_by = EXCLUDED.recorded_by, updated_at = NOW(), score_event_id = NULL,
            score_points = EXCLUDED.score_points, policy_version = EXCLUDED.policy_version, notified_at = NOW()`,
        [id, input.userId, input.status, notes, actor.id, points, version]);
      }
      if (dto.closeSession) await client.query("UPDATE training_sessions SET status = 'CLOSED', closed_at = COALESCE(closed_at, NOW()), updated_at = NOW(), revision = revision + 1 WHERE id = $1", [id]);
      if (dto.finalizeSession) await settleSession(client, id, actor.id);
      await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
        VALUES ($1, $2, 'training_session', $3, $4::jsonb)`,
      [actor.id, dto.finalizeSession ? 'attendance.session.finalize' : 'attendance.batch_save', id,
        JSON.stringify({ recordCount: dto.records.length, closed: dto.closeSession ?? false, finalized: dto.finalizeSession ?? false })]);
    });
    return { message: dto.finalizeSession ? '场次已封账，加减分已正式入账，相关记录已锁定' : '考勤已保存，待入账加减分已更新，将在场次封账后正式计分' };
  }

  private validateRecords(records: AttendanceItemInput[]) {
    if (!Array.isArray(records) || records.length === 0) {
      throw new BadRequestException('考勤名单不能为空');
    }
    const userIds = new Set<string>();
    for (const record of records) {
      if (!isUUID(record?.userId, 'all') || !attendanceStatuses.includes(record.status) || (record.notes !== undefined && (typeof record.notes !== 'string' || record.notes.length > 300))) {
        throw new BadRequestException('考勤记录格式不正确');
      }
      const userId = record.userId.toLowerCase();
      if (userIds.has(userId)) throw new BadRequestException('同一队员不能重复登记');
      userIds.add(userId);
    }
    return [...userIds];
  }

  private async activeSemester() {
    const result = await this.db.query<ActiveSemesterRow>(
      `SELECT id, name, TO_CHAR(starts_on, 'YYYY-MM-DD') AS "startsOn",
              TO_CHAR(ends_on, 'YYYY-MM-DD') AS "endsOn"
       FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1`,
    );
    return result.rows[0] ?? null;
  }

  private async requireActiveSemester() {
    const semester = await this.activeSemester();
    if (!semester) throw new BadRequestException('当前学期未开放批量新建场次');
    return semester;
  }

  private batchDates(dto: BatchCreateSessionsDto, semester: ActiveSemesterRow) {
    if (!validTrainingDate(dto.startDate) || !validTrainingDate(dto.endDate)) throw new BadRequestException('排期日期无效');
    if (dto.name.trim().length < 2) throw new BadRequestException('场次名称至少需要 2 个字符');
    if (dto.startDate > dto.endDate) throw new BadRequestException('结束日期不能早于开始日期');
    if (dto.startDate < semester.startsOn || dto.endDate > semester.endsOn) {
      throw new BadRequestException(`批量排期必须位于当前学期 ${semester.startsOn} 至 ${semester.endsOn} 内`);
    }
    if (dto.scheduledTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dto.scheduledTime)) {
      throw new BadRequestException('集合时间格式不正确');
    }
    if (new Set(dto.weekdays).size !== dto.weekdays.length) {
      throw new BadRequestException('星期选项不能重复');
    }
    const spanDays = Math.floor(
      (Date.parse(`${dto.endDate}T00:00:00Z`) - Date.parse(`${dto.startDate}T00:00:00Z`)) / 86_400_000,
    ) + 1;
    if (!Number.isFinite(spanDays) || spanDays > 200) {
      throw new BadRequestException('一次批量排期的日期范围不能超过 200 天');
    }
    const dates = isoDatesMatchingWeekdays(dto.startDate, dto.endDate, dto.weekdays);
    if (!dates.length) throw new BadRequestException('所选日期范围内没有匹配的星期');
    if (dates.length > 80) throw new BadRequestException('一次最多创建 80 个训练场次');
    return dates;
  }

  private weekdayPlans(dto: BatchCreateSessionsDto, defaults: TrainingDefaults) {
    if (dto.weekdayPlans !== undefined) {
      if (!Array.isArray(dto.weekdayPlans) || dto.weekdayPlans.some((plan) => !dto.weekdays.includes(plan.weekday))) {
        throw new BadRequestException('训练安排包含未选择的星期');
      }
      for (const weekday of dto.weekdays) {
        const plans = dto.weekdayPlans.filter((plan) => plan.weekday === weekday);
        if (!plans.length || plans.filter((plan) => plan.trainingPeriod !== 'SPECIAL').length > 1) {
          throw new BadRequestException('每个训练日至少安排一场，小训练和大训练只能二选一，可同时安排多场特殊训练');
        }
        const specialTimes = plans.filter((plan) => plan.trainingPeriod === 'SPECIAL').map((plan) => plan.scheduledTime);
        if (new Set(specialTimes).size !== specialTimes.length) throw new BadRequestException('同一天的特殊训练集合时间不能重复');
      }
      return dto.weekdayPlans.map(plan => ({ ...plan,
        endTime: sessionTimeRange(dto.startDate, plan.scheduledTime, plan.endTime, true).endTime! }));
    }
    return dto.weekdays.map((weekday) => {
      const scheduledTime = dto.scheduledTime || (weekday === 0 ? defaults.largeTime : defaults.smallTime);
      return { weekday, trainingPeriod: (weekday === 0 ? 'WEEKEND' : 'WEEKDAY') as TrainingPeriod, scheduledTime,
        endTime: sessionTimeRange(dto.startDate, scheduledTime, dto.endTime, true).endTime! };
    });
  }

  private async lockSessionSemester(runner: Pick<DatabaseService, 'query'>, id: string) {
    await runner.query(
      `SELECT s.id FROM semesters s JOIN training_sessions ts ON ts.semester_id = s.id
       WHERE ts.id = $1 FOR UPDATE OF s`, [id],
    );
  }

  private async assertActiveSquadron(runner: Pick<DatabaseService, 'query'>, targetSquadronId?: string | null) {
    if (!targetSquadronId) return;
    const target = await runner.query(`SELECT 1 FROM squadrons WHERE id = $1 AND status = 'ACTIVE'`, [targetSquadronId]);
    if (!target.rowCount) throw new BadRequestException('所选中队不存在或已归档，请重新选择发布对象');
  }

  private async assertCompatibleLeaves(runner: Pick<DatabaseService, 'query'>, semesterId: string, date: string,
    period: TrainingPeriod, targetSquadronId?: string | null) {
    if (period === 'SPECIAL') return;
    const conflict = await runner.query(`SELECT 1 FROM leave_requests lr
      WHERE lr.training_session_id IS NULL AND lr.semester_id = $1 AND lr.training_date = $2::date
        AND lr.status = 'APPROVED' AND lr.training_period <> $3
        AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM squadron_memberships sqm
          WHERE sqm.user_id = lr.user_id AND sqm.squadron_id = $4
            AND sqm.joined_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'
            AND (sqm.ended_at IS NULL OR sqm.ended_at >= $2::date::timestamp AT TIME ZONE 'Asia/Shanghai')))
      LIMIT 1`, [semesterId, date, period, targetSquadronId ?? null]);
    if (conflict.rowCount) throw new ConflictException(`${date} 已有按其他训练类型批准的请假，请先核对或办理销假后再发布`);
  }

  private async batchItems(dto: BatchCreateSessionsDto, semesterId: string, dates: string[], plans: WeekdayPlanDto[], runner: Pick<DatabaseService, 'query'>, memberIds?: string[]) {
    const regular = await this.existingTrainingDates(semesterId, dates, dto.targetSquadronId, runner);
    const special = dto.targetGroupId ? { rows: [] } : await runner.query<{ date: string; time: string; name: string }>(`SELECT TO_CHAR(session_date, 'YYYY-MM-DD') AS date,
      TO_CHAR(scheduled_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS time, name FROM training_sessions
      WHERE semester_id = $1 AND session_date = ANY($2::date[]) AND training_period = 'SPECIAL' AND target_group_id IS NULL
        AND status <> 'CANCELLED' AND name = $3
        AND ($4::uuid IS NULL OR target_squadron_id IS NULL OR target_squadron_id = $4)`,
      [semesterId, dates, dto.name.trim(), dto.targetSquadronId ?? null]);
    const items = dates.flatMap((sessionDate) => plans.filter((plan) => plan.weekday === dayOfWeekForIsoDate(sessionDate)).map((plan) => {
      const existingNames = plan.trainingPeriod === 'SPECIAL'
        ? special.rows.filter((row) => row.date === sessionDate && row.time === plan.scheduledTime).map((row) => row.name)
        : regular.get(sessionDate) ?? [];
      return { sessionDate, dayOfWeek: plan.weekday, trainingPeriod: plan.trainingPeriod, scheduledTime: plan.scheduledTime, endTime: plan.endTime,
        conflict: existingNames.length > 0, existingNames };
    }));
    if (items.length > 80) throw new BadRequestException('一次最多安排 80 个训练场次，请缩短日期范围或减少特殊训练');
    const selectionKey = (item: {sessionDate:string;trainingPeriod:string;scheduledTime:string}) => [item.sessionDate,item.trainingPeriod,item.scheduledTime].join('|');
    const selections = new Map((dto.rosterSelections ?? []).map(item=>[selectionKey(item),item.participantIds]));
    if (selections.size !== (dto.rosterSelections?.length ?? 0) || [...selections.keys()].some(key=>!items.some(item=>selectionKey(item)===key))) throw new BadRequestException('名单选择与当前排期不匹配或存在重复，请重新预览');
    const allocated: Array<typeof items[number] & { priority: Awaited<ReturnType<typeof inspectSessionPriority>> }> = [];
    for (const item of items) {
      const priority = await inspectSessionPriority(runner,{ semesterId,sessionDate:item.sessionDate,
        scheduledAt:item.sessionDate+'T'+item.scheduledTime+':00+08:00',endsAt:sessionTimeRange(item.sessionDate,item.scheduledTime,item.endTime,true).endsAt,sessionType:'TRAINING',
        targetSquadronId:dto.targetSquadronId ?? null,targetGroupId:dto.targetGroupId ?? null,
        participantIds:selections.get(selectionKey(item)),defaultMemberIds:memberIds });
      const sameBatch = allocated.find(previous=>!previous.conflict && previous.sessionDate===item.sessionDate && previous.scheduledTime===item.scheduledTime
        && previous.priority.participantIds.some(id=>priority.participantIds.includes(id)));
      if (sameBatch) item.existingNames.push('本批次同一集合时间已有场次');
      if (dto.targetGroupId) {
        const duplicate=await runner.query<{name:string}>(`SELECT name FROM training_sessions WHERE target_group_id=$1
          AND scheduled_at=$2::timestamptz AND status<>'CANCELLED'`,[dto.targetGroupId,item.sessionDate+'T'+item.scheduledTime+':00+08:00']);
        item.existingNames.push(...duplicate.rows.map(row=>row.name));
      }
      allocated.push({...item,conflict:item.existingNames.length>0 || priority.preview.conflict,priority});
    }
    return allocated;
  }

  private batchPriorityRevision(items: Array<{sessionDate:string;trainingPeriod:string;scheduledTime:string;endTime?:string;existingNames:string[];priority:{revision:string}}>) {
    return createHash('sha256').update(JSON.stringify(items.map(item=>[item.sessionDate,item.trainingPeriod,item.scheduledTime,item.endTime,item.existingNames,item.priority.revision]))).digest('hex');
  }

  private async existingTrainingDates(semesterId: string, dates: string[], targetSquadronId?: string | null,
    runner: Pick<DatabaseService, 'query'> = this.db) {
    const result = await runner.query<{ sessionDate: string; names: string[] }>(
      `SELECT TO_CHAR(session_date, 'YYYY-MM-DD') AS "sessionDate",
              ARRAY_AGG(name ORDER BY name) AS names
       FROM training_sessions
       WHERE semester_id = $1 AND session_type = 'TRAINING'
         AND status <> 'CANCELLED' AND training_period IN ('WEEKDAY', 'WEEKEND') AND session_date = ANY($2::date[])
         AND ($3::uuid IS NULL OR target_squadron_id IS NULL OR target_squadron_id = $3)
       GROUP BY session_date`,
      [semesterId, dates, targetSquadronId ?? null],
    );
    return new Map(result.rows.map((item) => [item.sessionDate, item.names]));
  }
}
