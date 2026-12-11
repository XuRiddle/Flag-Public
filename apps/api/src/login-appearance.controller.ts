import { Body, Controller, Get, Header, Inject, Patch, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser, RequireDeveloperCapability } from './auth';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { UpdateLoginAppearanceDto } from './login-appearance.dto';
import { LoginAppearanceService } from './login-appearance.service';
import type { AuthUser } from './types';

@Controller('public/login-appearance')
export class LoginAppearancePublicController {
  constructor(@Inject(LoginAppearanceService) private readonly appearance: LoginAppearanceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.appearance.get(); }
}

@Controller('developer/login-appearance')
@UseGuards(AppAuthGuard)
@RequireDeveloperCapability(DEVELOPER_SETTINGS_MANAGE)
export class LoginAppearanceDeveloperController {
  constructor(@Inject(LoginAppearanceService) private readonly appearance: LoginAppearanceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.appearance.get(); }

  @Patch()
  @Header('Cache-Control', 'no-store')
  update(@CurrentUser() actor: AuthUser, @Body() dto: UpdateLoginAppearanceDto) {
    return this.appearance.update(actor, dto);
  }
}
