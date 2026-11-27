import { BadRequestException, Body, ConflictException, Controller, Get, Patch, Put, UseGuards } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { AssetBorrowPolicyService } from './asset-borrow-policy.service';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

interface Preferences {
  sortMode: 'INITIAL' | 'CREATED' | 'CUSTOM';
  customCategoryIds: string[];
  personalPinnedKeys: string[];
  version: number;
}
interface CatalogItem { id: string; overviewGroup: string | null }
const preferenceFields = new Set(['sortMode', 'customCategoryIds', 'personalPinnedKeys', 'expectedVersion']);

export function validateDisplayKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 500 || value.some((key) => typeof key !== 'string'
    || !(key.startsWith('category:') && isUUID(key.slice(9))
      || key.startsWith('group:') && key.length > 6 && key.length <= 106))
    || new Set(value).size !== value.length) {
    throw new BadRequestException('置顶列表含无效、重复或过多的物资');
  }
  return value;
}
function expectedVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new BadRequestException('请重新加载显示设置');
  return value as number;
}
function validKeys(items: CatalogItem[]) {
  return new Set(items.flatMap((item) => [`category:${item.id}`, ...(item.overviewGroup ? [`group:${item.overviewGroup}`] : [])]));
}

@Controller('assets')
@UseGuards(AppAuthGuard)
export class AssetDisplayController {
  constructor(private readonly db: DatabaseService, private readonly borrowPolicy: AssetBorrowPolicyService) {}

  private async catalog(client: PoolClient, lock = false) {
    return (await client.query<CatalogItem>(`SELECT id, overview_group AS "overviewGroup"
      FROM asset_categories WHERE is_active = TRUE ORDER BY id${lock ? ' FOR SHARE' : ''}`)).rows;
  }

  @Get('display-settings')
  async settings(@CurrentUser() user: AuthUser) {
    const canManageGlobalPins = await this.borrowPolicy.canManage(user);
    return this.db.transaction(async (client) => {
      const items = await this.catalog(client);
      const keys = validKeys(items), ids = new Set(items.map((item) => item.id));
      const preferences = (await client.query<Preferences>(`SELECT sort_mode AS "sortMode",
        custom_category_ids AS "customCategoryIds", personal_pinned_keys AS "personalPinnedKeys", version
        FROM asset_display_preferences WHERE user_id = $1`, [user.id])).rows[0]
        ?? { sortMode: 'INITIAL' as const, customCategoryIds: [], personalPinnedKeys: [], version: 0 };
      const global = (await client.query<{ keys: string[]; version: number }>(
        'SELECT global_pinned_keys AS keys, version FROM asset_display_settings WHERE id = 1')).rows[0];
      return {
        preferences: { ...preferences, customCategoryIds: preferences.customCategoryIds.filter((id) => ids.has(id)),
          personalPinnedKeys: preferences.personalPinnedKeys.filter((key) => keys.has(key)) },
        globalPinnedKeys: global.keys.filter((key) => keys.has(key)), globalVersion: global.version, canManageGlobalPins,
      };
    });
  }

  @Patch('display-preferences')
  async savePreferences(@CurrentUser() user: AuthUser, @Body() input: Partial<Preferences> & { expectedVersion: number }) {
    if (!input || Object.keys(input).some((key) => !preferenceFields.has(key))
      || !['sortMode', 'customCategoryIds', 'personalPinnedKeys'].some((key) => Object.hasOwn(input, key))) {
      throw new BadRequestException('显示偏好设置无效');
    }
    const version = expectedVersion(input.expectedVersion);
    if (input.sortMode !== undefined && !['INITIAL', 'CREATED', 'CUSTOM'].includes(input.sortMode)) {
      throw new BadRequestException('排序方式无效');
    }
    if (input.customCategoryIds !== undefined && (!Array.isArray(input.customCategoryIds)
      || input.customCategoryIds.length > 500 || input.customCategoryIds.some((id) => !isUUID(id))
      || new Set(input.customCategoryIds).size !== input.customCategoryIds.length)) {
      throw new BadRequestException('自定义排序含无效、重复或过多的类别');
    }
    if (input.personalPinnedKeys !== undefined) validateDisplayKeys(input.personalPinnedKeys);
    return this.db.transaction(async (client) => {
      const items = await this.catalog(client, true), keys = validKeys(items), ids = new Set(items.map((item) => item.id));
      if (input.customCategoryIds?.some((id) => !ids.has(id)) || input.personalPinnedKeys?.some((key) => !keys.has(key))) {
        throw new BadRequestException('物资目录已变化，请刷新后重新设置');
      }
      await client.query('INSERT INTO asset_display_preferences(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
      const before = (await client.query<Preferences>(`SELECT sort_mode AS "sortMode", custom_category_ids AS "customCategoryIds",
        personal_pinned_keys AS "personalPinnedKeys", version FROM asset_display_preferences WHERE user_id = $1 FOR UPDATE`, [user.id])).rows[0];
      if (before.version !== version) throw new ConflictException('此账号的显示偏好已在其他页面更新，请刷新后重试');
      const preferences = (await client.query<Preferences>(`UPDATE asset_display_preferences SET sort_mode = $2,
        custom_category_ids = $3, personal_pinned_keys = $4, version = version + 1, updated_at = NOW()
        WHERE user_id = $1 RETURNING sort_mode AS "sortMode", custom_category_ids AS "customCategoryIds",
          personal_pinned_keys AS "personalPinnedKeys", version`,
        [user.id, input.sortMode ?? before.sortMode, input.customCategoryIds ?? before.customCategoryIds,
          input.personalPinnedKeys ?? before.personalPinnedKeys])).rows[0];
      return { message: '个人物资显示偏好已保存', preferences };
    });
  }

  @Put('global-pins')
  async saveGlobalPins(@CurrentUser() user: AuthUser, @Body() input: { keys: string[]; expectedVersion: number }) {
    await this.borrowPolicy.assertCanManage(user);
    if (!input || Object.keys(input).some((key) => !['keys', 'expectedVersion'].includes(key))) throw new BadRequestException('全置顶设置无效');
    const next = validateDisplayKeys(input.keys), version = expectedVersion(input.expectedVersion);
    return this.db.transaction(async (client) => {
      const keys = validKeys(await this.catalog(client, true));
      if (next.some((key) => !keys.has(key))) throw new BadRequestException('物资目录已变化，请刷新后重新设置');
      const before = (await client.query<{ keys: string[]; version: number }>(
        'SELECT global_pinned_keys AS keys, version FROM asset_display_settings WHERE id = 1 FOR UPDATE')).rows[0];
      if (before.version !== version) throw new ConflictException('全置顶已被其他管理人员更新，请刷新后重试');
      const after = (await client.query<{ keys: string[]; version: number }>(`UPDATE asset_display_settings
        SET global_pinned_keys = $1, version = version + 1, updated_by = $2, updated_at = NOW()
        WHERE id = 1 RETURNING global_pinned_keys AS keys, version`, [next, user.id])).rows[0];
      await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, details)
        VALUES ($1, 'asset.global_pins.update', 'asset_display', $2::jsonb)`,
        [user.id, JSON.stringify({ before: before.keys, after: after.keys })]);
      return { message: '全置顶及顺序已保存', globalPinnedKeys: after.keys, globalVersion: after.version };
    });
  }
}
