import { Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser } from './auth';
import { DatabaseService } from './database.service';
import { canReadTrainingSchedule } from './system-access';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import type { AuthUser } from './types';

// Match attendance's published roster, including frozen competition/task participants.
const roster = `${outsideDeparturePeriodSql('ts', 'u.id', true)} AND ((${frozenTrainingRosterSql('ts')} AND ${trainingAudienceSql('ts', 'u.id')}) OR
  (NOT ${frozenTrainingRosterSql('ts')} AND u.is_active=TRUE AND sm.is_active=TRUE
    AND sm.member_type IN ('reserve_first','reserve_second','formal')
    AND (u.joined_on IS NULL OR u.joined_on<=ts.session_date) AND (u.left_on IS NULL OR u.left_on>=ts.session_date)
    AND (${trainingAudienceSql('ts', 'u.id')} OR EXISTS(SELECT 1 FROM attendance_records ar WHERE ar.session_id=ts.id AND ar.user_id=u.id))))`;
const upcoming = `s.is_active=TRUE AND ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL
  AND ts.session_date >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date
  AND ts.session_date BETWEEN s.starts_on AND s.ends_on`;

interface ScheduleRow {
  id: string; sessionType: string; isParticipant: boolean; hasMembership: boolean;
  semesterStatus: string; myLeaveId: string | null; myLeaveStatus: string | null;
}

@Controller('training-schedule')
@UseGuards(AppAuthGuard)
export class TrainingScheduleController {
  constructor(private readonly db: DatabaseService) {}

  private assertAccess(user: AuthUser) {
    if (!canReadTrainingSchedule(user)) throw new ForbiddenException('此排期页向无训练发布权限的队员和平台开发者开放');
  }

  private async sessions(user: AuthUser, id: string | null = null) {
    // Materialize each roster before counting so list and detail query plans use the same members.
    const rows = (await this.db.query<ScheduleRow>(`WITH schedule_roster AS MATERIALIZED (
      SELECT ts.id AS session_id,u.id AS user_id FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
      JOIN users u ON TRUE LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=ts.semester_id
      WHERE ${upcoming} AND ($2::uuid IS NULL OR ts.id=$2) AND (${roster})
    ) SELECT ts.id,ts.name,ts.session_type AS "sessionType",
      TO_CHAR(ts.session_date,'YYYY-MM-DD') AS "sessionDate",ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",
      ts.training_period AS "trainingPeriod",ts.task_size AS "taskSize",ts.location,ts.status,
      ts.target_squadron_id AS "targetSquadronId",sq.name AS "targetSquadronName",
      ts.target_group_id AS "targetGroupId",ts.target_group_name AS "targetGroupName",
      s.status AS "semesterStatus",creator.display_name AS "createdByName",
      (SELECT COUNT(*)::int FROM schedule_roster roster_member WHERE roster_member.session_id=ts.id) AS "participantCount",
      EXISTS(SELECT 1 FROM schedule_roster roster_member WHERE roster_member.session_id=ts.id AND roster_member.user_id=$1) AS "isParticipant",
      EXISTS(SELECT 1 FROM semester_memberships mine WHERE mine.user_id=$1 AND mine.semester_id=ts.semester_id
        AND mine.is_active=TRUE) AS "hasMembership",
      own_leave.id AS "myLeaveId",own_leave.status AS "myLeaveStatus"
      FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
      LEFT JOIN squadrons sq ON sq.id=ts.target_squadron_id LEFT JOIN users creator ON creator.id=ts.created_by
      LEFT JOIN LATERAL(SELECT lr.id,lr.status FROM leave_requests lr
        WHERE lr.user_id=$1 AND lr.status<>'CANCELLED'
          AND (lr.training_session_id=ts.id OR (lr.training_session_id IS NULL AND ts.session_type='TRAINING'
            AND lr.semester_id=ts.semester_id AND lr.training_date=ts.session_date))
        ORDER BY lr.created_at DESC,lr.id LIMIT 1) own_leave ON TRUE
      WHERE ${upcoming} AND ($2::uuid IS NULL OR ts.id=$2)
      ORDER BY ts.session_date,ts.scheduled_at NULLS LAST,ts.id`, [user.id, id])).rows;
    return rows.map(({ hasMembership, semesterStatus, ...item }) => {
      const leaveUnavailableReason = item.sessionType !== 'TRAINING' ? '任务暂不支持在线请假，请联系任务负责人'
        : !item.isParticipant ? '你不在本场参训名单中'
        : !hasMembership ? '你在本学期没有有效的队员身份'
        : semesterStatus !== 'ACTIVE' ? '本学期已停止提交新请假'
        : item.myLeaveId ? '本场已有请假记录，请在训练请假页跟进' : null;
      return { ...item, canApplyForLeave: leaveUnavailableReason === null, leaveUnavailableReason };
    });
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    this.assertAccess(user);
    const semester = (await this.db.query('SELECT id,name FROM semesters WHERE is_active=TRUE')).rows[0] ?? null;
    return { semester, sessions: await this.sessions(user) };
  }

  @Get(':id')
  async detail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    this.assertAccess(user);
    const session = (await this.sessions(user, id))[0];
    if (!session) throw new NotFoundException('此场次已结束、取消或不在当前排期中，请刷新排期');
    const participants = (await this.db.query(`SELECT u.id,u.display_name AS "displayName",
      COALESCE(sm.member_type,u.member_type) AS "memberType",(u.id=$1) AS "isMe"
      FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
      JOIN users u ON TRUE LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=ts.semester_id
      WHERE ts.id=$2 AND ${upcoming} AND (${roster}) ORDER BY u.display_name,u.id`, [user.id, id])).rows;
    return { ...session, participants };
  }
}
