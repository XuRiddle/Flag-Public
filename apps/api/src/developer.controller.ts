import { Controller, Get, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser, RequireSystemDeveloper } from './auth';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

@Controller('developer')
@UseGuards(AppAuthGuard)
@RequireSystemDeveloper()
export class DeveloperController {
  constructor(private readonly db: DatabaseService) {}

  @Get('overview')
  async overview(@CurrentUser() user: AuthUser) {
    const [migration, semester, schedule] = await Promise.all([
      this.db.query(`SELECT COUNT(*)::int AS count,MAX(version) AS latest FROM schema_migrations`),
      this.db.query('SELECT name,status FROM semesters WHERE is_active=TRUE'),
      this.db.query(`SELECT COUNT(*)::int AS count FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id
        WHERE s.is_active=TRUE AND ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL
          AND ts.session_date BETWEEN s.starts_on AND s.ends_on
          AND ts.session_date >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date`),
    ]);
    return { title: '平台开发者', systemAccessLevel: user.systemAccessLevel, service: 'flag-guard-api', status: 'ok',
      serverTime: new Date().toISOString(), semester: semester.rows[0] ?? null, migrations: migration.rows[0],
      upcomingSessions: schedule.rows[0].count, capabilityCount: user.capabilities.length };
  }
}
