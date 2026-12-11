import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { RequireCapabilities } from './authorization';
import { RegistrationService } from './registration.service';
import { RegistrationCredentialsDto, RegistrationListDto, RegistrationSettingsDto, ResetRegistrationPasswordDto, ReviewRegistrationDto, ReviseRegistrationDto, SubmitRegistrationDto } from './registration.dto';
import type { AuthUser } from './types';

@Controller('registration')
export class RegistrationController {
  constructor(private readonly registration: RegistrationService) {}

  @Get('options')
  @Header('Cache-Control', 'no-store')
  options() { return this.registration.options(); }

  @Post()
  @Header('Cache-Control', 'no-store')
  submit(@Body() dto: SubmitRegistrationDto, @Req() request: Request) {
    return this.registration.submit(dto, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }

  @Post('status')
  @Header('Cache-Control', 'no-store')
  status(@Body() dto: RegistrationCredentialsDto, @Req() request: Request) {
    return this.registration.status(dto, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }

  @Post('revise')
  @Header('Cache-Control', 'no-store')
  revise(@Body() dto: ReviseRegistrationDto, @Req() request: Request) {
    return this.registration.revise(dto, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }
}

@Controller('registration/admin')
@UseGuards(AppAuthGuard)
@RequireCapabilities('member.manage', 'organization.structure.manage')
export class RegistrationAdminController {
  constructor(private readonly registration: RegistrationService) {}

  @Get('context')
  @RequireCapabilities('member.read.managed')
  context(@CurrentUser() actor:AuthUser) { return this.registration.adminContext(actor); }

  @Get()
  @RequireCapabilities('member.read.managed')
  @Header('Cache-Control', 'no-store')
  list(@CurrentUser() actor:AuthUser,@Query() dto: RegistrationListDto) { return this.registration.list(dto,actor); }

  @Patch('settings')
  settings(@CurrentUser() actor: AuthUser, @Body() dto: RegistrationSettingsDto) {
    return this.registration.setSettings(actor, dto);
  }

  @Post(':id/review')
  review(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewRegistrationDto) {
    return this.registration.review(actor, id, dto);
  }

  @Post(':id/reset-password')
  @Header('Cache-Control', 'no-store')
  reset(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetRegistrationPasswordDto) {
    return this.registration.resetPassword(actor, id, dto.expectedRevision);
  }
}
