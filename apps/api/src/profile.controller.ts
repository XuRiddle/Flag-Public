import { canReadTeam } from './observer-policy';
import { BadRequestException, Body, ConflictException, Controller, Get, GoneException, Header, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, ValidateIf } from 'class-validator';
import { AllowObserverRead, AllowObserverSelfService, AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { COLLEGES, type College } from './volunteer-policy';
import type { AuthUser } from './types';
import { measurementsSelect, PersonalInfoDto, personalInfoKeys, savePersonalInfo } from './personal-info.dto';

class UpdateOwnProfileDto extends PersonalInfoDto {
  @ValidateIf((_dto, value) => value !== undefined) @IsIn(COLLEGES) college?: College;
  @ValidateIf((dto: UpdateOwnProfileDto) => dto.college !== undefined || dto.expectedRevision !== undefined)
  @IsInt() @Min(0) expectedRevision?: number;
}
class RequestCollegeDto {
  @IsIn(COLLEGES) college!: College;
  @IsInt() @Min(0) expectedRevision!: number;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
class ReviewCollegeDto {
  @IsIn(['APPROVED', 'REJECTED']) decision!: 'APPROVED' | 'REJECTED';
  @ValidateIf((dto: ReviewCollegeDto) => dto.decision === 'REJECTED' || dto.note !== undefined)
  @IsString() @MaxLength(300) note?: string;
}

@Controller('profile')
@UseGuards(AppAuthGuard)
export class ProfileController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @AllowObserverRead()
  @Header('Cache-Control', 'no-store')
  async own(@CurrentUser() user: AuthUser) {
    const profile = (await this.db.query(`SELECT id,username,display_name AS "displayName",student_no AS "studentNo",
      grade_label AS "gradeLabel",org_unit AS "orgUnit",college,college_revision AS "collegeRevision",phone,email,
      ${measurementsSelect('u')} FROM users u WHERE id=$1`, [user.id])).rows[0];
    return { ...profile, colleges: COLLEGES, requests: (await this.requests(user)).filter((r) => r.userId === user.id) };
  }

  @Patch()
  @AllowObserverSelfService()
  async updateOwn(@CurrentUser() user: AuthUser, @Body() dto: UpdateOwnProfileDto) {
    const keys = personalInfoKeys.filter((key) => dto[key] !== undefined);
    if (!keys.length && dto.college === undefined) throw new BadRequestException('请至少修改一项个人资料');
    await this.db.transaction(async (client) => {
      if (dto.college !== undefined) {
        // Match semester activation's lock order before the college-sync trigger locks memberships.
        await client.query("SELECT id FROM semesters WHERE status<>'CLOSED' ORDER BY id FOR SHARE");
        const current = (await client.query('SELECT college,college_revision FROM users WHERE id=$1 FOR UPDATE', [user.id])).rows[0];
        if (current.college_revision !== dto.expectedRevision) throw new ConflictException('书院信息已变更，请刷新个人资料');
        if (current.college !== dto.college) {
          await client.query('UPDATE users SET college=$2,updated_at=NOW() WHERE id=$1', [user.id, dto.college]);
          await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
            VALUES ($1,'profile.college.update','user',$1,$2::jsonb)`, [user.id, JSON.stringify({ previousCollege: current.college, college: dto.college })]);
        }
      }
      await savePersonalInfo(client, user.id, dto);
      if (keys.length) await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES ($1,$2,'user',$1,$3::jsonb)`, [user.id, keys.every((key) => key === 'phone' || key === 'email') ? 'profile.contacts.update' : 'profile.personal_info.update', JSON.stringify(Object.fromEntries(keys.map((key) => [key, dto[key]])))]);
    });
    return { message: dto.college !== undefined ? '书院信息已保存，立即生效，无需审批' : '个人资料已保存，无需审批', approvalRequired: false };
  }

  @Get('college-requests')
  @AllowObserverRead()
  async requests(@CurrentUser() user: AuthUser) {
    return (await this.db.query(`SELECT r.id,r.user_id AS "userId",u.display_name AS "displayName",u.username,
      r.previous_college AS "previousCollege",r.requested_college AS "requestedCollege",u.college AS "currentCollege",
      r.reason,r.status,r.review_note AS "reviewNote",r.created_at AS "createdAt",r.reviewed_at AS "reviewedAt",
      reviewer.display_name AS "reviewedByName",r.expected_revision<>u.college_revision AS stale
      FROM college_change_requests r JOIN users u ON u.id=r.user_id LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by
      WHERE ($2::boolean OR r.user_id=$1) ORDER BY (r.status='PENDING') DESC,r.created_at DESC LIMIT 500`, [user.id, canReadTeam(user)])).rows;
  }

  @Post('college-requests')
  @AllowObserverSelfService()
  async requestCollege(@CurrentUser() user: AuthUser, @Body() dto: RequestCollegeDto) {
    // Older clients use this URL; they now save immediately and create no approval item.
    return this.updateOwn(user, { college: dto.college, expectedRevision: dto.expectedRevision });
  }

  @Post('college-requests/:id/cancel')
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    throw new GoneException('书院审批流程已取消，请在个人设置直接保存书院');
  }

  @Post('college-requests/:id/review')
  @Roles('admin')
  async review(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewCollegeDto) {
    throw new GoneException('书院审批流程已取消，本人保存后立即生效');
  }
}
