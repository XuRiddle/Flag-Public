import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { AppAuthGuard, RequireDeveloperCapability, RequireSystemDeveloper } from './auth';
import { OPERATION_LOGS_READ } from './authorization';
import {
  auditActionLabel,
  auditDetailsSummary,
  auditEntityLabel,
  auditModule,
} from './audit-labels';
import { DatabaseService } from './database.service';

@Controller('admin')
@UseGuards(AppAuthGuard)
@RequireSystemDeveloper()
export class AdminController {
  constructor(private readonly db: DatabaseService) {}

  @Get('audit-logs')
  @Header('Cache-Control', 'no-store')
  @RequireDeveloperCapability(OPERATION_LOGS_READ)
  async auditLogs(
    @Query('search') searchValue?: string,
    @Query('action') actionValue?: string,
    @Query('module') moduleValue?: string,
    @Query('limit') limitValue?: string,
    @Query('offset') offsetValue?: string,
  ) {
    const search = searchValue?.trim() || null;
    const action = actionValue?.trim() || null;
    const moduleName = moduleValue?.trim() || null;
    const limit = Math.min(Math.max(Number.parseInt(limitValue ?? '50', 10) || 50, 1), 100);
    const offset = Math.max(Number.parseInt(offsetValue ?? '0', 10) || 0, 0);
    const result = await this.db.query<{
      id: string;
      actorName: string | null;
      actorUsername: string | null;
      action: string;
      entityType: string;
      entityId: string | null;
      details: Record<string, unknown>;
      createdAt: string;
      totalCount: string;
    }>(
      `SELECT log.id, actor.display_name AS "actorName", actor.username AS "actorUsername",
              log.action, log.entity_type AS "entityType", log.entity_id AS "entityId",
              log.details, log.created_at AS "createdAt",
              COUNT(*) OVER()::text AS "totalCount"
       FROM audit_logs log
       LEFT JOIN users actor ON actor.id = log.actor_id
       WHERE ($1::text IS NULL OR log.action = $1)
         AND ($2::text IS NULL OR log.action LIKE $2 || '.%')
         AND ($3::text IS NULL OR actor.display_name ILIKE '%' || $3 || '%'
              OR actor.username ILIKE '%' || $3 || '%'
              OR log.action ILIKE '%' || $3 || '%'
              OR log.entity_type ILIKE '%' || $3 || '%'
              OR log.details::text ILIKE '%' || $3 || '%')
       ORDER BY log.created_at DESC, log.id DESC
       LIMIT $4 OFFSET $5`,
      [action, moduleName, search, limit, offset],
    );
    return {
      items: result.rows.map(({ totalCount: _totalCount, ...row }) => ({
        ...row,
        actionLabel: auditActionLabel(row.action),
        entityLabel: auditEntityLabel(row.entityType),
        module: auditModule(row.action),
        detailsSummary: auditDetailsSummary(row.details),
      })),
      total: Number(result.rows[0]?.totalCount ?? 0),
      limit,
      offset,
    };
  }
}
