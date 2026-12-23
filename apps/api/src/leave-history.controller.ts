import { BadRequestException, Body, ConflictException, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { Equals, IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { leaveBelongsInHistory, type LeaveStatus } from './leave-workflow-policy';
import type { AuthUser } from './types';

class HistoryScopeDto {
  @IsIn(['selected', 'all_closed'])
  scope: 'selected' | 'all_closed' = 'selected';

  @IsOptional()
  @IsUUID()
  semesterId?: string;
}

class HistoryExportDto extends HistoryScopeDto {
  @Matches(/^[a-f0-9]{64}$/)
  revision!: string;
}

class HistoryPurgeDto extends HistoryExportDto {
  @IsUUID()
  exportId!: string;

  @Equals('删除已封账请假历史', { message: '请输入完整确认文字：删除已封账请假历史' })
  confirmation!: string;

  @Equals(true, { message: '请先确认已保存待清理记录备份' })
  backupSaved!: boolean;
}

interface HistorySemester { id: string; name: string; status: string }
interface LeaveArchive extends Record<string, unknown> {
  id: string;
  semester_id: string;
  status: LeaveStatus;
  training_date: string;
}
interface CancellationArchive extends Record<string, unknown> {
  id: string;
  leave_request_id: string;
  status: string;
}

@Controller('reports/leave-history')
@UseGuards(AppAuthGuard)
@Roles('admin')
export class LeaveHistoryController {
  constructor(private readonly db: DatabaseService) {}

  @Get('preview')
  async preview(@Query() scope: HistoryScopeDto) {
    return this.db.transaction(async (client) => (await this.snapshot(client, scope)).preview);
  }

  @Post('export')
  async exportHistory(@CurrentUser() actor: AuthUser, @Body() body: HistoryExportDto) {
    return this.db.transaction(async (client) => {
      const snapshot = await this.snapshot(client, body);
      this.checkRevision(snapshot.preview, body.revision);
      const exportId = await this.audit(client, actor.id, 'leave.history.export', body, {
        revision: snapshot.preview.revision,
        semesterIds: snapshot.preview.semesters.map((item) => item.id),
        semesterNames: snapshot.preview.semesters.map((item) => item.name),
        leaveCount: snapshot.preview.leaveCount,
        cancellationCount: snapshot.preview.cancellationCount,
      });
      // The complete archive is downloaded by the client; only its fingerprint stays on the server.
      return {
        format: 'flag-leave-history-v1',
        exportedAt: new Date().toISOString(),
        exportId,
        preview: snapshot.preview,
        tables: snapshot.tables,
      };
    });
  }

  @Post('purge')
  async purge(@CurrentUser() actor: AuthUser, @Body() body: HistoryPurgeDto) {
    return this.db.transaction(async (client) => {
      const receipt = await client.query<{ details: Record<string, unknown> }>(
        `SELECT details FROM audit_logs WHERE id = $1 AND actor_id = $2
         AND action = 'leave.history.export' FOR UPDATE`, [body.exportId, actor.id],
      );
      const details = receipt.rows[0]?.details;
      if (!details || details.scope !== body.scope || details.semesterId !== (body.semesterId ?? null)
        || details.revision !== body.revision) {
        throw new BadRequestException('请先下载本人当前清理范围的请假历史备份');
      }
      const used = await client.query(
        `SELECT 1 FROM audit_logs WHERE action = 'leave.history.purge' AND details->>'exportId' = $1 LIMIT 1`,
        [body.exportId],
      );
      if (used.rowCount) throw new ConflictException('这份备份对应的清理已执行，请重新预览');

      const snapshot = await this.snapshot(client, body);
      this.checkRevision(snapshot.preview, body.revision);
      const leaveIds = snapshot.tables.leave_requests.map((row) => row.id);
      const cancellationIds = snapshot.tables.leave_cancellation_requests.map((row) => row.id);
      // A closed semester can be recalculated after the request itself is purged.
      // Retain no reason, text or applicant details, only the scoring category.
      await client.query(`INSERT INTO attendance_leave_basis(attendance_id,sick)
        SELECT ar.id,bool_and(lr.leave_type='SICK')
        FROM leave_requests lr JOIN training_sessions ts ON ts.semester_id=lr.semester_id
          AND (ts.id=lr.training_session_id OR (lr.training_session_id IS NULL AND ts.session_date=lr.training_date))
        JOIN attendance_records ar ON ar.session_id=ts.id AND ar.user_id=lr.user_id AND ar.status='LEAVE_APPROVED'
        WHERE lr.id=ANY($1::uuid[]) AND lr.status='APPROVED' AND ts.session_type='TRAINING' AND ts.finalized_at IS NOT NULL
        GROUP BY ar.id HAVING count(*)=1 ON CONFLICT DO NOTHING`, [leaveIds]);
      const readMarkers = await client.query(
        `DELETE FROM notification_reads
         WHERE (split_part(item_key, ':', 1) = 'leave' AND split_part(item_key, ':', 2) = ANY($1::text[]))
            OR (split_part(item_key, ':', 1) = 'leave-cancellation' AND split_part(item_key, ':', 2) = ANY($2::text[]))`,
        [leaveIds, cancellationIds],
      );
      await client.query('DELETE FROM leave_cancellation_requests WHERE id = ANY($1::uuid[])', [cancellationIds]);
      const removed = await client.query('DELETE FROM leave_requests WHERE id = ANY($1::uuid[])', [leaveIds]);
      if (removed.rowCount !== leaveIds.length) throw new ConflictException('记录已经变化，请重新预览和备份');
      await this.audit(client, actor.id, 'leave.history.purge', body, {
        exportId: body.exportId,
        revision: body.revision,
        semesterIds: snapshot.preview.semesters.map((item) => item.id),
        semesterNames: snapshot.preview.semesters.map((item) => item.name),
        leaveCount: leaveIds.length,
        cancellationCount: cancellationIds.length,
        readMarkerCount: readMarkers.rowCount ?? 0,
      });
      return {
        message: `已清理 ${leaveIds.length} 条已封账请假历史及 ${cancellationIds.length} 条关联销假记录；考勤、计分和结算结果保持不变。`,
        deletedLeaves: leaveIds.length,
        deletedCancellations: cancellationIds.length,
      };
    });
  }

  private checkRevision(preview: { revision: string; leaveCount: number }, revision: string) {
    if (preview.revision !== revision) throw new ConflictException('记录或清理范围已经变化，请重新预览并下载备份');
    if (!preview.leaveCount) throw new BadRequestException('当前范围没有可清理的请假历史');
  }

  private async snapshot(client: PoolClient, scope: HistoryScopeDto) {
    if (scope.scope === 'selected' && !scope.semesterId) throw new BadRequestException('请选择要清理的已封账学期');
    if (scope.scope === 'all_closed' && scope.semesterId) throw new BadRequestException('清理全部已封账学期时不能同时指定单个学期');
    // Semester locks are shared with leave/cancellation/attendance writes and serialize competing cleanups.
    const semesters = (await client.query<HistorySemester>(
      `SELECT id, name, status FROM semesters
       WHERE ${scope.scope === 'selected' ? 'id = $1' : "status = 'CLOSED'"}
       ORDER BY id FOR UPDATE`, scope.scope === 'selected' ? [scope.semesterId] : [],
    )).rows;
    if (scope.scope === 'selected' && (!semesters.length || semesters[0].status !== 'CLOSED')) {
      throw new BadRequestException('仅可清理已封账学期，进行中、结算复核和待启用学期不能清理');
    }
    const semesterIds = semesters.map((item) => item.id);
    const today = (await client.query<{ today: string }>(
      `SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS today`,
    )).rows[0].today;
    const allLeaves = (await client.query<{ record: LeaveArchive }>(
      `SELECT to_jsonb(lr) || jsonb_build_object(
         'applicant_username', COALESCE(final.username, u.username),
         'applicant_name', COALESCE(final.display_name, u.display_name)) AS record
       FROM leave_requests lr JOIN users u ON u.id = lr.user_id
       LEFT JOIN semester_final_results final ON final.semester_id = lr.semester_id AND final.user_id = lr.user_id
       WHERE lr.semester_id = ANY($1::uuid[]) ORDER BY lr.id FOR UPDATE OF lr`, [semesterIds],
    )).rows.map((row) => row.record);
    const allCancellations = (await client.query<{ record: CancellationArchive }>(
      `SELECT to_jsonb(c) AS record FROM leave_cancellation_requests c
       WHERE c.leave_request_id = ANY($1::uuid[]) ORDER BY c.id FOR UPDATE`, [allLeaves.map((row) => row.id)],
    )).rows.map((row) => row.record);
    const pendingCancellationIds = new Set(allCancellations.filter((row) => row.status === 'PENDING').map((row) => row.leave_request_id));
    const leaves = allLeaves.filter((row) => leaveBelongsInHistory(row.status, row.training_date, today) && !pendingCancellationIds.has(row.id));
    const leaveIds = leaves.map((row) => row.id);
    const eligible = new Set(leaveIds);
    const cancellations = allCancellations.filter((row) => eligible.has(row.leave_request_id));
    const approvers = (await client.query<{ record: Record<string, unknown> }>(
      `SELECT to_jsonb(a) AS record FROM leave_request_approvers a
       WHERE a.leave_request_id = ANY($1::uuid[]) ORDER BY a.id FOR UPDATE`, [leaveIds],
    )).rows.map((row) => row.record);
    const cancellationApprovers = (await client.query<{ record: Record<string, unknown> }>(
      `SELECT to_jsonb(a) AS record FROM leave_cancellation_request_approvers a
       WHERE a.cancellation_request_id = ANY($1::uuid[]) ORDER BY a.id FOR UPDATE`, [cancellations.map((row) => row.id)],
    )).rows.map((row) => row.record);
    const tables = {
      leave_requests: leaves,
      leave_request_approvers: approvers,
      leave_cancellation_requests: cancellations,
      leave_cancellation_request_approvers: cancellationApprovers,
    };
    const revision = createHash('sha256').update(JSON.stringify({ semesterIds, tables })).digest('hex');
    return {
      tables,
      preview: {
        revision,
        semesters: semesters.map((semester) => ({
          id: semester.id, name: semester.name,
          leaveCount: leaves.filter((row) => row.semester_id === semester.id).length,
          retainedCount: allLeaves.filter((row) => row.semester_id === semester.id && !eligible.has(row.id)).length,
        })),
        leaveCount: leaves.length,
        cancellationCount: cancellations.length,
        retainedCount: allLeaves.length - leaves.length,
      },
    };
  }

  private async audit(client: PoolClient, actorId: string, action: string, scope: HistoryScopeDto, details: Record<string, unknown>) {
    const result = await client.query<{ id: string }>(
      `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'leave_history', $3, $4::jsonb) RETURNING id`,
      [actorId, action, scope.semesterId ?? null, JSON.stringify({ ...details, scope: scope.scope, semesterId: scope.semesterId ?? null })],
    );
    return result.rows[0].id;
  }
}
