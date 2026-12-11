import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service';
import type { ChristmasDecorSettings, UpdateChristmasDecorDto } from './christmas-decor.dto';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { canUseDeveloperCapability } from './system-access';
import type { AuthUser } from './types';

const toggleFields = ['headerEnabled', 'footerEnabled', 'overlayEnabled', 'lightsEnabled'] as const;
const fields = [...toggleFields, 'trimScale', 'density', 'speed'] as const;
const requiredKeys = ['expectedRevision', ...fields] as const;
const allowedKeys = new Set<string>([...requiredKeys, 'snowmenEnabled']);
const columns = `revision, header_enabled AS "headerEnabled", footer_enabled AS "footerEnabled",
  overlay_enabled AS "overlayEnabled", snowmen_enabled AS "snowmenEnabled", trim_scale AS "trimScale",
  density, speed, lights_enabled AS "lightsEnabled"`;
const conflictMessage = '圣诞装饰已被其他开发者修改，请重新读取后保存。';

function integerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function publicSettings(row: ChristmasDecorSettings): ChristmasDecorSettings {
  const { revision, headerEnabled, footerEnabled, overlayEnabled, snowmenEnabled, trimScale, density, speed, lightsEnabled } = row;
  return { revision, headerEnabled, footerEnabled, overlayEnabled, snowmenEnabled, trimScale, density, speed, lightsEnabled };
}

@Injectable()
export class ChristmasDecorService {
  constructor(private readonly db: DatabaseService) {}

  private async read(db: Pick<DatabaseService, 'query'> = this.db, lock = false): Promise<ChristmasDecorSettings> {
    const { rows: [row] } = await db.query<ChristmasDecorSettings>(
      `SELECT ${columns} FROM christmas_decor_settings WHERE id = TRUE${lock ? ' FOR UPDATE' : ''}`,
    );
    if (!row) throw new ServiceUnavailableException('圣诞装饰配置暂时不可用。');
    return publicSettings(row);
  }

  get(): Promise<ChristmasDecorSettings> { return this.read(); }

  async update(actor: AuthUser, dto: UpdateChristmasDecorDto): Promise<ChristmasDecorSettings> {
    if (!canUseDeveloperCapability(actor, DEVELOPER_SETTINGS_MANAGE)) throw new ForbiddenException('当前职务没有管理开发者设置的权限');
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)
      || !requiredKeys.every(key => Object.hasOwn(dto, key))
      || Object.keys(dto).some(key => !allowedKeys.has(key))) {
      throw new BadRequestException('请提供完整的圣诞装饰配置，不接受其他字段。');
    }
    if (!integerInRange(dto.expectedRevision, 1, 2147483647)
      || toggleFields.some(key => typeof dto[key] !== 'boolean')
      || (dto.snowmenEnabled !== undefined && typeof dto.snowmenEnabled !== 'boolean')
      || !integerInRange(dto.trimScale, 70, 130)
      || !integerInRange(dto.density, 10, 100)
      || !integerInRange(dto.speed, 20, 200)) {
      throw new BadRequestException('圣诞装饰参数无效，请检查开关、装饰大小、浮屏密度和速度。');
    }

    return this.db.transaction(async client => {
      const before = await this.read(client, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException(conflictMessage);
      // Clients predating the snowman switch can still update the other decorations.
      const snowmenEnabled = dto.snowmenEnabled ?? before.snowmenEnabled;
      if (fields.every(key => before[key] === dto[key]) && snowmenEnabled === before.snowmenEnabled) return before;
      const { rows: [saved] } = await client.query<ChristmasDecorSettings>(
        `UPDATE christmas_decor_settings SET header_enabled = $1, footer_enabled = $2, overlay_enabled = $3,
           trim_scale = $4, density = $5, speed = $6, lights_enabled = $7, snowmen_enabled = $8,
           revision = revision + 1, updated_at = NOW(), updated_by = $9
         WHERE id = TRUE AND revision = $10 RETURNING ${columns}`,
        [dto.headerEnabled, dto.footerEnabled, dto.overlayEnabled, dto.trimScale,
          dto.density, dto.speed, dto.lightsEnabled, snowmenEnabled, actor.id, dto.expectedRevision],
      );
      if (!saved) throw new ConflictException(conflictMessage);
      const after = publicSettings(saved);
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,details)
         VALUES($1,'developer.christmas_decor.update','christmas_decor_settings',$2::jsonb)`,
        [actor.id, JSON.stringify({ before, after })],
      );
      return after;
    });
  }
}
