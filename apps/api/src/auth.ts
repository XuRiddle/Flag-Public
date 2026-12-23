import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  HttpException,
  HttpStatus,
  Post,
  Patch,
  Get,
  SetMetadata,
  UseGuards,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { compare, hash } from 'bcryptjs';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { DatabaseService } from './database.service';
import {
  AuthorizationService,
  CAPABILITIES_KEY,
  type CapabilityCode,
  type DeveloperCapability,
} from './authorization';
import {
  DUMMY_PASSWORD_HASH,
  newPasswordPolicyError,
  nextFailedLoginState,
} from './auth-security';
import type { AuthenticatedRequest, AuthUser, MemberType, UiColorMode, UiFontSize, UiTheme, UserRole } from './types';
import { observerRequestAllowed } from './observer-policy';
import { canUseDeveloperCapability, isSystemDeveloper } from './system-access';

const UI_THEMES: UiTheme[] = ['crimson-documentary', 'dawn-formation', 'minimal'];
const UI_COLOR_MODES: UiColorMode[] = ['light', 'dark', 'auto', 'system'];
const UI_FONT_SIZES: UiFontSize[] = ['small', 'smaller', 'default', 'larger', 'large'];

class LoginDto {
  @IsString()
  @MinLength(3)
  @MaxLength(50)
  username!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(100)
  password!: string;
}

class ChangePasswordDto {
  @IsString() @MinLength(6) @MaxLength(100) currentPassword!: string;
  @IsString() @MinLength(8) @MaxLength(100) newPassword!: string;
}

export class UpdatePreferencesDto {
  @IsOptional()
  @IsString()
  @IsIn(UI_THEMES)
  uiTheme?: UiTheme;

  @IsOptional()
  @IsString()
  @IsIn(UI_COLOR_MODES)
  uiColorMode?: UiColorMode;

  @IsOptional()
  @IsString()
  @IsIn(UI_FONT_SIZES)
  uiFontSize?: UiFontSize;
}

interface AppearanceRow {
  ui_theme: UiTheme;
  ui_color_mode: UiColorMode;
  ui_font_size: UiFontSize;
}

function appearanceFor(row: AppearanceRow) {
  return { uiTheme: row.ui_theme, uiColorMode: row.ui_color_mode, uiFontSize: row.ui_font_size };
}

interface UserRow extends AppearanceRow {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  role: UserRole;
  member_type: MemberType;
  org_unit: string | null;
  is_active: boolean;
  account_expired: boolean;
  must_change_password: boolean;
  auth_version: number;
  failed_login_attempts: number;
  last_failed_login_at: Date | null;
  locked_until: Date | null;
  system_access_level: 'TEAM' | 'DEVELOPER';
}

// Some isolated tests inject the older minimal authorization fixture; the
// production service always returns the full, live appointment projection.
async function authorizationFor(service: AuthorizationService, row: Pick<UserRow, 'id' | 'role' | 'system_access_level'>) {
  if (typeof service.resolveAccess === 'function') return service.resolveAccess(row.id, row.role, row.system_access_level);
  return { role: row.role, capabilities: await service.getGlobalCapabilities(row.id, row.role) };
}

export const ROLE_KEY = 'roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLE_KEY, roles);
const SYSTEM_DEVELOPER_KEY = 'systemDeveloper';
export const RequireSystemDeveloper = () => SetMetadata(SYSTEM_DEVELOPER_KEY, true);
export const RequireDeveloperCapability = (capability: DeveloperCapability) => SetMetadata(SYSTEM_DEVELOPER_KEY, capability);
const OBSERVER_SELF_SERVICE_KEY = 'observerSelfService';
const OBSERVER_PUBLIC_READ_KEY = 'observerPublicRead';
// Only explicitly projected public data may cross the visitor boundary.
export const AllowObserverRead = () => SetMetadata(OBSERVER_PUBLIC_READ_KEY, true);
// 仅用于以 CurrentUser 为目标的外观、密码和个人界面状态接口。
export const AllowObserverSelfService = () => SetMetadata(OBSERVER_SELF_SERVICE_KEY, true);
export const ALLOW_PASSWORD_CHANGE_REQUIRED_KEY = 'allowPasswordChangeRequired';
export const AllowPasswordChangeRequired = () => SetMetadata(ALLOW_PASSWORD_CHANGE_REQUIRED_KEY, true);

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.user;
  },
);

@Injectable()
export class AppAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly db: DatabaseService,
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new UnauthorizedException('请先登录');

    let payload: { sub: string; ver?: number };
    try {
      payload = await this.jwt.verifyAsync<{ sub: string; ver?: number }>(token);
    } catch {
      throw new UnauthorizedException('登录已失效，请重新登录');
    }

    const result = await this.db.query<UserRow>(
      `SELECT id, username, password_hash, display_name, role, member_type,
              org_unit, is_active, must_change_password, auth_version,
              failed_login_attempts, last_failed_login_at, locked_until, ui_theme, ui_color_mode, ui_font_size, system_access_level,
              (NOT account_permanent AND left_on < (NOW() AT TIME ZONE 'Asia/Shanghai')::date) AS account_expired
       FROM users WHERE id = $1`,
      [payload.sub],
    );
    const row = result.rows[0];
    if (!row?.is_active) throw new UnauthorizedException('账号不可用');
    if (row.account_expired) throw new UnauthorizedException('账号已到离队期限，请联系管理员延长有效期');
    const tokenVersion = payload.ver ?? 1;
    if (tokenVersion !== row.auth_version) {
      throw new UnauthorizedException('密码已更新，请使用新密码重新登录');
    }
    if (row.role === 'observer' && !observerRequestAllowed(request.method,
      this.reflector.get<boolean>(OBSERVER_SELF_SERVICE_KEY, context.getHandler()) === true,
      this.reflector.get<boolean>(OBSERVER_PUBLIC_READ_KEY, context.getHandler()) === true)) {
      throw new ForbiddenException('参观者账号仅可查看队伍概况、基本名录与训练安排，不能访问个人业务资料或修改业务数据');
    }
    const allowPasswordChangeRequired = this.reflector.getAllAndOverride<boolean>(
      ALLOW_PASSWORD_CHANGE_REQUIRED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (row.must_change_password && !allowPasswordChangeRequired) {
      throw new ForbiddenException('首次登录必须先修改初始密码，完成后才能使用其他功能');
    }

    const access = await authorizationFor(this.authorization, row);
    const capabilities = access.capabilities;
    request.user = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      ...access,
      role: access.role,
      memberType: row.member_type,
      orgUnit: row.org_unit,
      capabilities,
      systemAccessLevel: row.system_access_level,
      mustChangePassword: row.must_change_password,
      ...appearanceFor(row),
    };

    const developerAccess = this.reflector.getAllAndOverride<true | DeveloperCapability>(
      SYSTEM_DEVELOPER_KEY, [context.getHandler(), context.getClass()],
    );
    if (developerAccess === true && !isSystemDeveloper(request.user)) {
      throw new ForbiddenException('此功能仅向平台开发者开放');
    }
    if (typeof developerAccess === 'string' && !canUseDeveloperCapability(request.user, developerAccess)) {
      throw new ForbiddenException('当前职务缺少此功能的权限');
    }

    const allowedRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowedRoles && !allowedRoles.includes(request.user.role)) {
      throw new ForbiddenException('当前账号无权执行此操作');
    }
    const requiredCapabilities = this.reflector.getAllAndOverride<CapabilityCode[]>(CAPABILITIES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredCapabilities?.some((capability) => !capabilities.includes(capability))) {
      throw new ForbiddenException('当前账号缺少执行此操作所需的权限');
    }
    return true;
  }
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly authorization: AuthorizationService,
  ) {}

  async login(dto: LoginDto) {
    const result = await this.db.query<UserRow>(
      `SELECT id, username, password_hash, display_name, role, member_type,
              org_unit, is_active, must_change_password, auth_version,
              failed_login_attempts, last_failed_login_at, locked_until, ui_theme, ui_color_mode, ui_font_size, system_access_level,
              (NOT account_permanent AND left_on < (NOW() AT TIME ZONE 'Asia/Shanghai')::date) AS account_expired
       FROM users WHERE username = $1`,
      [dto.username.trim()],
    );
    const row = result.rows[0];
    if (row?.locked_until && row.locked_until.getTime() > Date.now()) {
      throw this.lockedException(row.locked_until);
    }

    const passwordMatches = await compare(dto.password, row?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!row?.is_active || !passwordMatches) {
      const lockedUntil = row?.is_active ? await this.recordFailedLogin(row.id) : null;
      if (lockedUntil) throw this.lockedException(lockedUntil);
      throw new UnauthorizedException('账号或密码错误');
    }

    if (row.account_expired) throw new UnauthorizedException('账号已到离队期限，请联系管理员延长有效期');
    await this.db.query(
      `UPDATE users SET last_login_at = NOW(), failed_login_attempts = 0,
              last_failed_login_at = NULL, locked_until = NULL
       WHERE id = $1`,
      [row.id],
    );
    const access = await authorizationFor(this.authorization, row);
    const capabilities = access.capabilities;
    const user: AuthUser = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      ...access,
      role: access.role,
      memberType: row.member_type,
      orgUnit: row.org_unit,
      capabilities,
      systemAccessLevel: row.system_access_level,
      mustChangePassword: row.must_change_password,
      ...appearanceFor(row),
    };
    return {
      accessToken: await this.jwt.signAsync({ sub: row.id, role: user.role, ver: row.auth_version }),
      user: { ...user, mustChangePassword: row.must_change_password },
      mustChangePassword: row.must_change_password,
    };
  }

  async changePassword(user: AuthUser, dto: ChangePasswordDto) {
    const result = await this.db.query<{ password_hash: string; auth_version: number }>(
      'SELECT password_hash, auth_version FROM users WHERE id = $1',
      [user.id],
    );
    if (!result.rows[0] || !(await compare(dto.currentPassword, result.rows[0].password_hash))) {
      throw new UnauthorizedException('当前密码不正确');
    }
    if (await compare(dto.newPassword, result.rows[0].password_hash)) {
      throw new ForbiddenException('新密码不能与当前密码相同');
    }
    this.validateNewPassword(dto.newPassword, user.username);
    const passwordHash = await hash(dto.newPassword, 12);
    const authVersion = await this.db.transaction(async (client) => {
      const updated = await client.query<{ auth_version: number }>(
        `UPDATE users SET password_hash = $1, must_change_password = FALSE,
             auth_version = auth_version + 1, failed_login_attempts = 0,
             last_failed_login_at = NULL, locked_until = NULL, updated_at = NOW()
         WHERE id = $2 RETURNING auth_version`,
        [passwordHash, user.id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id)
         VALUES ($1, 'auth.password_change', 'user', $1)`,
        [user.id],
      );
      return updated.rows[0].auth_version;
    });
    return {
      message: '密码已更新，其他设备上的旧登录已失效',
      accessToken: await this.jwt.signAsync({ sub: user.id, role: user.role, ver: authVersion }),
    };
  }

  async updatePreferences(user: AuthUser, dto: UpdatePreferencesDto) {
    if (dto.uiTheme === undefined && dto.uiColorMode === undefined && dto.uiFontSize === undefined) {
      throw new BadRequestException('请选择界面皮肤、日夜模式或字号');
    }
    if (dto.uiTheme !== undefined && !UI_THEMES.includes(dto.uiTheme)) throw new BadRequestException('界面皮肤无效');
    if (dto.uiColorMode !== undefined && !UI_COLOR_MODES.includes(dto.uiColorMode)) throw new BadRequestException('日夜模式无效');
    if (dto.uiFontSize !== undefined && !UI_FONT_SIZES.includes(dto.uiFontSize)) throw new BadRequestException('界面字号无效');
    const preferences = await this.db.transaction(async (client) => {
      const result = await client.query<AppearanceRow>(
        `UPDATE users
         SET ui_theme = COALESCE($1, ui_theme), ui_color_mode = COALESCE($2, ui_color_mode),
             ui_font_size = COALESCE($3, ui_font_size), updated_at = NOW()
         WHERE id = $4
         RETURNING ui_theme, ui_color_mode, ui_font_size`,
        [dto.uiTheme ?? null, dto.uiColorMode ?? null, dto.uiFontSize ?? null, user.id],
      );
      if (!result.rows[0]) throw new UnauthorizedException('账号不可用');
      const saved = appearanceFor(result.rows[0]);
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'auth.ui_theme_update', 'user', $1, $2::jsonb)`,
        [user.id, JSON.stringify(saved)],
      );
      return saved;
    });
    return { message: '外观偏好已保存', ...preferences };
  }

  private validateNewPassword(password: string, username: string) {
    const error = newPasswordPolicyError(password, username);
    if (error) throw new BadRequestException(error);
  }

  private async recordFailedLogin(userId: string) {
    return this.db.transaction(async (client) => {
      const result = await client.query<{
        failed_login_attempts: number;
        last_failed_login_at: Date | null;
      }>(
        `SELECT failed_login_attempts, last_failed_login_at
         FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      if (!result.rows[0]) return null;
      const now = new Date();
      const previous = result.rows[0];
      const { attempts, lockedUntil } = nextFailedLoginState(
        previous.failed_login_attempts,
        previous.last_failed_login_at,
        now,
      );
      await client.query(
        `UPDATE users SET failed_login_attempts = $1, last_failed_login_at = $2,
                locked_until = $3, updated_at = NOW()
         WHERE id = $4`,
        [attempts, now, lockedUntil, userId],
      );
      if (lockedUntil) {
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'auth.account_locked', 'user', $1, $2::jsonb)`,
          [userId, JSON.stringify({ failedAttempts: attempts, lockedUntil: lockedUntil.toISOString() })],
        );
      }
      return lockedUntil;
    });
  }

  private lockedException(lockedUntil: Date) {
    const remainingMinutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60_000));
    return new HttpException(
      `登录失败次数过多，账号已临时锁定，请在 ${remainingMinutes} 分钟后重试或联系管理员`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Get('me')
  @AllowObserverRead()
  @UseGuards(AppAuthGuard)
  @AllowPasswordChangeRequired()
  async me(@CurrentUser() user: AuthUser) {
    return { user };
  }

  @Patch('password')
  @AllowObserverSelfService()
  @UseGuards(AppAuthGuard)
  @AllowPasswordChangeRequired()
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user, dto);
  }

  @Patch('preferences')
  @AllowObserverSelfService()
  @UseGuards(AppAuthGuard)
  updatePreferences(@CurrentUser() user: AuthUser, @Body() dto: UpdatePreferencesDto) {
    return this.auth.updatePreferences(user, dto);
  }
}
