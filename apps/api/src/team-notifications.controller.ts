import { Body, Controller, Delete, Get, Header, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, UseGuards, BadRequestException } from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { AppAuthGuard, CurrentUser } from './auth';
import { REMINDER_SOURCES, type ReminderSource } from './notification-policy';
import { TeamNotificationsService } from './team-notifications.service';
import type { AuthUser } from './types';

export class NotificationDraftDto {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) recipientIds?: string[];
  @IsOptional() @IsString() @MaxLength(120) @Matches(/^[^\r\n]*$/) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) body?: string;
  @IsOptional() @IsString() @MaxLength(120) @Matches(/^[^\r\n]*$/) customTitle?: string;
  @IsOptional() @IsString() @MaxLength(4000) supplement?: string;
  // Accept cached clients' channel fields; the service always sends normal email.
  @IsOptional() @IsBoolean() urgent?: boolean;
  @IsOptional() @IsBoolean() email?: boolean;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/) dueAt?: string;
  @IsOptional() @IsIn(REMINDER_SOURCES) sourceType?: ReminderSource;
  @IsOptional() @IsUUID() sourceId?: string;
}
class SaveNotificationTemplateDto {
  @IsString() @MaxLength(60) @Matches(/^[^\r\n]+$/) name!: string;
  @IsString() @MaxLength(120) @Matches(/^[^\r\n]*$/) title!: string;
  @IsString() @MaxLength(4000) body!: string;
}
class SubmitNotificationDto extends NotificationDraftDto {
  @IsUUID() requestId!: string;
  @IsString() @Matches(/^[a-f0-9]{64}$/) previewHash!: string;
}

@Controller('notifications')
@UseGuards(AppAuthGuard)
export class TeamNotificationsController {
  constructor(private readonly notifications: TeamNotificationsService) {}
  @Get('context') context(@CurrentUser() actor: AuthUser) { return this.notifications.context(actor); }
  @Get('remindable') remindable(@CurrentUser() actor: AuthUser,
    @Query('sessionId', new ParseUUIDPipe({ optional: true })) sessionId?: string) { return this.notifications.remindable(actor, sessionId); }
  @Get('templates')
  @Header('Cache-Control', 'no-store')
  templates(@CurrentUser() actor: AuthUser) { return this.notifications.templates(actor); }
  @Post('templates') saveTemplate(@CurrentUser() actor: AuthUser, @Body() dto: SaveNotificationTemplateDto) {
    return this.notifications.saveTemplate(actor, dto);
  }
  @Delete('templates/:id') deleteTemplate(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.deleteTemplate(actor, id);
  }
  @Post('preview') preview(@CurrentUser() actor: AuthUser, @Body() dto: NotificationDraftDto) { return this.notifications.preview(actor, dto); }
  @Post() send(@CurrentUser() actor: AuthUser, @Body() dto: SubmitNotificationDto) { return this.notifications.send(actor, dto); }
  @Get() list(@CurrentUser() actor: AuthUser, @Query('box') box = 'sent', @Query('page', new ParseIntPipe({ optional: true })) page = 1) {
    if (page < 1 || page > 10000) throw new BadRequestException('无效页码');
    return this.notifications.list(actor, box, page);
  }
  @Get(':id') detail(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.detail(actor, id); }
  @Post(':id/acknowledge') acknowledge(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.acknowledge(actor, id); }
  @Post(':id/retry') retry(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.retry(actor, id); }
}
