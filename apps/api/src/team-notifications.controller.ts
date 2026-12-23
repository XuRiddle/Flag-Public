import { BadRequestException, Body, CallHandler, Controller, Delete, ExecutionContext, Get, Header, Injectable, NestInterceptor, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { MAX_NOTIFICATION_IMAGES, MAX_NOTIFICATION_IMAGE_MIB, MAX_NOTIFICATION_IMAGE_SIZE, notificationImages, type UploadedNotificationImage } from './notification-images';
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
  @IsOptional() @IsDateString({ strict: true }) @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/) scheduledAt?: string;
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

class SaveNotificationImageSettingsDto {
  @IsInt() @Min(1) @Max(MAX_NOTIFICATION_IMAGE_MIB) maxImageMiB!: number;
  @IsInt() @Min(1) @Max(MAX_NOTIFICATION_IMAGE_MIB) maxTotalMiB!: number;
  @IsInt() @Min(1) @Max(2147483647) expectedRevision!: number;
}

const NotificationImageUpload = FilesInterceptor('images', MAX_NOTIFICATION_IMAGES, {
  limits: { files: MAX_NOTIFICATION_IMAGES, fileSize: MAX_NOTIFICATION_IMAGE_SIZE + 1, fields: 1, fieldSize: 100 * 1024 },
});

@Injectable()
class NotificationMultipartDraftInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.is('multipart/form-data')) {
      try {
        const { draft } = request.body;
        if (typeof draft !== 'string') throw new Error();
        const parsed: unknown = JSON.parse(draft);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        request.body = parsed;
      } catch {
        throw new BadRequestException('邮件草稿格式无效');
      }
    }
    return next.handle();
  }
}

@Controller('notifications')
@UseGuards(AppAuthGuard)
export class TeamNotificationsController {
  constructor(private readonly notifications: TeamNotificationsService) {}
  @Get('context') context(@CurrentUser() actor: AuthUser) { return this.notifications.context(actor); }
  @Get('image-settings')
  @Header('Cache-Control', 'no-store')
  imageSettings() { return this.notifications.imageSettings(); }
  @Patch('image-settings')
  @Roles('admin')
  saveImageSettings(@CurrentUser() actor: AuthUser, @Body() dto: SaveNotificationImageSettingsDto) {
    return this.notifications.saveImageSettings(actor, dto);
  }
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
  @Post('preview')
  @UseInterceptors(NotificationImageUpload, NotificationMultipartDraftInterceptor)
  preview(@CurrentUser() actor: AuthUser, @Body() dto: NotificationDraftDto, @UploadedFiles() files?: UploadedNotificationImage[]) {
    return this.notifications.preview(actor, dto, notificationImages(files));
  }
  @Post()
  @UseInterceptors(NotificationImageUpload, NotificationMultipartDraftInterceptor)
  send(@CurrentUser() actor: AuthUser, @Body() dto: SubmitNotificationDto, @UploadedFiles() files?: UploadedNotificationImage[]) {
    return this.notifications.send(actor, dto, notificationImages(files));
  }
  @Get() list(@CurrentUser() actor: AuthUser, @Query('box') box = 'sent', @Query('page', new ParseIntPipe({ optional: true })) page = 1) {
    if (page < 1 || page > 10000) throw new BadRequestException('无效页码');
    return this.notifications.list(actor, box, page);
  }
  @Get(':id/images/:position')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async image(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('position', ParseIntPipe) position: number) {
    const image = await this.notifications.image(actor, id, position);
    return new StreamableFile(image.content, { type: image.contentType, length: image.content.length });
  }
  @Get(':id') detail(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.detail(actor, id); }
  @Post(':id/acknowledge') acknowledge(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.acknowledge(actor, id); }
  @Post(':id/retry') retry(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.notifications.retry(actor, id); }
  @Post(':id/cancel') cancelScheduled(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.cancelScheduled(actor, id);
  }
}
