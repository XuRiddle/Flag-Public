import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, Patch, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { Equals, IsIn, IsInt, Max, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser, RequireDeveloperCapability } from './auth';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { automaticCloseAt, automaticSealAt, automaticallyClosable, automaticallySealable, automationSettingsJoin, eligibleForAutomation } from './attendance-automation';
import { DatabaseService } from './database.service';
import { databaseInitMode } from './deployment-config';
import { notificationMailConfig } from './notification-policy';
import { isSystemDeveloper } from './system-access';
import type { AuthUser } from './types';

export interface MonitorSettings {
  intervalSeconds: number;
  slowMs: number;
  timeoutMs: number;
  revision: number;
}

export class UpdateMonitorDto {
  @IsInt() @IsIn([0, 30, 60, 300, 900]) intervalSeconds!: number;
  @IsInt() @Min(100) @Max(10000) slowMs!: number;
  @IsInt() @IsIn([3000, 5000, 8000, 10000, 15000]) timeoutMs!: number;
  @IsInt() @Min(1) @Max(2147483647) expectedRevision!: number;
  @Equals(true) confirmed!: boolean;
}

const settingColumns = 'interval_seconds AS "intervalSeconds", slow_ms AS "slowMs", timeout_ms AS "timeoutMs", revision';
const todayStart = "((NOW() AT TIME ZONE 'Asia/Shanghai')::date::timestamp AT TIME ZONE 'Asia/Shanghai')";

@Controller('developer')
@UseGuards(AppAuthGuard)
@RequireDeveloperCapability(DEVELOPER_SETTINGS_MANAGE)
export class DeveloperController {
  constructor(private readonly db: DatabaseService) {}

  private async settings(db: Pick<DatabaseService, 'query'>, lock = false) {
    const result = await db.query<MonitorSettings>(
      `SELECT ${settingColumns} FROM developer_monitor_settings WHERE id${lock ? ' FOR UPDATE' : ''}`,
    );
    if (!result.rows[0]) throw new ServiceUnavailableException('检查设置暂不可用');
    return result.rows[0];
  }

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  async overview(@CurrentUser() user: AuthUser) {
    const start = performance.now();
    const [migration, semester, schedule, storage, delivery, monitor] = await Promise.all([
      this.db.query(`SELECT COUNT(*)::int AS count, MAX(version) AS latest FROM schema_migrations`),
      this.db.query('SELECT name,status FROM semesters WHERE is_active=TRUE'),
      this.db.query(`SELECT
          COUNT(*) FILTER (WHERE s.is_active AND ${automaticallyClosable} AND ts.session_date BETWEEN s.starts_on AND s.ends_on
            AND ts.session_date >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)::int AS upcoming,
          COUNT(*) FILTER (WHERE ${automaticallyClosable})::int AS open,
          COUNT(*) FILTER (WHERE ${automaticallySealable})::int AS closed,
          COUNT(*) FILTER (WHERE ${eligibleForAutomation} AND ${automaticallyClosable} AND ${automaticCloseAt} <= NOW())::int AS "dueClose",
          COUNT(*) FILTER (WHERE ${eligibleForAutomation} AND ${automaticallySealable} AND ${automaticSealAt} <= NOW())::int AS "dueSeal"
        FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id ${automationSettingsJoin}
        WHERE s.status IN ('ACTIVE','REVIEW') AND ts.status <> 'CANCELLED' AND ts.finalized_at IS NULL`),
      this.db.query(`SELECT current_setting('server_version_num')::int / 10000 AS major,
        pg_database_size(current_database())::float8 AS bytes, pg_is_in_recovery() AS standby`),
      this.db.query(`SELECT
          COUNT(*) FILTER (WHERE r.email_status='QUEUED' AND n.scheduled_at>NOW())::int AS scheduled,
          COUNT(*) FILTER (WHERE r.email_status='QUEUED' AND (n.scheduled_at IS NULL OR n.scheduled_at<=NOW()))::int AS queued,
          COUNT(*) FILTER (WHERE r.email_status='SENDING')::int AS sending,
          COUNT(*) FILTER (WHERE r.email_status IN ('FAILED','UNKNOWN') AND r.updated_at>=${todayStart})::int AS "todayExceptions",
          (SELECT COUNT(*)::int FROM notification_email_attempts WHERE started_at>=${todayStart}) AS "todayAttempts"
        FROM team_notification_recipients r JOIN team_notifications n ON n.id=r.notification_id
        WHERE n.cancelled_at IS NULL AND r.email_status IN ('QUEUED','SENDING','FAILED','UNKNOWN')`),
      this.settings(this.db),
    ]);
    const { enabled, dailyLimit, intervalMs } = notificationMailConfig();
    const { rss, heapUsed } = process.memoryUsage();
    const pool = this.db.pool;
    return {
      title: isSystemDeveloper(user) ? '平台开发者' : '开发者设置', systemAccessLevel: user.systemAccessLevel,
      service: 'flag-guard-api', status: 'ok', serverTime: new Date().toISOString(),
      migrations: migration.rows[0], semester: semester.rows[0] ?? null, capabilityCount: user.capabilities.length,
      upcomingSessions: schedule.rows[0].upcoming, attendance: schedule.rows[0],
      runtime: { mode: databaseInitMode(), node: process.versions.node, uptimeSeconds: Math.floor(process.uptime()), rss, heapUsed },
      database: { ...storage.rows[0], queryMs: Math.round(performance.now() - start),
        connections: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      mail: { enabled, dailyLimit, intervalMs, ...delivery.rows[0] },
      monitor,
    };
  }

  @Patch('overview/settings')
  @Header('Cache-Control', 'no-store')
  async updateSettings(@CurrentUser() user: AuthUser, @Body() dto: UpdateMonitorDto) {
    if (dto.slowMs >= dto.timeoutMs) throw new BadRequestException('慢响应阈值应小于检查超时时间');
    return this.db.transaction(async client => {
      const before = await this.settings(client, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException('检查设置已更新，请重新读取后再修改');
      if (before.intervalSeconds === dto.intervalSeconds && before.slowMs === dto.slowMs && before.timeoutMs === dto.timeoutMs) return before;
      const { rows: [after] } = await client.query<MonitorSettings>(
        `UPDATE developer_monitor_settings SET interval_seconds=$1, slow_ms=$2, timeout_ms=$3, revision=revision+1
          WHERE id AND revision=$4 RETURNING ${settingColumns}`, [dto.intervalSeconds,dto.slowMs,dto.timeoutMs,dto.expectedRevision],
      );
      if (!after) throw new ConflictException('检查设置已更新，请重新读取后再修改');
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,details)
        VALUES ($1,'developer.monitor.update','developer_monitor_settings',$2::jsonb)`,
        [user.id,JSON.stringify({ before, after })]);
      return after;
    });
  }
}
