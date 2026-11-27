import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch,
  Post, UseGuards } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { AssetBorrowPolicyService } from './asset-borrow-policy.service';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

interface SpecialAccessInput {
  subject: 'ALL' | 'USER';
  userId?: string | null;
  startsOn: string;
  endsOn: string;
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function normalizeSpecialAccess(input: SpecialAccessInput) {
  if (!input || !['ALL', 'USER'].includes(input.subject)
    || input.subject === 'USER' && !isUUID(input.userId)
    || input.subject === 'ALL' && input.userId) {
    throw new BadRequestException('请选择全队或一名在队成员');
  }
  if (!validDate(input.startsOn) || !validDate(input.endsOn) || input.endsOn < input.startsOn) {
    throw new BadRequestException('请选择有效的授权起止日期');
  }
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  if (input.startsOn < today) throw new BadRequestException('授权开始日期不能早于今天');
  return { subject: input.subject, userId: input.subject === 'USER' ? input.userId! : null,
    startsOn: input.startsOn, endsOn: input.endsOn };
}

@Controller('assets/borrow-special-access')
@UseGuards(AppAuthGuard)
export class AssetBorrowSpecialAccessController {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: AssetBorrowPolicyService,
  ) {}

  private async context(client: PoolClient, input: ReturnType<typeof normalizeSpecialAccess>) {
    const semester = await client.query<{ id: string }>(
      'SELECT id FROM semesters WHERE is_active = TRUE FOR SHARE',
    );
    if (!semester.rows[0]) throw new BadRequestException('当前没有开放中的学期，不能设置特殊借用授权');
    const members = await this.policy.activeMembers(client);
    if (input.subject === 'USER' && !members.some((member) => member.id === input.userId)) {
      throw new BadRequestException('个人特殊授权仅能选择当前学期的在队成员');
    }
    return { semesterId: semester.rows[0].id, memberCount: input.subject === 'ALL' ? members.length : 1 };
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    await this.policy.assertCanManage(user);
    return this.db.transaction(async (client) => {
      const semester = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM semesters WHERE is_active = TRUE',
      );
      if (!semester.rows[0]) return { semester: null, members: [], grants: [] };
      const grants = await client.query(
        `SELECT grant_access.id, grant_access.subject, grant_access.user_id AS "userId",
                grant_access.starts_on::text AS "startsOn", grant_access.ends_on::text AS "endsOn",
                grant_access.created_at AS "createdAt", grant_access.revoked_at AS "revokedAt",
                target.display_name AS "userName", creator.display_name AS "createdByName"
         FROM (
           SELECT * FROM asset_borrow_special_access
           WHERE semester_id = $1 AND revoked_at IS NULL
             AND ends_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date
           UNION ALL
           (SELECT * FROM asset_borrow_special_access
            WHERE semester_id = $1 AND (revoked_at IS NOT NULL
              OR ends_on < (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
            ORDER BY created_at DESC, id DESC LIMIT 100)
         ) grant_access
         LEFT JOIN users target ON target.id = grant_access.user_id
         JOIN users creator ON creator.id = grant_access.created_by
         ORDER BY grant_access.created_at DESC, grant_access.id DESC`,
        [semester.rows[0].id],
      );
      return { semester: semester.rows[0], members: await this.policy.activeMembers(client),
        grants: grants.rows };
    });
  }

  @Post('preview')
  async preview(@CurrentUser() user: AuthUser, @Body() body: SpecialAccessInput) {
    await this.policy.assertCanManage(user);
    const input = normalizeSpecialAccess(body);
    return this.db.transaction(async (client) => {
      const context = await this.context(client, input);
      const categories = await client.query<{ count: number }>(
        `SELECT COUNT(*)::integer AS count FROM asset_categories
         WHERE is_active = TRUE AND tracking_mode <> 'CONSUMABLE'`,
      );
      return { memberCount: context.memberCount, categoryCount: categories.rows[0].count };
    });
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: SpecialAccessInput) {
    await this.policy.assertCanManage(user);
    const input = normalizeSpecialAccess(body);
    return this.db.transaction(async (client) => {
      const context = await this.context(client, input);
      const result = await client.query<{ id: string }>(
        `INSERT INTO asset_borrow_special_access
           (semester_id, subject, user_id, starts_on, ends_on, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [context.semesterId, input.subject, input.userId, input.startsOn, input.endsOn, user.id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.borrow_special_access.create', 'asset_borrow_special_access', $2, $3::jsonb)`,
        [user.id, result.rows[0].id, JSON.stringify(input)],
      );
      return { id: result.rows[0].id, message: '特殊借用授权已保存，将在所选日期内生效' };
    });
  }

  @Patch(':id/revoke')
  async revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.policy.assertCanManage(user);
    if (!isUUID(id)) throw new BadRequestException('授权记录无效');
    return this.db.transaction(async (client) => {
      const result = await client.query<{ id: string }>(
        `UPDATE asset_borrow_special_access SET revoked_at = NOW(), revoked_by = $2
         WHERE id = $1 AND revoked_at IS NULL
           AND semester_id IN (SELECT id FROM semesters WHERE is_active = TRUE)
         RETURNING id`, [id, user.id],
      );
      if (!result.rows[0]) throw new NotFoundException('授权不存在或已撤销');
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.borrow_special_access.revoke', 'asset_borrow_special_access', $2, '{}'::jsonb)`,
        [user.id, id],
      );
      return { message: '该条特殊借用授权已撤销；其他有效授权及普通借用权限仍按各自规则生效' };
    });
  }
}
