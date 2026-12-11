import {
  BadRequestException,
  Body,
  ConflictException,
  ForbiddenException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { hash } from 'bcryptjs';
import { Transform } from 'class-transformer';
import ExcelJS from 'exceljs';
import { randomBytes } from 'node:crypto';
import {
  ArrayMaxSize,
  ArrayUnique,
  ValidateIf,
  IsBoolean,
  IsDateString,
  IsEmail,
  Equals,
  IsIn,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { DatabaseError, PoolClient } from 'pg';
import { assertAdministratorAvailable, lockAdministratorAvailability } from './administrator-availability';
import { RequireCapabilities, AuthorizationService } from './authorization';
import { OrganizationAccessService, isGlobalCapability, assertGlobalCapability } from './organization-access';
import { resolveOrganizationSelection, syncMemberDepartmentSelection, assertOrganizationSelectionDelegable, assertDepartmentOperation, ensureTeamAdminAppointment, organizationSelectionChangesAppointments, type OrganizationSelection } from './organization-directory';
import { isSystemDeveloper } from './system-access';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import { COLLEGES, type College } from './volunteer-policy';
import { ScoringSummaryService } from './scoring-summary.service';
import { dutyGroupFromOrganizationUnit, DUTY_GROUPS, POSITION_CODES, organizationProfileError, organizationUnitLabel, type DutyGroup, type PositionCode } from './organization-policy';
import { addLegacyTrainingReadPosition, endIneligibleSquadAssignments, replaceMemberPositions } from './member-organization';
import { reserveTypeForSemester, twoYearsAfter } from './member-profile-policy';
import type { AuthUser, MemberType, UserRole } from './types';
import { assertMeasurementFormats, MeasurementsDto, MEASUREMENT_COLUMNS, measurementKeys, measurementsSelect, personalInfoValues, savePersonalInfo } from './personal-info.dto';
import { normalizeImportedPersonalInfo, resolveImportColumns, type ImportedPersonalInfo } from './member-import';
import { openDepartureSql } from './member-departure';

class DepartMemberDto {
  @Equals('确认离队') confirmation!: string;
  @IsUUID() semesterId!: string;
  @IsDateString() expectedUpdatedAt!: string;
}

class ReactivateMemberDto {
  @IsUUID() departureId!: string;
}

const roles = ['member', 'admin', 'observer'] as const;
const memberTypes = ['reserve_first', 'reserve_second', 'formal', 'retained', 'retired'] as const;

const NullableText = () => Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() || null : value);

export class CreateMemberDto extends MeasurementsDto {
  @NullableText() @IsOptional() @IsIn(COLLEGES) college?: College | null;
  @IsOptional() @IsIn(DUTY_GROUPS) dutyGroup?: DutyGroup | null;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsString({ each:true }) @MinLength(1,{each:true}) @MaxLength(40,{each:true}) positionCodes?: PositionCode[];
  @IsOptional() @IsUUID() primaryDepartmentId?: string | null;
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean() accountPermanent?: boolean;

  @IsString() @MinLength(3) @MaxLength(50) username!: string;
  @IsString() @MinLength(2) @MaxLength(80) displayName!: string;
  @NullableText() @IsOptional() @IsString() @MaxLength(40) studentNo?: string | null;
  @IsIn(roles) role!: UserRole;
  @IsIn(memberTypes) memberType!: MemberType;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) gradeLabel?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(80) orgUnit?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) phone?: string | null;
  @NullableText() @IsOptional() @IsEmail() @MaxLength(120) email?: string | null;
  @NullableText() @IsOptional() @IsDateString({strict:true}) @Matches(/^\d{4}-\d{2}-\d{2}$/) joinedOn?: string | null;
  @NullableText() @IsOptional() @IsDateString({strict:true}) @Matches(/^\d{4}-\d{2}-\d{2}$/) leftOn?: string | null;
  @IsOptional() @IsString() @MaxLength(50) approverUsername?: string;
  @IsOptional() @IsString() @MinLength(8) @MaxLength(100) initialPassword?: string;
}

export class UpdateMemberDto extends MeasurementsDto {
  @NullableText() @IsOptional() @IsIn(COLLEGES) college?: College | null;
  @IsOptional() @IsIn(DUTY_GROUPS) dutyGroup?: DutyGroup | null;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsString({ each:true }) @MinLength(1,{each:true}) @MaxLength(40,{each:true}) positionCodes?: PositionCode[];
  @IsOptional() @IsUUID() primaryDepartmentId?: string | null;
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean() accountPermanent?: boolean;

  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(2) @MaxLength(80) displayName?: string;
  @NullableText() @IsOptional() @IsString() @MaxLength(40) studentNo?: string | null;
  @ValidateIf((_object, value) => value !== undefined) @IsIn(roles) role?: UserRole;
  @ValidateIf((_object, value) => value !== undefined) @IsIn(memberTypes) memberType?: MemberType;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) gradeLabel?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(80) orgUnit?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) phone?: string | null;
  @NullableText() @IsOptional() @IsEmail() @MaxLength(120) email?: string | null;
  @NullableText() @IsOptional() @IsDateString({strict:true}) @Matches(/^\d{4}-\d{2}-\d{2}$/) joinedOn?: string | null;
  @NullableText() @IsOptional() @IsDateString({strict:true}) @Matches(/^\d{4}-\d{2}-\d{2}$/) leftOn?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(50) approverUsername?: string;
}

interface ImportedMemberRow extends ImportedPersonalInfo {
  rowNumber: number;
  username: string;
  displayName: string;
  studentNo: string;
  role: UserRole;
  memberType: MemberType;
  gradeLabel: string | null;
  orgUnit: string | null;
  warnings: string[];
  status: 'CREATE' | 'UPDATE' | 'INVALID';
  message: string;
}

class ConfirmMemberImportDto {
  @IsArray() rows!: ImportedMemberRow[];
  @IsOptional() @IsString() @MaxLength(50) approverUsername?: string;
}

interface ApprovalAssignmentInput {
  memberId: string;
  approverId: string | null;
}

class SaveApprovalRelationsDto {
  @IsArray() assignments!: ApprovalAssignmentInput[];
}

interface UploadedWorkbook {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

@Controller('members')
@UseGuards(AppAuthGuard)
export class MembersController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService) {}

  @Get('approval-relations')
  @RequireCapabilities('approval.relation.manage')
  async approvalRelations(@CurrentUser() actor: AuthUser) {
    const semesterResult = await this.db.query<{
      id: string;
      name: string;
      status: string;
    }>(
      `SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1`,
    );
    const semester = semesterResult.rows[0];
    if (!semester) return { semester: null, members: [], approvers: [] };
    const scope=await new OrganizationAccessService(this.db).managedUserIds(actor,'approval.relation.manage',semester.id);
    const [members, approvers] = await Promise.all([
      this.db.query(
        `SELECT u.id, u.username, u.display_name AS "displayName", u.role,
                sm.member_type AS "memberType", sm.grade_label AS "gradeLabel",
                sm.org_unit AS "orgUnit", ar.approver_id AS "approverId"
         FROM semester_memberships sm
         JOIN users u ON u.id = sm.user_id
         LEFT JOIN approval_relations ar
           ON ar.semester_id = sm.semester_id AND ar.member_id = sm.user_id
         WHERE sm.semester_id = $1 AND sm.is_active = TRUE AND u.is_active = TRUE
           AND sm.member_type IN ('reserve_first', 'reserve_second', 'formal')
         ORDER BY sm.grade_label DESC NULLS LAST, sm.org_unit, u.username`,
        [semester.id,scope],
      ),
      this.db.query(
        `SELECT u.id, u.username, u.display_name AS "displayName", u.role,
                sm.org_unit AS "orgUnit"
         FROM semester_memberships sm
         JOIN users u ON u.id = sm.user_id
         WHERE sm.semester_id = $1 AND sm.is_active = TRUE AND u.is_active = TRUE
           AND EXISTS(SELECT 1 FROM effective_organization_position_grants g WHERE g.user_id=u.id AND g.capability_code IN ('leave.review.assigned','leave.review.squad','leave.review.formal'))
         ORDER BY u.display_name`,
        [semester.id],
      ),
    ]);
    return { semester, members: members.rows, approvers: approvers.rows };
  }

  @Post('approval-relations')
  @RequireCapabilities('approval.relation.manage')
  async saveApprovalRelations(@CurrentUser() actor: AuthUser, @Body() dto: SaveApprovalRelationsDto) {
    if (!Array.isArray(dto.assignments) || dto.assignments.length > 500) {
      throw new BadRequestException('审批关系数量不能超过 500 条');
    }
    const seen = new Set<string>();
    for (const assignment of dto.assignments) {
      if (!assignment || typeof assignment.memberId !== 'string'
        || (assignment.approverId !== null && typeof assignment.approverId !== 'string')) {
        throw new BadRequestException('审批关系数据格式不正确');
      }
      if (seen.has(assignment.memberId)) throw new BadRequestException('同一队员不能重复设置审批负责人');
      if (assignment.memberId === assignment.approverId) throw new BadRequestException('不能把队员本人设为审批负责人');
      seen.add(assignment.memberId);
    }

    const saved = await this.db.transaction(async (client) => {
      const semesterId = await this.ensureCurrentSemesterWritable(client, true);
      const memberIds = dto.assignments.map((item) => item.memberId);
      const validMembers = memberIds.length
        ? await client.query<{ id: string }>(
          `SELECT u.id FROM users u
           JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $1
           WHERE u.id = ANY($2::uuid[]) AND u.is_active = TRUE AND sm.is_active = TRUE
             AND sm.member_type IN ('reserve_first', 'reserve_second', 'formal')`,
          [semesterId, memberIds],
        )
        : { rows: [] };
      if (validMembers.rows.length !== new Set(memberIds).size) {
        throw new BadRequestException('审批关系中存在不属于当前学期的队员');
      }

      for(const assignment of dto.assignments) await new OrganizationAccessService(this.db).assertMemberScope(actor,'approval.relation.manage',assignment.memberId,semesterId,client);
      const approverIds = [...new Set(dto.assignments.map((item) => item.approverId).filter(Boolean))] as string[];
      const validApprovers = approverIds.length
        ? await client.query<{ id: string }>(
          `SELECT u.id FROM users u
           JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $1
           WHERE u.id = ANY($2::uuid[]) AND u.is_active = TRUE AND sm.is_active = TRUE
             AND EXISTS(SELECT 1 FROM effective_organization_position_grants g WHERE g.user_id=u.id AND g.capability_code IN ('leave.review.assigned','leave.review.squad','leave.review.formal'))`,
          [semesterId, approverIds],
        )
        : { rows: [] };
      if (validApprovers.rows.length !== approverIds.length) {
        throw new BadRequestException('审批负责人已停用、不属于当前学期或没有审批权限');
      }

      for (const assignment of dto.assignments) {
        if(assignment.approverId)await this.assertReviewer(client,assignment.approverId,assignment.memberId,semesterId);
        if (!assignment.approverId) {
          await client.query(
            'DELETE FROM approval_relations WHERE semester_id = $1 AND member_id = $2',
            [semesterId, assignment.memberId],
          );
        } else {
          await client.query(
            `INSERT INTO approval_relations(semester_id, member_id, approver_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (semester_id, member_id) DO UPDATE SET
               approver_id = EXCLUDED.approver_id, updated_at = NOW()`,
            [semesterId, assignment.memberId, assignment.approverId],
          );
        }
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'approval_relations.batch_save', 'semester', $2, $3::jsonb)`,
        [actor.id, semesterId, JSON.stringify({ assignmentCount: dto.assignments.length })],
      );
      return dto.assignments.length;
    });
    return { message: `已保存 ${saved} 名队员的本学期审批关系`, saved };
  }

  @Get()
  async list(@CurrentUser() actor: AuthUser) {
    if (actor.role==='observer' || !actor.capabilities.some(code=>code==='member.manage'||code==='member.read.managed')) throw new ForbiddenException('当前职务无权查看队员资料');
    const semester = await this.db.query<{ id: string; base_volunteer_hours: string }>(
      'SELECT id, base_volunteer_hours::text FROM semesters WHERE is_active = TRUE LIMIT 1',
    );
    const semesterId = semester.rows[0]?.id ?? null;
    const baseHours = Number(semester.rows[0]?.base_volunteer_hours ?? 0);
    const access = new OrganizationAccessService(this.db);
    const scopes = semesterId ? await Promise.all((['member.read.managed','member.manage'] as const).filter(code=>actor.capabilities.includes(code)).map(code=>access.managedUserIds(actor,code,semesterId))) : actor.globalCapabilities?.some(code=>code==='member.read.managed'||code==='member.manage') ? [null] : [[]];
    const scope = scopes.some(value=>value===null) ? null : [...new Set(scopes.flatMap(value=>value??[]))];
    const manageable = semesterId && actor.capabilities.includes('member.manage') ? await access.managedUserIds(actor,'member.manage',semesterId) : [];

    const result = await this.db.query<{
      id: string;
      username: string;
      displayName: string;
      studentNo: string | null;
      role: UserRole;
      memberType: MemberType;
      gradeLabel: string | null;
      orgUnit: string | null;
      phone: string | null;
      email: string | null;
      joinedOn: string | null;
      leftOn: string | null;
      notes: string | null;
      isActive: boolean;
      mustChangePassword: boolean;
      failedLoginAttempts: number;
      lockedUntil: string | null;
      lastLoginAt: string | null;
      approverUsername: string | null;
      approverName: string | null;
      scoreDelta: string;
    }>(
      `SELECT u.id, u.username, u.display_name AS "displayName", u.student_no AS "studentNo",
              u.role, u.role AS "accountRole", COALESCE(sm.member_type, u.member_type) AS "memberType",
              COALESCE(sm.grade_label, u.grade_label) AS "gradeLabel",
              COALESCE(sm.org_unit, u.org_unit) AS "orgUnit", u.college, u.phone, u.email, ${measurementsSelect('u')},
              TO_CHAR(u.joined_on, 'YYYY-MM-DD') AS "joinedOn",
              TO_CHAR(u.left_on, 'YYYY-MM-DD') AS "leftOn", u.account_permanent AS "accountPermanent", sm.duty_group AS "dutyGroup",
              (SELECT department_id FROM member_department_memberships dm WHERE dm.user_id=u.id AND dm.semester_id=$1 AND dm.is_primary AND dm.ended_at IS NULL LIMIT 1) AS "primaryDepartmentId",
              (SELECT md.id FROM member_departures md WHERE md.user_id=u.id AND md.reactivated_at IS NULL) AS "departureId",
              (SELECT md.departed_at FROM member_departures md WHERE md.user_id=u.id AND md.reactivated_at IS NULL) AS "departedAt",
              ARRAY(SELECT p.position_code FROM member_position_assignments p WHERE p.user_id=u.id AND (p.semester_id=$1::uuid OR p.semester_id IS NULL) AND p.ended_at IS NULL ORDER BY p.position_code) AS "positionCodes", u.notes, u.is_active AS "isActive",
              u.must_change_password AS "mustChangePassword",
              u.failed_login_attempts AS "failedLoginAttempts", u.locked_until AS "lockedUntil",
              u.last_login_at AS "lastLoginAt",
              approver.username AS "approverUsername", approver.display_name AS "approverName",
              COALESCE(SUM(se.points) FILTER (WHERE se.semester_id = $1::uuid), 0)::text AS "scoreDelta"
       FROM users u
       LEFT JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $1::uuid
       LEFT JOIN approval_relations ar ON ar.member_id = u.id AND ar.semester_id = $1::uuid
       LEFT JOIN users approver ON approver.id = ar.approver_id
       LEFT JOIN score_events se ON se.user_id = u.id
       WHERE ($2::uuid[] IS NULL OR u.id=ANY($2::uuid[]))
       GROUP BY u.id, sm.member_type, sm.grade_label, sm.org_unit, sm.duty_group,
                approver.username, approver.display_name
       ORDER BY u.is_active DESC,
                CASE u.role WHEN 'admin' THEN 0 WHEN 'leader' THEN 1 ELSE 2 END,
                COALESCE(sm.grade_label, u.grade_label) DESC NULLS LAST, u.username`,
      [semesterId,scope],
    );
    const summary = semesterId ? await this.summaries.get(semesterId) : null;
    return result.rows.map((row) => {
      const value = summary?.members.find((m) => m.id === row.id);
      const visible:Record<string,unknown>={...row};
      if (manageable!==null && !manageable.includes(row.id)) for (const key of ['mustChangePassword','failedLoginAttempts','lockedUntil','lastLoginAt','accountPermanent']) delete visible[key];
      return { ...visible, score: value?.score ?? 0, coefficient: value?.coefficient ?? 0,
        volunteerHours: value?.volunteerHours ?? 0 };
    });
  }

  @Post()
  @RequireCapabilities('member.manage')
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateMemberDto) {
    if (dto.role==='admin' && !isSystemDeveloper(actor) && !(await new AuthorizationService(this.db).hasFullAdministratorPermissions(actor))) throw new ForbiddenException('只有完整管理权限可以创建管理员级账号');
    if ((dto.role==='observer'||dto.accountPermanent) && !isGlobalCapability(actor,'member.manage')) throw new ForbiddenException('此账号设置需要全队范围权限');
    const leftOn = dto.accountPermanent ? null : dto.leftOn !== undefined ? dto.leftOn : dto.joinedOn ? twoYearsAfter(dto.joinedOn) : null;
    if (leftOn && dto.joinedOn && leftOn < dto.joinedOn) throw new BadRequestException('离队日期不能早于入队日期');
    const initialPassword = dto.initialPassword ?? `Fg8@${randomBytes(18).toString('base64url')}`;
    const passwordHash = await hash(initialPassword, 12);
    try {
      const memberId = await this.db.transaction(async (client) => {
        const currentSemesterId = await this.ensureCurrentSemesterWritable(client, false);
        const semesterDate=(await client.query<{starts_on:string}>("SELECT TO_CHAR(starts_on,'YYYY-MM-DD') AS starts_on FROM semesters WHERE id=$1",[currentSemesterId])).rows[0].starts_on;
        dto.memberType=reserveTypeForSemester(dto.memberType,dto.joinedOn,semesterDate);
        const selection=await resolveOrganizationSelection(client,{...dto,dutyGroup:dto.dutyGroup??dutyGroupFromOrganizationUnit(dto.orgUnit)},{semesterId:currentSemesterId});
        const group=selection.dutyGroup;dto.orgUnit=selection.orgUnit;
        const profileError=organizationProfileError(dto.role,dto.memberType,group,selection.positionCodes,dto.primaryDepartmentId);if(profileError)throw new BadRequestException(profileError);
        await assertOrganizationSelectionDelegable(client,actor,currentSemesterId,selection,undefined,'member.manage');
        if(selection.positionCodes.length)await assertOrganizationSelectionDelegable(client,actor,currentSemesterId,selection,undefined,'organization.structure.manage');
        const result = await client.query<{ id: string }>(
          `INSERT INTO users(
             username, password_hash, display_name, student_no, role, member_type,
             grade_label, org_unit, phone, email, joined_on, left_on, account_permanent, college
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING id`,
          [
            dto.username.trim(), passwordHash, dto.displayName.trim(), dto.studentNo?.trim() || null,
            dto.role, dto.memberType, dto.gradeLabel?.trim() || null, dto.orgUnit?.trim() || null,
            dto.phone?.trim() || null, dto.email?.trim() || null, dto.joinedOn ?? null, leftOn, dto.accountPermanent ?? false, dto.college ?? null,
          ],
        );
        await savePersonalInfo(client, result.rows[0].id, dto);
        await client.query(
          `INSERT INTO semester_memberships(
             semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
           )
            SELECT id, $1, $2, $3, $4, ($6::text <> 'observer'), $5, $6 FROM semesters
            WHERE is_active = TRUE AND status = 'ACTIVE'
           ON CONFLICT (semester_id, user_id) DO UPDATE SET
             member_type = EXCLUDED.member_type, grade_label = EXCLUDED.grade_label,
             org_unit = EXCLUDED.org_unit, duty_group = EXCLUDED.duty_group,
             account_role = EXCLUDED.account_role,
             is_active = EXCLUDED.is_active, updated_at = NOW()`,
          [
            result.rows[0].id,
            dto.memberType,
            dto.gradeLabel?.trim() || null,
            dto.orgUnit?.trim() || null,
            group,
            dto.role,
          ],
        );
        await syncMemberDepartmentSelection(client,currentSemesterId,result.rows[0].id,actor.id,selection);
        await assertOrganizationSelectionDelegable(client,actor,currentSemesterId,selection,result.rows[0].id,'member.manage');
        await replaceMemberPositions(client, currentSemesterId, result.rows[0].id, actor.id, selection.positionCodes);
        if (dto.primaryDepartmentId===undefined && !selection.positionCodes.length && dto.memberType==='formal' && group==='TRAINING') {
          await addLegacyTrainingReadPosition(client,currentSemesterId,result.rows[0].id,actor.id);
        }
        if(dto.role==='admin')await ensureTeamAdminAppointment(client,result.rows[0].id,actor);
        if(dto.approverUsername)await this.saveReviewerChoice(client,actor,result.rows[0].id,currentSemesterId,dto.approverUsername);
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'member.create', 'user', $2, $3::jsonb)`,
          [actor.id, result.rows[0].id, JSON.stringify({ username: dto.username, role: dto.role })],
        );
        return result.rows[0].id;
      });
      return { id: memberId, initialPassword, message: '队员账号创建成功' };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('账号或学号已经存在');
      }
      throw error;
    }
  }

  @Post('import/preview')
  @RequireCapabilities('member.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async previewImport(
    @CurrentUser() actor: AuthUser,
    @UploadedFile() file: UploadedWorkbook | undefined,
    @Body('memberType') defaultMemberType?: string,
  ) {
    assertGlobalCapability(actor,'member.manage');
    if (!file) throw new BadRequestException('请选择 Excel 文件');
    if (!/\.xlsx$/i.test(file.originalname)) throw new BadRequestException('仅支持 .xlsx 文件');
    if (!defaultMemberType || !memberTypes.includes(defaultMemberType as MemberType)) {
      throw new BadRequestException('请明确选择本批队员类型');
    }
    const memberType = defaultMemberType as MemberType;
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(file.buffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new BadRequestException('Excel 文件无法读取，请确认文件未损坏且格式正确');
    }
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('Excel 中没有工作表');

    let headerRowNumber = 0;
    let headers: string[] = [];
    for (let rowNumber = 1; rowNumber <= Math.min(sheet.rowCount, 20); rowNumber += 1) {
      const values = this.rowValues(sheet.getRow(rowNumber));
      const { columns } = resolveImportColumns(values);
      if (columns.displayName && columns.studentNo) {
        headerRowNumber = rowNumber;
        headers = values;
        break;
      }
    }
    if (!headerRowNumber) throw new BadRequestException('未找到包含“姓名”和“学号”的表头');
    const { columns, matchedColumns, columnWarnings } = resolveImportColumns(headers);
    const seen = new Set<string>();
    const candidates: ImportedMemberRow[] = [];

    for (let rowNumber = headerRowNumber + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const displayName = this.cellText(row, columns.displayName);
      const studentNo = this.cellText(row, columns.studentNo);
      if (!displayName && !studentNo) continue;
      const duplicate = Boolean(studentNo && seen.has(studentNo));
      if (studentNo) seen.add(studentNo);
      const invalidStudentNo = Boolean(studentNo && !/^\d{6,}$/.test(studentNo));
      const cohort = this.cellText(row, columns.cohort);
      const personalInfo = normalizeImportedPersonalInfo(Object.fromEntries(
        Object.entries(columns).map(([key, column]) => [key, this.cellText(row, column)]),
      ));
      candidates.push({
        rowNumber,
        username: studentNo,
        displayName,
        studentNo,
        role: 'member',
        memberType,
        gradeLabel: cohort ? `${cohort.length === 2 ? `20${cohort}` : cohort}级` : null,
        orgUnit: this.cellText(row, columns.orgUnit) || null,
        ...personalInfo.values,
        warnings: personalInfo.warnings,
        status: !displayName || !studentNo || duplicate || invalidStudentNo ? 'INVALID' : 'CREATE',
        message: !displayName
          ? '缺少姓名'
          : !studentNo
            ? '缺少学号'
            : invalidStudentNo
              ? '学号需为至少 6 位数字'
              : duplicate
                ? '表内学号重复'
                : '将按学号创建账号',
      });
    }
    if (!candidates.length) throw new BadRequestException('表格中没有可识别的队员数据');

    const studentNumbers = candidates.filter((item) => item.studentNo).map((item) => item.studentNo);
    const existing = studentNumbers.length
      ? await this.db.query<{ student_no: string; username: string; departed: boolean }>(
        `SELECT student_no, username, ${openDepartureSql('u.id')} AS departed
         FROM users u WHERE student_no = ANY($1::text[]) OR username = ANY($1::text[])`,
        [studentNumbers],
      )
      : { rows: [] };
    const existingNumbers = new Set(existing.rows.flatMap((item) => [item.student_no, item.username]).filter(Boolean));
    const archivedNumbers = new Set(existing.rows.filter((item) => item.departed)
      .flatMap((item) => [item.student_no, item.username]).filter(Boolean));
    for (const candidate of candidates) {
      if (candidate.status !== 'INVALID' && archivedNumbers.has(candidate.studentNo)) {
        candidate.status = 'INVALID';
        candidate.message = '账号已退队归档，请先从队员管理重新启用';
      } else if (candidate.status !== 'INVALID' && existingNumbers.has(candidate.studentNo)) {
        candidate.status = 'UPDATE';
        candidate.message = '将更新已有账号（历史记录不变）';
      }
    }
    return {
      fileName: file.originalname,
      sheetName: sheet.name,
      headers,
      matchedColumns,
      columnWarnings,
      rows: candidates,
      summary: {
        total: candidates.length,
        create: candidates.filter((item) => item.status === 'CREATE').length,
        update: candidates.filter((item) => item.status === 'UPDATE').length,
        invalid: candidates.filter((item) => item.status === 'INVALID').length,
        warningRows: candidates.filter((item) => item.warnings.length > 0).length,
      },
    };
  }

  @Post('import/confirm')
  @RequireCapabilities('member.manage')
  async confirmImport(@CurrentUser() actor: AuthUser, @Body() dto: ConfirmMemberImportDto) {
    assertGlobalCapability(actor,'member.manage');
    if(dto.approverUsername?.trim())assertGlobalCapability(actor,'approval.relation.manage');
    const mayChangeAccountAvailability=isSystemDeveloper(actor)||await new AuthorizationService(this.db).hasFullAdministratorPermissions(actor);
    if (!Array.isArray(dto.rows) || !dto.rows.length || dto.rows.length > 500) {
      throw new BadRequestException('导入名单数量应为 1 至 500 人');
    }
    const validRows = dto.rows
      .filter((row) => row?.status !== 'INVALID')
      .map((row) => {
        if (typeof row?.studentNo !== 'string' || typeof row?.displayName !== 'string') {
          throw new BadRequestException('导入行的姓名和学号格式不正确');
        }
        // The confirm payload is client-controlled; normalize optional values again.
        const personalInfo = normalizeImportedPersonalInfo(row as unknown as Record<string, unknown>);
        return { ...row, ...personalInfo.values, warnings: personalInfo.warnings,
          studentNo: row.studentNo.trim(), displayName: row.displayName.trim() };
      });
    if (!validRows.length) throw new BadRequestException('没有可导入的有效数据');
    const seenStudentNumbers = new Set<string>();
    for (const row of validRows) {
      if (!row.studentNo || !row.displayName || !memberTypes.includes(row.memberType)) {
        throw new BadRequestException(`第 ${row.rowNumber} 行数据不完整`);
      }
      if (!/^\d{6,}$/.test(row.studentNo)) {
        throw new BadRequestException(`第 ${row.rowNumber} 行学号需为至少 6 位数字`);
      }
      if (seenStudentNumbers.has(row.studentNo)) {
        throw new BadRequestException(`第 ${row.rowNumber} 行学号在导入名单中重复`);
      }
      seenStudentNumbers.add(row.studentNo);
    }

    // Password hashing is deliberately done before opening the write transaction so a
    // large roster does not hold database locks while bcrypt performs CPU-heavy work.
    const studentNumbers = [...seenStudentNumbers];
    const existingBeforeImport = await this.db.query<{ student_no: string | null; username: string }>(
      'SELECT student_no, username FROM users WHERE student_no = ANY($1::text[]) OR username = ANY($1::text[])',
      [studentNumbers],
    );
    const existingNumbers = new Set(
      existingBeforeImport.rows.flatMap((item) => [item.student_no, item.username]).filter(Boolean) as string[],
    );
    const initialPasswordHashes = await this.hashImportedInitialPasswords(
      studentNumbers.filter((studentNo) => !existingNumbers.has(studentNo)),
    );

    const result = await this.db.transaction(async (client) => {
      await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
      const currentSemesterId = await this.ensureCurrentSemesterWritable(client, false);
      let created = 0;
      let updated = 0;
      let approverId: string | null = null;
      if (dto.approverUsername?.trim()) {
        const approver = await client.query<{ id: string }>(
          `SELECT u.id FROM users u
           JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $2 AND sm.is_active = TRUE
           WHERE u.username = $1 AND u.is_active = TRUE AND EXISTS(SELECT 1 FROM effective_organization_position_grants g WHERE g.user_id=u.id AND g.capability_code IN ('leave.review.assigned','leave.review.squad','leave.review.formal'))`,
          [dto.approverUsername.trim(), currentSemesterId],
        );
        if (!approver.rows[0]) throw new BadRequestException('默认审批负责人不存在或没有审批权限');
        approverId = approver.rows[0].id;
      }
      for (const row of validRows) {
        const existing = await client.query<{ id: string; role: UserRole; member_type: MemberType; is_active: boolean; semester_active: boolean | null }>(
          `SELECT u.id,u.role,COALESCE(sm.member_type,u.member_type) AS member_type,u.is_active,sm.is_active AS semester_active
           FROM users u LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$2
           WHERE u.student_no=$1 OR u.username=$1 LIMIT 1 FOR UPDATE OF u`,
          [row.studentNo, currentSemesterId],
        );
        const before = existing.rows[0];
        if (before?.role === 'observer') throw new BadRequestException(`第 ${row.rowNumber} 行对应参观者账号，不能通过队员名单导入改变其身份。`);
        if (before) await this.assertMemberProfileWritable(client, before.id);
        const directory = await resolveOrganizationSelection(client, {
          role: before?.role ?? 'member', memberType: row.memberType,
          dutyGroup: dutyGroupFromOrganizationUnit(row.orgUnit) ?? undefined,
        }, { semesterId: currentSemesterId, userId: before?.id, allowTeamFallback: true });
        if (before) {
          const affectsAppointments = directory.previousPositionCodes.length > 0
            && ((row.memberType === 'retired') !== (before.member_type === 'retired')
              || row.memberType !== 'retired' && (before.semester_active !== true || !before.is_active && mayChangeAccountAvailability));
          await assertOrganizationSelectionDelegable(client, actor, currentSemesterId, directory, before.id, 'member.manage');
          if (organizationSelectionChangesAppointments(directory) || affectsAppointments) {
            await assertOrganizationSelectionDelegable(client, actor, currentSemesterId, directory, before.id,
              'organization.structure.manage', { recheckRetainedPositions: affectsAppointments });
          }
        } else {
          await assertOrganizationSelectionDelegable(client, actor, currentSemesterId, directory, undefined, 'member.manage');
        }
        const orgUnit = directory.departments.find(department => department.id === directory.primaryDepartmentId)?.code === 'TEAM'
          ? row.orgUnit?.trim() || directory.orgUnit : directory.orgUnit;
        let memberId: string;
        if (before) {
          memberId = before.id;
          await client.query(
            `UPDATE users SET display_name = $1, student_no = $2, member_type = $3,
               grade_label = COALESCE($4, grade_label), org_unit = COALESCE($5, org_unit),
               phone = COALESCE($6, phone), is_active = CASE WHEN $8 THEN TRUE ELSE is_active END, left_on = CASE WHEN $8 THEN NULL ELSE left_on END, updated_at = NOW()
             WHERE id = $7`,
            [row.displayName.trim(), row.studentNo.trim(), row.memberType, row.gradeLabel, orgUnit, row.phone, memberId,mayChangeAccountAvailability],
          );
          await client.query(
            `INSERT INTO semester_memberships(
               semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
             )
             SELECT s.id, $1, $2, $3, $4, u.is_active AND u.role<>'observer', $5, u.role
             FROM semesters s CROSS JOIN users u
             WHERE s.is_active = TRUE AND s.status = 'ACTIVE' AND u.id = $1
             ON CONFLICT (semester_id, user_id) DO UPDATE SET
               member_type = EXCLUDED.member_type, grade_label = EXCLUDED.grade_label,
               org_unit = EXCLUDED.org_unit, duty_group = EXCLUDED.duty_group,
               account_role = EXCLUDED.account_role,
               is_active = EXCLUDED.is_active, updated_at = NOW()`,
            [
              memberId,
              row.memberType,
              row.gradeLabel,
              orgUnit,
              directory.dutyGroup,
            ],
          );
          updated += 1;
        } else {
          const passwordHash = initialPasswordHashes.get(row.studentNo)
            // This fallback only applies if an account was deleted between the pre-check
            // and transaction. It keeps the import correct under that rare race.
            ?? await hash(row.studentNo.slice(-6), 12);
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO users(
               username, password_hash, display_name, student_no, role, member_type,
               grade_label, org_unit, phone, joined_on
             ) VALUES ($1, $2, $3, $4, 'member', $5, $6, $7, $8, CURRENT_DATE)
             RETURNING id`,
            [row.studentNo, passwordHash, row.displayName, row.studentNo, row.memberType, row.gradeLabel, orgUnit, row.phone],
          );
          memberId = inserted.rows[0].id;
          await client.query(
            `INSERT INTO semester_memberships(
               semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
             )
              SELECT s.id, $1, $2, $3, $4, u.is_active AND u.role<>'observer', $5, u.role
              FROM semesters s CROSS JOIN users u
              WHERE s.is_active = TRUE AND s.status = 'ACTIVE' AND u.id = $1`,
            [
              memberId,
              row.memberType,
              row.gradeLabel,
              orgUnit,
              directory.dutyGroup,
            ],
          );
          created += 1;
        }
        await syncMemberDepartmentSelection(client,currentSemesterId,memberId,actor.id,directory);
        if (before) await endIneligibleSquadAssignments(client, currentSemesterId, memberId, actor.id);
        // Missing or invalid optional cells never erase an existing member's details.
        await savePersonalInfo(client, memberId, Object.fromEntries(
          Object.entries(personalInfoValues(row)).filter(([, value]) => value !== null),
        ));
        if (row.college) await client.query('UPDATE users SET college=$1,updated_at=NOW() WHERE id=$2', [row.college, memberId]);
        if (approverId && memberId !== approverId) {
          await this.assertReviewer(client,approverId,memberId,currentSemesterId);
          await client.query(
            `INSERT INTO approval_relations(semester_id, member_id, approver_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (semester_id, member_id) DO UPDATE SET
               approver_id = EXCLUDED.approver_id, updated_at = NOW()`,
            [currentSemesterId, memberId, approverId],
          );
        }
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, details)
         VALUES ($1, 'member.batch_import', 'user', $2::jsonb)`,
        [actor.id, JSON.stringify({ total: validRows.length, created, updated, approverUsername: dto.approverUsername || null })],
      );
      return { created, updated };
    });
    return {
      ...result,
      skipped: dto.rows.length - validRows.length,
      initialPasswordRule: '新增账号：账号为学号，初始密码为学号后六位',
      message: `名单导入完成：新增 ${result.created} 人，更新 ${result.updated} 人`,
    };
  }

  @Patch(':id')
  @RequireCapabilities('member.manage')
  async update(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateMemberDto,
  ) {
    if (id === actor.id && dto.isActive === false) {
      throw new BadRequestException('不能停用当前正在登录的管理员账号');
    }
    const allowed = ['displayName','studentNo','role','memberType','gradeLabel','orgUnit','phone','email','joinedOn','leftOn','notes','isActive','accountPermanent','college', ...measurementKeys] as const;
    const columns = { displayName:'display_name',studentNo:'student_no',role:'role',memberType:'member_type',gradeLabel:'grade_label',orgUnit:'org_unit',phone:'phone',email:'email',joinedOn:'joined_on',leftOn:'left_on',notes:'notes',isActive:'is_active',accountPermanent:'account_permanent',college:'college', ...MEASUREMENT_COLUMNS };
    const affectsAdministrators = ['role', 'isActive', 'accountPermanent', 'leftOn', 'joinedOn']
      .some((key) => (dto as Record<string, unknown>)[key] !== undefined);
    try {
      await this.db.transaction(async (client) => {
        // All member edits use the same order as activation, which updates users
        // in bulk after taking semester locks.
        await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
        await lockAdministratorAvailability(client);
        const currentScopeSemester=(await client.query<{id:string}>('SELECT id FROM semesters WHERE is_active=TRUE LIMIT 1')).rows[0];
        if(!currentScopeSemester && !isGlobalCapability(actor,'member.manage'))throw new ForbiddenException('当前没有可管理的学期');
        if(currentScopeSemester)await new OrganizationAccessService(this.db).assertMemberScope(actor,'member.manage',id,currentScopeSemester.id,client);
        const existing = await client.query<{role:UserRole;member_type:MemberType;org_unit:string|null;joined_on:string|null;left_on:string|null;account_permanent:boolean;is_active:boolean;clothingSize:string|null;trouserSize:string|null;shoeSize:string|null}>(
          `SELECT role,member_type,org_unit,TO_CHAR(joined_on,'YYYY-MM-DD') AS joined_on,TO_CHAR(left_on,'YYYY-MM-DD') AS left_on,account_permanent,is_active,clothing_size AS "clothingSize",trouser_size AS "trouserSize",shoe_size AS "shoeSize" FROM users WHERE id=$1 FOR UPDATE`, [id]);
        const before = existing.rows[0];
        if (!before) throw new NotFoundException('队员不存在');
        const securityChanged=(dto.role!==undefined&&dto.role!==before.role)||(dto.isActive!==undefined&&dto.isActive!==before.is_active)
          ||(dto.accountPermanent!==undefined&&dto.accountPermanent!==before.account_permanent)||(dto.joinedOn!==undefined&&dto.joinedOn!==before.joined_on)
          ||(dto.leftOn!==undefined&&dto.leftOn!==before.left_on);
        if(securityChanged&&(!isGlobalCapability(actor,'member.manage')||!isSystemDeveloper(actor)&&!(await new AuthorizationService(this.db).hasFullAdministratorPermissions(actor))))throw new ForbiddenException('账号安全和权限类别调整需要完整的全队管理权限');

        await this.assertMemberProfileWritable(client, id);
        assertMeasurementFormats(dto, before);
        const permanent = dto.accountPermanent ?? before.account_permanent;
        const joinedOn = dto.joinedOn !== undefined ? dto.joinedOn : before.joined_on;
        if (permanent && (dto.accountPermanent !== undefined || dto.leftOn !== undefined)) dto.leftOn = null;
        else if (!permanent && dto.joinedOn !== undefined && joinedOn && dto.leftOn === undefined) dto.leftOn = twoYearsAfter(joinedOn);
        const leftOn = dto.leftOn !== undefined ? dto.leftOn : before.left_on;
        if (!permanent && leftOn && joinedOn && leftOn < joinedOn) throw new BadRequestException('离队日期不能早于入队日期');
        const organizationChanged = ['role','memberType','orgUnit','dutyGroup','positionCodes','primaryDepartmentId'].some((key) => (dto as Record<string,unknown>)[key] !== undefined);
        const membershipChanged = organizationChanged || dto.gradeLabel !== undefined || dto.isActive !== undefined || dto.joinedOn !== undefined;
        const semester = membershipChanged ? (await client.query<{id:string;starts_on:string}>(`SELECT id,TO_CHAR(starts_on,'YYYY-MM-DD') AS starts_on FROM semesters WHERE is_active=TRUE AND status IN ('ACTIVE','REVIEW') LIMIT 1 FOR UPDATE`)).rows[0] : null;
        let group = dto.dutyGroup !== undefined ? dto.dutyGroup : dutyGroupFromOrganizationUnit(dto.orgUnit !== undefined ? dto.orgUnit : before.org_unit);
        const type = dto.memberType ?? before.member_type;
        if (semester && (dto.joinedOn !== undefined || dto.memberType !== undefined)) dto.memberType = reserveTypeForSemester(type, joinedOn, semester.starts_on);
        let selection:OrganizationSelection|undefined;
        if (organizationChanged) {
          if (!semester) throw new BadRequestException('当前学期不允许修改队伍架构');
          selection=await resolveOrganizationSelection(client,{role:dto.role??before.role,memberType:dto.memberType??type,dutyGroup:dto.dutyGroup,
            primaryDepartmentId:dto.primaryDepartmentId,positionCodes:dto.positionCodes},{semesterId:semester.id,userId:id});
          group=selection.dutyGroup;
          const appointmentsChanged=organizationSelectionChangesAppointments(selection);
          const identityChanged=(dto.role!==undefined&&dto.role!==before.role)||(dto.memberType!==undefined&&dto.memberType!==before.member_type);
          // A full old form may resend unchanged identity and permanent roles
          // while editing only a name or phone. Do not turn that into an appointment.
          if(appointmentsChanged||identityChanged){
            const profileError=organizationProfileError(dto.role??before.role,dto.memberType??type,group,selection.positionCodes,dto.primaryDepartmentId);
            if(profileError)throw new BadRequestException(profileError);
          }
          const changesRetirement = (before.member_type === 'retired') !== ((dto.memberType ?? type) === 'retired');
          await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,id,'member.manage');
          if (appointmentsChanged || identityChanged && selection.positionCodes.length) {
            await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,id,'organization.structure.manage',
              { recheckRetainedPositions: changesRetirement });
          }
          dto.orgUnit=selection.orgUnit;
          if(dto.positionCodes!==undefined&&appointmentsChanged)await replaceMemberPositions(client,semester.id,id,actor.id,selection.positionCodes,{replaceCustom:dto.primaryDepartmentId!==undefined});
          if(dto.role==='admin' && before.role!=='admin')await ensureTeamAdminAppointment(client,id,actor);
        }
        const updates: string[] = [];
        const values: unknown[] = [];
        for (const key of allowed) if (dto[key] !== undefined) {
          values.push(typeof dto[key] === 'string' ? dto[key]!.trim() || null : dto[key]);
          updates.push(`${columns[key]}=$${values.length}`);
        }
        if (updates.length) {
          values.push(id);
          await client.query(`UPDATE users SET ${updates.join(',')},updated_at=NOW() WHERE id=$${values.length}`,values);
        }
        if (affectsAdministrators) await assertAdministratorAvailable(client);
        if (semester) {
          await client.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,grade_label,org_unit,is_active,duty_group,account_role)
            SELECT $2,id,member_type,grade_label,org_unit,(is_active AND role <> 'observer'),$3,role FROM users WHERE id=$1
            ON CONFLICT (semester_id,user_id) DO UPDATE SET member_type=EXCLUDED.member_type,grade_label=EXCLUDED.grade_label,
              org_unit=EXCLUDED.org_unit,is_active=EXCLUDED.is_active,duty_group=EXCLUDED.duty_group,account_role=EXCLUDED.account_role,updated_at=NOW()`,[id,semester.id,group]);
          if(selection)await syncMemberDepartmentSelection(client,semester.id,id,actor.id,selection);
          await endIneligibleSquadAssignments(client,semester.id,id,actor.id);
        }
        if(dto.approverUsername!==undefined){const currentSemesterId=await this.ensureCurrentSemesterWritable(client,true);await this.saveReviewerChoice(client,actor,id,currentSemesterId,dto.approverUsername);}
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'member.update', 'user', $2, $3::jsonb)`,
          [actor.id, id, JSON.stringify(dto)],
        );
      });
      return { message: '队员资料已更新，历史记录保持不变' };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') throw new ConflictException('学号已经存在');
      throw error;
    }
  }

  @Post(':id/depart')
  @RequireCapabilities('organization.structure.manage')
  async departMember(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DepartMemberDto) {
    if(!isGlobalCapability(actor,'organization.structure.manage'))throw new ForbiddenException('账号离队归档需要全队范围权限');
    if (dto.confirmation !== '确认离队') throw new BadRequestException('请输入“确认离队”');
    if (id === actor.id) throw new BadRequestException('不能将自己设为退队');
    await this.db.transaction(async (client) => {
      await lockAdministratorAvailability(client);
      const semesterId = await this.ensureCurrentSemesterWritable(client, true);
      if (semesterId !== dto.semesterId) throw new ConflictException('当前学期已变化，请重新打开队员设置');
      const record = await client.query<{ is_active: boolean; updated_at: Date }>(
        `SELECT u.is_active,u.updated_at FROM users u JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$2
         WHERE u.id=$1 AND u.role<>'observer' AND sm.is_active AND sm.member_type<>'retired' FOR UPDATE OF u, sm`, [id, semesterId]);
      const member = record.rows[0];
      if (!member?.is_active) throw new ConflictException('该队员已不在当前学期的启用名单中，请刷新');
      if (member.updated_at.getTime() !== new Date(dto.expectedUpdatedAt).getTime()) throw new ConflictException('队员资料已变化，请刷新后重新确认');
      await client.query(`INSERT INTO member_departures(user_id,semester_id,departed_by) VALUES ($1,$2,$3)`, [id, semesterId, actor.id]);
      await client.query(`UPDATE users SET is_active=FALSE,auth_version=auth_version+1,updated_at=clock_timestamp() WHERE id=$1`, [id]);
      await client.query(`UPDATE semester_memberships SET is_active=FALSE,updated_at=NOW() WHERE user_id=$1 AND semester_id=$2`, [id, semesterId]);
      await assertAdministratorAvailable(client);
      const cancellation = await client.query(`UPDATE leave_cancellation_requests cr SET status='CANCELLED',
        review_note='队员退队，待处理销假已撤销',reviewed_at=NOW(),reviewed_by=$3,updated_at=NOW()
        FROM leave_requests lr WHERE cr.leave_request_id=lr.id AND lr.user_id=$1 AND lr.semester_id=$2 AND cr.status='PENDING'`, [id, semesterId, actor.id]);
      const leaves = await client.query(`UPDATE leave_requests SET status='CANCELLED',
        review_note='队员退队，待审批请假已撤销',updated_at=NOW()
        WHERE user_id=$1 AND semester_id=$2 AND status='PENDING'`, [id, semesterId]);
      await this.auditDeparture(client, actor.id, id, 'member.depart', { semesterId, cancelledLeaves: leaves.rowCount, cancelledLeaveChanges: cancellation.rowCount });
    });
    return { message: '队员已退队归档，账号和考勤已暂停。可在“已退队”筛选中重新启用。' };
  }

  @Post(':id/reactivate')
  @RequireCapabilities('organization.structure.manage')
  async reactivateMember(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReactivateMemberDto) {
    assertGlobalCapability(actor,'organization.structure.manage');
    await this.db.transaction(async (client) => {
      await lockAdministratorAvailability(client);
      const semesterId = await this.ensureCurrentSemesterWritable(client, true);
      const record = await client.query<{ member_type: MemberType; org_unit: string | null; joined_on: string | null; starts_on: string }>(
        `SELECT u.member_type,u.org_unit,TO_CHAR(u.joined_on,'YYYY-MM-DD') AS joined_on,TO_CHAR(s.starts_on,'YYYY-MM-DD') AS starts_on
         FROM users u JOIN semesters s ON s.id=$2
         WHERE u.id=$1 AND u.role<>'observer' AND u.member_type<>'retired' FOR UPDATE OF u`, [id, semesterId]);
      const member = record.rows[0];
      if (!member) throw new NotFoundException('可重新启用的队员账号不存在');
      const changed = await client.query(`UPDATE member_departures SET reactivated_at=clock_timestamp(),reactivated_by=$3
        WHERE user_id=$1 AND id=$2 AND reactivated_at IS NULL`, [id, dto.departureId, actor.id]);
      if (!changed.rowCount) throw new ConflictException('账号归档状态已变化，请刷新');
      const type = reserveTypeForSemester(member.member_type, member.joined_on, member.starts_on);
      await client.query(`UPDATE users u SET is_active=TRUE,member_type=$3,auth_version=auth_version+1,updated_at=clock_timestamp(),
        left_on=CASE WHEN NOT u.account_permanent AND u.left_on < (NOW() AT TIME ZONE 'Asia/Shanghai')::date
          THEN GREATEST(s.ends_on,(NOW() AT TIME ZONE 'Asia/Shanghai')::date) ELSE u.left_on END
        FROM semesters s WHERE u.id=$1 AND s.id=$2`, [id, semesterId, type]);
      await client.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,grade_label,org_unit,is_active,duty_group,account_role,college)
        SELECT $2,id,member_type,grade_label,org_unit,TRUE,$3,role,college FROM users WHERE id=$1
        ON CONFLICT(semester_id,user_id) DO UPDATE SET member_type=EXCLUDED.member_type,grade_label=EXCLUDED.grade_label,
          org_unit=EXCLUDED.org_unit,duty_group=EXCLUDED.duty_group,account_role=EXCLUDED.account_role,
          college=EXCLUDED.college,is_active=TRUE,updated_at=NOW()`,
        [id, semesterId, dutyGroupFromOrganizationUnit(member.org_unit)]);
      await this.auditDeparture(client, actor.id, id, 'member.reactivate', { semesterId, departureId: dto.departureId });
    });
    return { message: '队员账号已重新启用，离队期间的考勤不会补记。' };
  }

  private async saveReviewerChoice(client:PoolClient,actor:AuthUser,memberId:string,semesterId:string,username:string){
    const before=(await client.query<{username:string}>(`SELECT approver.username FROM approval_relations relation
      JOIN users approver ON approver.id=relation.approver_id WHERE relation.semester_id=$1 AND relation.member_id=$2`,[semesterId,memberId])).rows[0]?.username??'';
    const desired=username.trim();if(before===desired)return;
    await new OrganizationAccessService(this.db).assertMemberScope(actor,'approval.relation.manage',memberId,semesterId,client);
    if(!desired){await client.query('DELETE FROM approval_relations WHERE semester_id=$1 AND member_id=$2',[semesterId,memberId]);return;}
    const approver=(await client.query<{id:string}>(`SELECT u.id FROM users u JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$2 AND sm.is_active
      WHERE u.username=$1 AND u.is_active`,[desired,semesterId])).rows[0];
    if(!approver)throw new BadRequestException('审批负责人不存在或不属于当前学期');
    await this.assertReviewer(client,approver.id,memberId,semesterId);
    await client.query(`INSERT INTO approval_relations(semester_id,member_id,approver_id) VALUES($1,$2,$3)
      ON CONFLICT(semester_id,member_id) DO UPDATE SET approver_id=EXCLUDED.approver_id,updated_at=NOW()`,[semesterId,memberId,approver.id]);
  }

  private async assertReviewer(client: PoolClient, reviewerId: string, memberId: string, semesterId: string) {
    if(reviewerId===memberId)throw new BadRequestException('不能把本人设为审批负责人');
    const row=(await client.query<{allowed:boolean}>(`SELECT organization_position_allows($1,'leave.review.assigned',$2,$3)
      OR organization_position_allows($1,'leave.review.formal',$2,$3)
      OR organization_position_allows($1,'leave.review.squad',$2,$3) AS allowed`,[reviewerId,memberId,semesterId])).rows[0];
    if(!row?.allowed)throw new BadRequestException('所选负责人没有该队员范围内的审批权限');
  }

  private async assertMemberProfileWritable(client: PoolClient, id: string) {
    const state = await client.query<{ departed: boolean }>(`SELECT ${openDepartureSql('$1')} AS departed`, [id]);
    if (state.rows[0]?.departed) throw new ConflictException('该队员已退队归档，请先在队员管理中重新启用');
  }

  private async auditDeparture(client: PoolClient, actorId: string, userId: string, action: string, details: Record<string, unknown>) {
    await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
      VALUES($1,$2,'user',$3,$4::jsonb)`, [actorId, action, userId, JSON.stringify(details)]);
  }

  @Post(':id/reset-password')
  @Roles('admin')
  async resetPassword(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
  ) {
    assertGlobalCapability(actor,'member.manage');
    if(!isSystemDeveloper(actor)&&!(await new AuthorizationService(this.db).hasFullAdministratorPermissions(actor)))throw new ForbiddenException('账号凭据操作需要完整管理权限');
    if (id === actor.id) {
      throw new BadRequestException('不能在这里重置当前登录账号，请使用“修改密码”功能');
    }
    const temporaryPassword = `Fg8@${randomBytes(9).toString('base64url')}`;
    const passwordHash = await hash(temporaryPassword, 12);
    const target = await this.db.transaction(async (client) => {
      const member = await client.query<{
        username: string;
        display_name: string;
        is_active: boolean;
      }>(
        `SELECT username, display_name, is_active FROM users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = member.rows[0];
      if (!row) throw new NotFoundException('队员不存在');
      if (!row.is_active) throw new BadRequestException('账号已停用，请先启用账号再重置密码');
      await client.query(
        `UPDATE users SET password_hash = $1, must_change_password = TRUE,
             auth_version = auth_version + 1, failed_login_attempts = 0,
             last_failed_login_at = NULL, locked_until = NULL, updated_at = NOW()
         WHERE id = $2`,
        [passwordHash, id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'member.password_reset', 'user', $2, $3::jsonb)`,
        [actor.id, id, JSON.stringify({ username: row.username, invalidatedExistingSessions: true })],
      );
      return { username: row.username, displayName: row.display_name };
    });
    return {
      ...target,
      temporaryPassword,
      message: '临时密码已生成；旧登录已失效，队员下次登录后必须修改密码',
    };
  }

  @Post(':id/unlock')
  @Roles('admin')
  async unlockAccount(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
  ) {
    assertGlobalCapability(actor,'member.manage');
    if(!isSystemDeveloper(actor)&&!(await new AuthorizationService(this.db).hasFullAdministratorPermissions(actor)))throw new ForbiddenException('账号安全操作需要完整管理权限');
    const target = await this.db.transaction(async (client) => {
      const member = await client.query<{
        username: string;
        display_name: string;
        failed_login_attempts: number;
        locked_until: Date | null;
      }>(
        `SELECT username, display_name, failed_login_attempts, locked_until
         FROM users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = member.rows[0];
      if (!row) throw new NotFoundException('队员不存在');
      if (!row.locked_until && row.failed_login_attempts === 0) {
        throw new BadRequestException('该账号当前没有登录失败限制');
      }
      await client.query(
        `UPDATE users SET failed_login_attempts = 0, last_failed_login_at = NULL,
                locked_until = NULL, updated_at = NOW()
         WHERE id = $1`,
        [id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'auth.account_unlock', 'user', $2, $3::jsonb)`,
        [actor.id, id, JSON.stringify({
          username: row.username,
          previousFailedAttempts: row.failed_login_attempts,
          previousLockedUntil: row.locked_until?.toISOString() ?? null,
        })],
      );
      return { username: row.username, displayName: row.display_name };
    });
    return { ...target, message: '账号登录限制已解除，可以立即重新尝试登录' };
  }

  private rowValues(row: ExcelJS.Row) {
    const values: string[] = [];
    for (let index = 1; index <= row.cellCount; index += 1) values.push(this.cellText(row, index));
    return values;
  }

  private async hashImportedInitialPasswords(studentNumbers: string[]) {
    const hashes = new Map<string, string>();
    const queue = [...studentNumbers];
    const workerCount = Math.min(4, queue.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (queue.length) {
        const studentNo = queue.shift();
        if (!studentNo) break;
        hashes.set(studentNo, await hash(studentNo.slice(-6), 12));
      }
    }));
    return hashes;
  }

  private async ensureCurrentSemesterWritable(client: PoolClient, allowReview: boolean) {
    const statuses = allowReview ? ['ACTIVE', 'REVIEW'] : ['ACTIVE'];
    const result = await client.query<{ id: string; status: string }>(
      'SELECT id, status FROM semesters WHERE is_active = TRUE LIMIT 1 FOR UPDATE',
    );
    if (!result.rows[0] || !statuses.includes(result.rows[0].status)) {
      throw new BadRequestException(allowReview
        ? '当前学期已经封账或尚未启用'
        : '当前学期不在正常进行状态，暂不能新增或批量导入队员');
    }
    return result.rows[0].id;
  }

  private cellText(row: ExcelJS.Row, column: number) {
    if (column <= 0) return '';
    const cell = row.getCell(column);
    const value = cell.value;
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
      if ('richText' in value) return value.richText.map((part) => part.text).join('').trim();
      if ('text' in value) return String(value.text).trim();
      if ('result' in value && (typeof value.result === 'string' || typeof value.result === 'number')) return String(value.result).trim();
      return '';
    }
    return String(value).trim();
  }
}
