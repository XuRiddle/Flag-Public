import { Body, Controller, Get, Header, Inject, Patch, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser, RequireDeveloperCapability } from './auth';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { UpdateSeasonalEffectsDto } from './seasonal-effects.dto';
import { SeasonalEffectsService } from './seasonal-effects.service';
import type { AuthUser } from './types';

@Controller('public/seasonal-effects')
export class SeasonalEffectsPublicController {
  constructor(@Inject(SeasonalEffectsService) private readonly effects: SeasonalEffectsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.effects.get(); }
}

@Controller('developer/seasonal-effects')
@UseGuards(AppAuthGuard)
@RequireDeveloperCapability(DEVELOPER_SETTINGS_MANAGE)
export class SeasonalEffectsDeveloperController {
  constructor(@Inject(SeasonalEffectsService) private readonly effects: SeasonalEffectsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.effects.get(); }

  @Patch()
  @Header('Cache-Control', 'no-store')
  update(@CurrentUser() actor: AuthUser, @Body() dto: UpdateSeasonalEffectsDto) {
    return this.effects.update(actor, dto);
  }
}
