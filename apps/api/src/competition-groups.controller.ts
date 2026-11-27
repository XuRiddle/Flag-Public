import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';
import { eligibleTrainingGroupMembers } from './competition-groups';
import type { AuthUser } from './types';

class CreateGroupDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) memberIds!: string[];
}
class GroupRevisionDto {
  @IsInt() @Min(0) expectedRevision!: number;
}
class UpdateGroupDto extends GroupRevisionDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) memberIds?: string[];
  @IsOptional() @IsIn(['ACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'ARCHIVED';
}

@Controller('training-groups')
@UseGuards(AppAuthGuard)
@RequireCapabilities('attendance.read.managed')
export class CompetitionGroupsController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list() {
    const semester = (await this.db.query<{ id: string; name: string; status: string }>(
      'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
    )).rows[0] ?? null;
    if (!semester) return { semester: null, groups: [] };
    const groups = (await this.db.query(
      `SELECT cg.id, cg.name, cg.description, cg.status, cg.revision,
              COUNT(gm.user_id)::int AS "memberCount",
              COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'username', u.username,
                'displayName', u.display_name, 'memberType', COALESCE(sm.member_type, u.member_type),
                'orgUnit', COALESCE(sm.org_unit, u.org_unit)) ORDER BY u.display_name, u.id)
                FILTER (WHERE u.id IS NOT NULL), '[]'::jsonb) AS members
       FROM competition_groups cg
       LEFT JOIN competition_group_members gm ON gm.group_id = cg.id
       LEFT JOIN users u ON u.id = gm.user_id
       LEFT JOIN semester_memberships sm ON sm.user_id = gm.user_id AND sm.semester_id = cg.semester_id
       WHERE cg.semester_id = $1 AND cg.status <> 'DELETED'
       GROUP BY cg.id ORDER BY cg.status, cg.created_at, cg.id`, [semester.id],
    )).rows;
    return { semester, groups };
  }

  @Get('candidates')
  @RequireCapabilities('attendance.manage')
  async candidates() {
    const semester = await this.activeSemester();
    return eligibleTrainingGroupMembers(this.db, semester.id);
  }

  @Get('mine')
  @RequireCapabilities('attendance.read.own')
  async mine(@CurrentUser() user: AuthUser) {
    return (await this.db.query(
      `SELECT cg.id, cg.name, cg.description, cg.status,
              (SELECT COUNT(*)::int FROM competition_group_members members WHERE members.group_id = cg.id) AS "memberCount"
       FROM competition_groups cg JOIN competition_group_members gm ON gm.group_id = cg.id AND gm.user_id = $1
       JOIN semesters s ON s.id = cg.semester_id AND s.is_active = TRUE
       WHERE cg.status <> 'DELETED'
       ORDER BY cg.status, cg.name`, [user.id],
    )).rows;
  }

  @Post()
  @RequireCapabilities('attendance.manage')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateGroupDto) {
    const name = dto.name.trim();
    if (name.length < 2) throw new BadRequestException('小组名称至少需要 2 个字符');
    try {
      return await this.db.transaction(async (client) => {
        const semester = await this.activeSemester(client, true);
        await this.validateMembers(client, semester.id, dto.memberIds);
        const group = (await client.query<{ id: string }>(
          `INSERT INTO competition_groups(semester_id, name, description, created_by)
           VALUES ($1, $2, $3, $4) RETURNING id`, [semester.id, name, dto.description?.trim() ?? '', actor.id],
        )).rows[0];
        await this.replaceMembers(client, group.id, dto.memberIds, actor.id);
        await this.audit(client, actor.id, group.id, 'training.group.create', { name, memberIds: dto.memberIds });
        return { id: group.id, message: '备赛小组已创建' };
      });
    } catch (error) { this.rethrowConflict(error); }
  }

  @Patch(':id')
  @RequireCapabilities('attendance.manage')
  async update(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGroupDto) {
    if (dto.name === undefined && dto.description === undefined && dto.memberIds === undefined && dto.status === undefined) {
      throw new BadRequestException('请至少修改一项小组信息');
    }
    if (dto.name !== undefined && dto.name.trim().length < 2) throw new BadRequestException('小组名称至少需要 2 个字符');
    try {
      return await this.db.transaction(async (client) => {
        const semester = await this.activeSemester(client, true);
        const current = await this.editableGroup(client, semester.id, id, dto.expectedRevision);
        if (current.status === 'ARCHIVED' && dto.status !== 'ACTIVE') throw new BadRequestException('请先恢复小组，再修改成员或信息');
        if (dto.memberIds !== undefined) {
          await this.validateMembers(client, semester.id, dto.memberIds);
          await this.replaceMembers(client, id, dto.memberIds, actor.id);
        }
        await client.query(
          `UPDATE competition_groups SET name = COALESCE($2, name), description = COALESCE($3, description),
             status = COALESCE($4, status), revision = revision + 1, updated_at = NOW() WHERE id = $1`,
          [id, dto.name?.trim() ?? null, dto.description?.trim() ?? null, dto.status ?? null],
        );
        await this.audit(client, actor.id, id, 'training.group.update', { previous: current, ...dto });
        return { message: dto.status === 'ARCHIVED' ? '小组已归档，已发布训练及历史记录保留'
          : dto.status === 'ACTIVE' ? '小组已恢复' : '小组已更新；已发布训练的名单保持原样' };
      });
    } catch (error) { this.rethrowConflict(error); }
  }

  @Patch(':id/seal')
  @RequireCapabilities('attendance.manage')
  async seal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: GroupRevisionDto) {
    return this.finishArchivedGroup(actor, id, dto, 'SEALED');
  }

  @Delete(':id')
  @RequireCapabilities('attendance.manage')
  async remove(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: GroupRevisionDto) {
    return this.finishArchivedGroup(actor, id, dto, 'DELETED');
  }

  private async finishArchivedGroup(actor: AuthUser, id: string, dto: GroupRevisionDto, status: 'SEALED' | 'DELETED') {
    return this.db.transaction(async (client) => {
      const semester = await this.activeSemester(client, true);
      const current = await this.editableGroup(client, semester.id, id, dto.expectedRevision);
      if (current.status !== 'ARCHIVED') throw new BadRequestException('请先归档小组，再进行封存或删除');
      await client.query('UPDATE competition_groups SET status = $2, revision = revision + 1, updated_at = NOW() WHERE id = $1', [id, status]);
      await this.audit(client, actor.id, id, status === 'SEALED' ? 'training.group.seal' : 'training.group.delete', { previous: current, status });
      return { message: status === 'SEALED' ? '小组已封存，仅可查看，不能修改、恢复或删除'
        : '小组已删除，已发布训练及请假、考勤、计分记录保留' };
    });
  }

  private async editableGroup(client: PoolClient, semesterId: string, id: string, expectedRevision: number) {
    const current = (await client.query<{ name: string; status: string; revision: number }>(
      'SELECT name, status, revision FROM competition_groups WHERE id = $1 AND semester_id = $2 FOR UPDATE', [id, semesterId],
    )).rows[0];
    if (!current || current.status === 'DELETED') throw new NotFoundException('当前学期没有这个备赛小组或小组已删除');
    if (current.revision !== expectedRevision) throw new ConflictException('小组已由其他人修改，请刷新后重试');
    if (current.status === 'SEALED') throw new BadRequestException('小组已封存，仅可查看，不能修改、恢复或删除');
    return current;
  }

  private async activeSemester(runner: Pick<DatabaseService, 'query'> = this.db, lock = false) {
    const semester = (await runner.query<{ id: string; name: string }>(
      `SELECT id, name FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`,
    )).rows[0];
    if (!semester) throw new BadRequestException('当前学期未开放备赛小组管理');
    return semester;
  }

  private async validateMembers(client: PoolClient, semesterId: string, ids: string[]) {
    const eligible = await eligibleTrainingGroupMembers(client, semesterId, ids);
    if (eligible.length !== ids.length) throw new BadRequestException('成员中存在停用、离队、跨学期或不适用于训练的账号，请重新选择');
  }
  private async replaceMembers(client: PoolClient, id: string, ids: string[], actorId: string) {
    await client.query('DELETE FROM competition_group_members WHERE group_id = $1 AND user_id <> ALL($2::uuid[])', [id, ids]);
    await client.query(
      `INSERT INTO competition_group_members(group_id, user_id, added_by)
       SELECT $1, member_id, $3 FROM unnest($2::uuid[]) AS member_id ON CONFLICT DO NOTHING`, [id, ids, actorId],
    );
  }
  private async audit(client: PoolClient, actorId: string, id: string, action: string, details: unknown) {
    await client.query(
      'INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4, $5::jsonb)',
      [actorId, action, 'competition_group', id, JSON.stringify(details)],
    );
  }
  private rethrowConflict(error: unknown): never {
    if ((error as { code?: string }).code === '23505') throw new ConflictException('当前学期已有同名备赛小组，请使用不同名称');
    throw error;
  }
}
