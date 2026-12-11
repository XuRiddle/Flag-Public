import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { SEASONAL_EFFECTS, type SeasonalEffectSettings, type UpdateSeasonalEffectsDto } from './seasonal-effects.dto';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { canUseDeveloperCapability } from './system-access';
import type { AuthUser } from './types';

const fields = ['enabled', 'effect', 'density', 'speed', 'size', 'opacity', 'wind'] as const;
const columns = 'revision, enabled, effect, density, speed, size, opacity, wind';
const conflictMessage = '全站季节特效已被其他开发者修改，请重新读取后保存。';
const integerInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

@Injectable()
export class SeasonalEffectsService {
  constructor(private readonly db: DatabaseService) {}

  private async read(db: Pick<DatabaseService, 'query'> = this.db, lock = false): Promise<SeasonalEffectSettings> {
    const { rows: [settings] } = await db.query<SeasonalEffectSettings>(
      `SELECT ${columns} FROM seasonal_effect_settings WHERE id = TRUE${lock ? ' FOR UPDATE' : ''}`,
    );
    if (!settings) throw new ServiceUnavailableException('全站季节特效配置暂时不可用。');
    return {
      revision: settings.revision, enabled: settings.enabled, effect: settings.effect,
      density: settings.density, speed: settings.speed, size: settings.size,
      opacity: settings.opacity, wind: settings.wind,
    };
  }

  get(): Promise<SeasonalEffectSettings> { return this.read(); }

  async update(actor: AuthUser, dto: UpdateSeasonalEffectsDto): Promise<SeasonalEffectSettings> {
    if (!canUseDeveloperCapability(actor, DEVELOPER_SETTINGS_MANAGE)) throw new ForbiddenException('当前职务没有管理开发者设置的权限');
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)
      || Object.keys(dto).length !== 8
      || !['expectedRevision', ...fields].every(key => Object.hasOwn(dto, key))) {
      throw new BadRequestException('请提供完整的季节特效配置，不接受其他字段。');
    }
    if (!integerInRange(dto.expectedRevision, 1, 2147483647)
      || typeof dto.enabled !== 'boolean' || !SEASONAL_EFFECTS.includes(dto.effect)
      || !integerInRange(dto.density, 10, 100) || !integerInRange(dto.speed, 20, 200)
      || !integerInRange(dto.size, 50, 180) || !integerInRange(dto.opacity, 10, 100)
      || !integerInRange(dto.wind, -100, 100)) {
      throw new BadRequestException('季节特效参数无效，请检查类型、浓度、速度、大小、透明度和风向。');
    }
    return this.db.transaction(async client => {
      const before = await this.read(client, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException(conflictMessage);
      if (fields.every(key => before[key] === dto[key])) return before;
      const { rows: [saved] } = await client.query<SeasonalEffectSettings>(
        `UPDATE seasonal_effect_settings SET enabled = $1, effect = $2, density = $3, speed = $4,
           size = $5, opacity = $6, wind = $7, revision = revision + 1, updated_at = NOW(), updated_by = $8
         WHERE id = TRUE AND revision = $9 RETURNING ${columns}`,
        [dto.enabled, dto.effect, dto.density, dto.speed, dto.size, dto.opacity, dto.wind, actor.id, dto.expectedRevision],
      );
      if (!saved) throw new ConflictException(conflictMessage);
      const after: SeasonalEffectSettings = {
        revision: saved.revision, enabled: saved.enabled, effect: saved.effect,
        density: saved.density, speed: saved.speed, size: saved.size,
        opacity: saved.opacity, wind: saved.wind,
      };
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,details)
         VALUES($1,'developer.seasonal_effects.update','seasonal_effect_settings',$2::jsonb)`,
        [actor.id, JSON.stringify({ before, after })],
      );
      return after;
    });
  }
}
