import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { IsDateString, IsOptional, IsUUID, Matches } from 'class-validator';
import { AppAuthGuard } from './auth';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';

class CalendarQuery {
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) from!: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) to!: string;
  @IsOptional() @IsUUID() semesterId?: string;
}

@Controller('calendar')
@UseGuards(AppAuthGuard)
@RequireCapabilities('attendance.manage', 'attendance.read.managed')
export class CalendarController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list(@Query() query: CalendarQuery) {
    const days = (Date.parse(query.to) - Date.parse(query.from)) / 86400000;
    if (days < 0 || days > 61) throw new BadRequestException('日程查询的日期范围须在 1 至 62 天内');
    const semesters = (await this.db.query(`SELECT id,name,status,is_active AS "isActive",
      TO_CHAR(starts_on,'YYYY-MM-DD') AS "startsOn",TO_CHAR(ends_on,'YYYY-MM-DD') AS "endsOn"
      FROM semesters ORDER BY starts_on DESC,id`)).rows;
    const sessions = (await this.db.query(`SELECT ts.id,ts.name,ts.session_type AS "sessionType",
      TO_CHAR(ts.session_date,'YYYY-MM-DD') AS "sessionDate",ts.scheduled_at AS "scheduledAt", ts.ends_at AS "endsAt",
      ts.training_period AS "trainingPeriod",ts.task_size AS "taskSize",ts.task_notes AS "taskNotes",
      ts.location,ts.status,ts.finalized_at AS "finalizedAt",ts.semester_id AS "semesterId",
      s.name AS "semesterName",s.is_active AS "isCurrentSemester",ts.target_squadron_id AS "targetSquadronId",
      sq.name AS "targetSquadronName",ts.target_group_id AS "targetGroupId",ts.target_group_name AS "targetGroupName",ts.target_member_category AS "targetMemberCategory",
      creator.display_name AS "createdByName"
      FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
      LEFT JOIN squadrons sq ON sq.id=ts.target_squadron_id LEFT JOIN users creator ON creator.id=ts.created_by
      WHERE ts.session_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR ts.semester_id=$3)
      ORDER BY ts.session_date,ts.scheduled_at NULLS LAST,ts.id`, [query.from, query.to, query.semesterId ?? null])).rows;
    return { semesters, activeSemester: semesters.find(semester => semester.isActive) ?? null, sessions };
  }
}
