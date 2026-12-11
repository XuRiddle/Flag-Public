import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { CRIMSON_LOGIN_STYLES, type LoginAppearanceSettings, type UpdateLoginAppearanceDto } from './login-appearance.dto';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { canUseDeveloperCapability } from './system-access';
import type { AuthUser } from './types';

const columns = `revision, crimson_style AS "crimsonStyle", dawn_style AS "dawnStyle",
  mini_poster_motion_enabled AS "miniPosterMotionEnabled"`;
const conflictMessage = '登录页外观已被其他开发者修改，请重新读取后保存。';
const requiredFields = ['expectedRevision', 'crimsonStyle', 'dawnStyle'];
const allowedFields = new Set([...requiredFields, 'miniPosterMotionEnabled']);

@Injectable()
export class LoginAppearanceService {
  constructor(private readonly db: DatabaseService) {}

  private async read(db: Pick<DatabaseService, 'query'> = this.db, lock = false): Promise<LoginAppearanceSettings> {
    const { rows: [settings] } = await db.query<LoginAppearanceSettings>(
      `SELECT ${columns} FROM login_appearance_settings WHERE id = TRUE${lock ? ' FOR UPDATE' : ''}`,
    );
    if (!settings) throw new ServiceUnavailableException('登录页外观配置暂时不可用。');
    // Both endpoints expose only visual choices and their concurrency revision.
    const { revision, crimsonStyle, dawnStyle, miniPosterMotionEnabled } = settings;
    return { revision, crimsonStyle, dawnStyle, miniPosterMotionEnabled };
  }

  get(): Promise<LoginAppearanceSettings> { return this.read(); }

  async update(actor: AuthUser, dto: UpdateLoginAppearanceDto): Promise<LoginAppearanceSettings> {
    if (!canUseDeveloperCapability(actor, DEVELOPER_SETTINGS_MANAGE)) throw new ForbiddenException('当前职务没有管理开发者设置的权限');
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)
      || Object.keys(dto).some(key => !allowedFields.has(key))
      || !requiredFields.every(key => Object.hasOwn(dto, key))) {
      throw new BadRequestException('请提供完整的登录页外观配置，不接受其他字段。');
    }
    if (!Number.isSafeInteger(dto.expectedRevision) || dto.expectedRevision < 1 || dto.expectedRevision > 2147483647
      || !CRIMSON_LOGIN_STYLES.includes(dto.crimsonStyle) || dto.dawnStyle !== 'group-static'
      || (dto.miniPosterMotionEnabled !== undefined && typeof dto.miniPosterMotionEnabled !== 'boolean')) {
      throw new BadRequestException('登录页外观参数无效，请检查已开放的样式和小程序海报动效开关。');
    }
    return this.db.transaction(async client => {
      const before = await this.read(client, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException(conflictMessage);
      const miniPosterMotionEnabled = dto.miniPosterMotionEnabled ?? before.miniPosterMotionEnabled;
      if (before.crimsonStyle === dto.crimsonStyle && before.dawnStyle === dto.dawnStyle
        && before.miniPosterMotionEnabled === miniPosterMotionEnabled) return before;
      const { rows: [saved] } = await client.query<LoginAppearanceSettings>(
        `UPDATE login_appearance_settings SET crimson_style = $1, dawn_style = $2, mini_poster_motion_enabled = $3,
           revision = revision + 1, updated_at = NOW(), updated_by = $4
         WHERE id = TRUE AND revision = $5 RETURNING ${columns}`,
        [dto.crimsonStyle, dto.dawnStyle, miniPosterMotionEnabled, actor.id, dto.expectedRevision],
      );
      if (!saved) throw new ConflictException(conflictMessage);
      const after = { revision: saved.revision, crimsonStyle: saved.crimsonStyle, dawnStyle: saved.dawnStyle, miniPosterMotionEnabled: saved.miniPosterMotionEnabled };
      await client.query(
        `INSERT INTO audit_logs(actor_id,action,entity_type,details)
         VALUES($1,'developer.login_appearance.update','login_appearance_settings',$2::jsonb)`,
        [actor.id, JSON.stringify({ before, after })],
      );
      return after;
    });
  }
}
