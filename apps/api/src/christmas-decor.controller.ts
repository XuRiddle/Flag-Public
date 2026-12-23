import { Body, Controller, Get, Header, Inject, Patch, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser, RequireDeveloperCapability } from './auth';
import { DEVELOPER_SETTINGS_MANAGE } from './authorization';
import { UpdateChristmasDecorDto, UpdateDecorProfilesDto } from './christmas-decor.dto';
import { ChristmasDecorService } from './christmas-decor.service';
import type { AuthUser } from './types';

@Controller('public/christmas-decor')
export class ChristmasDecorPublicController {
  constructor(@Inject(ChristmasDecorService) private readonly decor: ChristmasDecorService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.decor.get(); }
}

@Controller('developer/christmas-decor')
@UseGuards(AppAuthGuard)
@RequireDeveloperCapability(DEVELOPER_SETTINGS_MANAGE)
export class ChristmasDecorDeveloperController {
  constructor(@Inject(ChristmasDecorService) private readonly decor: ChristmasDecorService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.decor.get(); }

  @Patch()
  @Header('Cache-Control', 'no-store')
  update(@CurrentUser() actor: AuthUser, @Body() dto: UpdateChristmasDecorDto) {
    return this.decor.update(actor, dto);
  }

  @Get('profiles')
  @Header('Cache-Control', 'no-store')
  getProfiles() { return this.decor.getProfiles(); }

  @Patch('profiles')
  @Header('Cache-Control', 'no-store')
  updateProfiles(@CurrentUser() actor: AuthUser, @Body() dto: UpdateDecorProfilesDto) {
    return this.decor.updateProfiles(actor, dto);
  }
}
