import { OrganizationAccessService, isGlobalCapability } from './organization-access';
import { Controller, ForbiddenException, Get, Header, NotFoundException, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsUUID } from 'class-validator';
import { AppAuthGuard, CurrentUser } from './auth';
import { ATTENDANCE_ABSENT_STATUSES, ATTENDANCE_LEAVE_STATUSES, ATTENDANCE_PRESENT_STATUSES } from './attendance-statistics';
import { DatabaseService } from './database.service';
import { currentSquadScoringMemberIds, participationScope, scoreReadCapability } from './scoring-access';
import { outsideDeparturePeriodSql } from './member-departure';
import { taskAssignmentReference } from './task-assignment-reference';
import type { AuthUser, MemberType } from './types';

class ParticipationStatisticsQuery {
  @IsOptional() @IsUUID() semesterId?: string;
}

interface SemesterOption {
  id: string;
  name: string;
  isActive: boolean;
}

interface MemberParticipation {
  id: string;
  username: string;
  displayName: string;
  memberType: MemberType;
  orgUnit: string | null;
  trainingRecorded: number;
  trainingAttended: number;
  trainingAbsent: number;
  leaveCount: number;
  taskRecorded: number;
  taskAttended: number;
}

@Controller('participation-statistics')
@UseGuards(AppAuthGuard)
export class ParticipationStatisticsController {
  constructor(private readonly db: DatabaseService) {}

  private async readSemester(actor: AuthUser, semesterId?: string) {
    const scope = participationScope(actor);
    if (!scope) throw new ForbiddenException('当前账号没有查看队员统计的权限');

    const configured = actor.globalCapabilities !== undefined;
    const capability = scoreReadCapability(actor);
    const developerRead = actor.systemAccessLevel==='DEVELOPER' && !actor.capabilities.includes(capability);
    const currentOnly = configured ? !developerRead && !isGlobalCapability(actor,capability) : scope==='squad';
    const { rows: semesters } = await this.db.query<SemesterOption>(
      `SELECT id, name, is_active AS "isActive"
       FROM semesters WHERE status <> 'DRAFT' AND (NOT $1::boolean OR is_active)
       ORDER BY is_active DESC, starts_on DESC, id`,
      [currentOnly],
    );
    const requestedId = semesterId?.toLowerCase();
    const semester = requestedId ? semesters.find((item) => item.id === requestedId) : semesters[0];
    if (requestedId && !semester) throw new NotFoundException('未找到可查看的学期');
    let memberIds: string[] | null = null;
    if (semester && configured && !developerRead) {
      memberIds = await new OrganizationAccessService(this.db).managedUserIds(actor,capability,semester.id);
    } else if (scope==='squad' && semester) {
      memberIds = await currentSquadScoringMemberIds(this.db,actor.id,semester.id);
    }
    return { semesters, semester, memberIds };
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentUser() actor: AuthUser, @Query() query: ParticipationStatisticsQuery) {
    const { semesters, semester, memberIds } = await this.readSemester(actor, query.semesterId);
    if (!semester) return { semesters, semesterId: null, members: [] };

    // Saved attendance already reflects approval and manual review. The roster and
    // request tables would count unrecorded sessions or double-count approved leave.
    const { rows: members } = await this.db.query<MemberParticipation>(
      `WITH totals AS (
        SELECT ar.user_id,
          COUNT(*) FILTER (WHERE ts.session_type = 'TRAINING')::int AS training_recorded,
          COUNT(*) FILTER (WHERE ts.session_type = 'TRAINING' AND ar.status = ANY($2::text[]))::int AS training_attended,
          COUNT(*) FILTER (WHERE ts.session_type = 'TRAINING' AND ar.status = ANY($3::text[]))::int AS training_absent,
          COUNT(*) FILTER (WHERE ar.status = ANY($4::text[]))::int AS leave_count,
          COUNT(*) FILTER (WHERE ts.session_type = 'TASK')::int AS task_recorded,
          COUNT(*) FILTER (WHERE ts.session_type = 'TASK' AND ar.status = ANY($2::text[]))::int AS task_attended
        FROM training_sessions ts
        JOIN attendance_records ar ON ar.session_id = ts.id
        WHERE ts.semester_id = $1 AND ts.status <> 'CANCELLED' AND ts.session_type IN ('TRAINING', 'TASK')
          AND ($5::uuid[] IS NULL OR ar.user_id = ANY($5::uuid[]))
          AND ${outsideDeparturePeriodSql('ts', 'ar.user_id')}
          AND COALESCE(ts.scheduled_at, (ts.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') <= NOW()
        GROUP BY ar.user_id
      ), member_ids AS (
        SELECT user_id FROM semester_memberships WHERE semester_id = $1 AND is_active
        UNION
        SELECT user_id FROM semester_final_results WHERE semester_id = $1
        UNION
        SELECT user_id FROM totals
      )
      SELECT u.id, COALESCE(snapshot.username, u.username) AS username,
        COALESCE(snapshot.display_name, u.display_name) AS "displayName",
        COALESCE(snapshot.member_type, membership.member_type, u.member_type) AS "memberType",
        CASE WHEN snapshot.user_id IS NOT NULL THEN snapshot.org_unit
             WHEN membership.user_id IS NOT NULL THEN membership.org_unit
             ELSE u.org_unit END AS "orgUnit",
        COALESCE(totals.training_recorded, 0) AS "trainingRecorded",
        COALESCE(totals.training_attended, 0) AS "trainingAttended",
        COALESCE(totals.training_absent, 0) AS "trainingAbsent",
        COALESCE(totals.leave_count, 0) AS "leaveCount",
        COALESCE(totals.task_recorded, 0) AS "taskRecorded",
        COALESCE(totals.task_attended, 0) AS "taskAttended"
      FROM member_ids
      JOIN users u ON u.id = member_ids.user_id
      LEFT JOIN totals ON totals.user_id = u.id
      LEFT JOIN semester_memberships membership ON membership.user_id = u.id AND membership.semester_id = $1
      LEFT JOIN semester_final_results snapshot ON snapshot.user_id = u.id AND snapshot.semester_id = $1
      WHERE ($5::uuid[] IS NULL OR u.id = ANY($5::uuid[]))
        AND (totals.user_id IS NOT NULL OR COALESCE(snapshot.role, membership.account_role, u.role) <> 'observer')
      ORDER BY "displayName", username, u.id`,
      [semester.id, ATTENDANCE_PRESENT_STATUSES, ATTENDANCE_ABSENT_STATUSES, ATTENDANCE_LEAVE_STATUSES, memberIds],
    );
    return { semesters, semesterId: semester.id, members };
  }

  @Get('task-assignment')
  @Header('Cache-Control', 'no-store')
  async taskAssignment(@CurrentUser() actor: AuthUser, @Query() query: ParticipationStatisticsQuery) {
    const { semesters, semester, memberIds } = await this.readSemester(actor, query.semesterId);
    if (!semester) return { semesters, semesterId: null, members: [], sessions: [] };
    const report = await taskAssignmentReference(this.db, semester.id, semester.isActive, memberIds);
    return { semesters, semesterId: semester.id, ...report };
  }
}
