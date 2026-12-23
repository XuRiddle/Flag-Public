import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service';
import {
  DECOR_FESTIVALS, type ChristmasDecorSettings, type DecorProfile,
  type DecorProfileSettings, type UpdateChristmasDecorDto, type UpdateDecorProfilesDto,
} from './christmas-decor.dto';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { canUseDeveloperCapability } from './system-access';
import type { AuthUser } from './types';

type DecorRow = ChristmasDecorSettings & { inactiveProfile: DecorProfile };
const toggleFields = ['headerEnabled', 'footerEnabled', 'overlayEnabled', 'lightsEnabled', 'snowmenEnabled'] as const;
const fields = [...toggleFields, 'trimScale', 'density', 'speed'] as const;
const columns = `revision, festival, header_enabled AS "headerEnabled", footer_enabled AS "footerEnabled",
  overlay_enabled AS "overlayEnabled", snowmen_enabled AS "snowmenEnabled", trim_scale AS "trimScale",
  density, speed, lights_enabled AS "lightsEnabled", inactive_profile AS "inactiveProfile"`;
const conflictMessage = '节日装饰已被其他开发者修改，请重新读取后保存。';
const invalidMessage = '节日装饰参数无效，请检查节日、开关、装饰大小、浮屏密度和速度。';

function integerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isProfile(value: unknown): value is DecorProfile {
  return hasExactKeys(value, fields)
    && toggleFields.every(key => typeof value[key] === 'boolean')
    && integerInRange(value.trimScale, 70, 130)
    && integerInRange(value.density, 10, 100)
    && integerInRange(value.speed, 20, 200);
}

function isProfilePair(value: unknown): value is DecorProfileSettings['profiles'] {
  return hasExactKeys(value, DECOR_FESTIVALS) && DECOR_FESTIVALS.every(key => isProfile(value[key]));
}

function profilesFromRow(row?: DecorRow): DecorProfileSettings {
  if (!row || !DECOR_FESTIVALS.includes(row.festival) || !isProfile(row.inactiveProfile)) {
    throw new ServiceUnavailableException('节日装饰配置暂时不可用。');
  }
  const { revision, festival, inactiveProfile, headerEnabled, footerEnabled, overlayEnabled,
    snowmenEnabled, trimScale, density, speed, lightsEnabled } = row;
  const active = { headerEnabled, footerEnabled, overlayEnabled, snowmenEnabled, trimScale, density, speed, lightsEnabled };
  return {
    revision, festival,
    profiles: festival === 'christmas'
      ? { christmas: active, 'spring-festival': inactiveProfile }
      : { christmas: inactiveProfile, 'spring-festival': active },
  };
}

function publicSettings({ revision, festival, profiles }: DecorProfileSettings): ChristmasDecorSettings {
  return { revision, festival, ...profiles[festival] };
}

function requireDeveloper(actor: AuthUser) {
  if (!canUseDeveloperCapability(actor, DEVELOPER_SETTINGS_MANAGE)) throw new ForbiddenException('当前职务没有管理开发者设置的权限');
}

@Injectable()
export class ChristmasDecorService {
  constructor(private readonly db: DatabaseService) {}

  private async read(db: Pick<DatabaseService, 'query'>, lock = false): Promise<DecorProfileSettings> {
    const { rows: [row] } = await db.query<DecorRow>(
      `SELECT ${columns} FROM christmas_decor_settings WHERE id = TRUE${lock ? ' FOR UPDATE' : ''}`,
    );
    return profilesFromRow(row);
  }

  async get(): Promise<ChristmasDecorSettings> { return publicSettings(await this.read(this.db)); }

  getProfiles(): Promise<DecorProfileSettings> { return this.read(this.db); }

  async updateProfiles(actor: AuthUser, dto: UpdateDecorProfilesDto): Promise<DecorProfileSettings> {
    requireDeveloper(actor);
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)
      || Object.keys(dto).some(key => !['expectedRevision', 'festival', 'profiles'].includes(key))
      || !integerInRange(dto.expectedRevision, 1, 2147483647) || !DECOR_FESTIVALS.includes(dto.festival)
      || (dto.profiles !== undefined && !isProfilePair(dto.profiles))) {
      throw new BadRequestException(invalidMessage);
    }
    return this.save(actor, dto.expectedRevision, before => ({
      festival: dto.festival, profiles: dto.profiles ?? before.profiles,
    }));
  }

  async update(actor: AuthUser, dto: UpdateChristmasDecorDto): Promise<ChristmasDecorSettings> {
    requireDeveloper(actor);
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)) throw new BadRequestException(invalidMessage);
    const { expectedRevision, festival, snowmenEnabled, ...choices } = dto;
    if (!integerInRange(expectedRevision, 1, 2147483647)
      || (festival !== undefined && !DECOR_FESTIVALS.includes(festival))
      || !isProfile({ ...choices, snowmenEnabled: snowmenEnabled === undefined ? false : snowmenEnabled })) {
      throw new BadRequestException(invalidMessage);
    }
    return publicSettings(await this.save(actor, expectedRevision, before => {
      // Legacy forms post the outgoing festival's settings even on a switch.
      if (festival && festival !== before.festival) return { festival, profiles: before.profiles };
      const current = before.profiles[before.festival];
      const profile = { ...choices, snowmenEnabled: snowmenEnabled ?? current.snowmenEnabled };
      return { festival: before.festival, profiles: { ...before.profiles, [before.festival]: profile } };
    }));
  }

  private async save(
    actor: AuthUser, expectedRevision: number,
    select: (before: DecorProfileSettings) => Omit<DecorProfileSettings, 'revision'>,
  ): Promise<DecorProfileSettings> {
    return this.db.transaction(async client => {
      const before = await this.read(client, true);
      if (before.revision !== expectedRevision) throw new ConflictException(conflictMessage);
      const { festival, profiles } = select(before);
      const changed = DECOR_FESTIVALS.filter(key => fields.some(field => profiles[key][field] !== before.profiles[key][field]));
      if (festival === before.festival && !changed.length) return before;
      const active = profiles[festival];
      const inactive = profiles[festival === 'christmas' ? 'spring-festival' : 'christmas'];
      const { rows: [saved] } = await client.query<DecorRow>(
        `UPDATE christmas_decor_settings SET header_enabled = $1, footer_enabled = $2, overlay_enabled = $3,
           trim_scale = $4, density = $5, speed = $6, lights_enabled = $7, snowmen_enabled = $8,
           festival = $9, inactive_profile = $10::jsonb, revision = revision + 1, updated_at = NOW(), updated_by = $11
         WHERE id = TRUE AND revision = $12 RETURNING ${columns}`,
        [active.headerEnabled, active.footerEnabled, active.overlayEnabled, active.trimScale,
          active.density, active.speed, active.lightsEnabled, active.snowmenEnabled, festival,
          JSON.stringify(inactive), actor.id, expectedRevision],
      );
      if (!saved) throw new ConflictException(conflictMessage);
      const after = profilesFromRow(saved);
      // Preserve the original flat audit snapshots. Include edits they cannot show in full.
      const additional = changed.filter(key => key !== before.festival || key !== after.festival);
      const details = {
        before: publicSettings(before), after: publicSettings(after),
        ...(additional.length && { profileChanges: Object.fromEntries(additional.map(key => [
          key, { before: before.profiles[key], after: after.profiles[key] },
        ])) }),
      };
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,details)
         VALUES($1,'developer.christmas_decor.update','christmas_decor_settings',$2::jsonb)`,
        [actor.id, JSON.stringify(details)],
      );
      return after;
    });
  }
}
