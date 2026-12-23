import { ScoringConfigService } from './scoring-config.service';
import { reserveTypeForSemester } from './member-profile-policy';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseError, QueryResult, QueryResultRow } from 'pg';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
import {
  DUTY_GROUPS,
  organizationUnitLabel,
  type DutyGroup,
} from './organization-policy';
import {
  nextSemesterSuggestion,
  transitionKind,
  transitionProfileError,
  transitionSummary,
} from './semester-transition-policy';
import type { AuthUser, MemberType, UserRole } from './types';
import { copyApprovalRelations, eligibleRosterSql } from './semester-transition-roster';
import { departmentIsUsable } from './organization-appointments.policy';
import { loadOrganizationDepartments, legacyDepartmentGroup } from './organization-directory';

const MEMBER_TYPES: MemberType[] = ['reserve_first', 'reserve_second', 'formal', 'retained', 'retired'];
const USER_ROLES: UserRole[] = ['member', 'admin', 'leader'];

class SemesterTransitionItemDto {
  @IsUUID() userId!: string;
  @IsIn(MEMBER_TYPES) targetMemberType!: MemberType;
  @IsIn(USER_ROLES) targetRole!: UserRole;
  @IsOptional() @IsIn(DUTY_GROUPS) targetDutyGroup?: DutyGroup | null;
  @IsOptional() @IsUUID() targetDepartmentId?: string | null;
  @IsOptional() @IsString() @MaxLength(30) targetGradeLabel?: string | null;
  @IsArray() @ArrayUnique() @ArrayMaxSize(100)
  @IsString({ each: true }) @MaxLength(40, { each: true }) positionCodes!: string[];
  @IsBoolean() isActive!: boolean;
}

class PreviewSemesterTransitionDto {
  @IsUUID() sourceSemesterId!: string;
  @IsString() @MinLength(4) @MaxLength(80) targetName!: string;
  @IsDateString() targetStartsOn!: string;
  @IsDateString() targetEndsOn!: string;
  @IsNumber() @Min(0) @Max(500) targetBaseHours!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000)
  @ValidateNested({ each: true }) @Type(() => SemesterTransitionItemDto)
  items!: SemesterTransitionItemDto[];
}

class ApplySemesterTransitionDto extends PreviewSemesterTransitionDto {
  @IsString() @MinLength(64) @MaxLength(64) previewToken!: string;
  @IsString() @MaxLength(30) confirmation!: string;
}

interface QueryRunner {
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
}

interface SourceSemesterRow {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  base_hours: string;
  status: 'ACTIVE' | 'REVIEW' | 'CLOSED';
  is_active: boolean;
}

interface SourceMemberRow {
  id: string;
  username: string;
  display_name: string;
  student_no: string | null;
  source_role: UserRole;
  joined_on: string | null;
  expires_on: string | null;
  permanent_positions: string[];
  member_type: MemberType;
  grade_label: string | null;
  duty_group: DutyGroup | null;
  org_unit: string | null;
  position_codes: string[];
  primary_department_id: string | null;
  department_ids: string[];
  squadron_name: string | null;
  open_loan_count: number;
  pending_leave_count: number;
  pending_asset_request_count: number;
}

interface NormalizedTransitionItem {
  userId: string;
  targetMemberType: MemberType;
  targetRole: UserRole;
  targetDepartmentId?: string | null;
  departmentIds: string[];
  orgUnit: string | null;
  targetDutyGroup: DutyGroup | null;
  targetGradeLabel: string | null;
  positionCodes: string[];
  isActive: boolean;
}

interface NormalizedTransitionPayload {
  sourceSemesterId: string;
  targetName: string;
  targetStartsOn: string;
  targetEndsOn: string;
  targetBaseHours: number;
  items: NormalizedTransitionItem[];
}

@Controller('semester-transitions')
@UseGuards(AppAuthGuard)
@Roles('admin')
export class SemesterTransitionsController {
  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  @Get('context')
  @Roles('admin', 'observer')
  async context(@Query('sourceSemesterId') sourceSemesterId?: string) {
    const semesters = await this.db.query<{
      id: string; name: string; startsOn: string; endsOn: string; baseHours: number;
      status: SourceSemesterRow['status']; isActive: boolean; memberCount: number;
    }>(
      `SELECT s.id, s.name, TO_CHAR(s.starts_on, 'YYYY-MM-DD') AS "startsOn",
              TO_CHAR(s.ends_on, 'YYYY-MM-DD') AS "endsOn",
              s.base_volunteer_hours::float8 AS "baseHours", s.status,
              s.is_active AS "isActive",
              COUNT(sm.id) FILTER (WHERE ${eligibleRosterSql})::int AS "memberCount"
       FROM semesters s
       LEFT JOIN semester_memberships sm ON sm.semester_id = s.id
       LEFT JOIN users u ON u.id=sm.user_id
       WHERE s.status <> 'DRAFT'
       GROUP BY s.id
       ORDER BY s.is_active DESC, s.starts_on DESC`,
    );
    const selectedId = sourceSemesterId || semesters.rows[0]?.id;
    const source = semesters.rows.find((semester) => semester.id === selectedId);
    if (!source) throw new BadRequestException('没有可用于换届的来源学期');
    const members = await this.sourceMembers(this.db, source.id);
    const departments = await loadOrganizationDepartments(this.db);
    const positions = await this.availablePositions(this.db);
    const suggestion = nextSemesterSuggestion(source.name, source.endsOn, source.baseHours);
    return {
      sources: semesters.rows,
      source,
      suggestion,
      departments: departments.filter(d => departmentIsUsable(departments, d.id)),
      positions: positions.map(({ code, name, departmentId }) => ({ code, name, departmentId })),
      members: members.map((member) => ({
        id: member.id,
        username: member.username,
        displayName: member.display_name,
        studentNo: member.student_no,
        sourceRole: member.source_role,
        memberType: member.member_type,
        gradeLabel: member.grade_label,
        dutyGroup: member.duty_group,
        orgUnit: member.org_unit,
        positionCodes: member.position_codes,
        permanentPositions: member.permanent_positions,
        primaryDepartmentId: member.primary_department_id,
        departmentIds: member.department_ids,
        squadronName: member.squadron_name,
        openLoanCount: member.open_loan_count,
        pendingLeaveCount: member.pending_leave_count,
        pendingAssetRequestCount: member.pending_asset_request_count,
      })),
    };
  }

  @Post('preview')
  async preview(@Body() dto: PreviewSemesterTransitionDto) {
    return this.buildPreview(this.db, this.normalize(dto));
  }

  @Post('apply')
  async apply(@CurrentUser() actor: AuthUser, @Body() dto: ApplySemesterTransitionDto) {
    if (dto.confirmation !== '确认创建新学期') {
      throw new BadRequestException('请输入“确认创建新学期”后再执行换届');
    }
    const payload = this.normalize(dto);
    try {
      return await this.db.transaction(async (client) => {
        await client.query('SELECT id FROM semesters WHERE id = $1 FOR UPDATE', [payload.sourceSemesterId]);
        await client.query(`SELECT u.id FROM users u JOIN semester_memberships sm ON sm.user_id=u.id
          WHERE sm.semester_id=$1 ORDER BY u.id FOR SHARE OF u, sm`, [payload.sourceSemesterId]);
        const preview = await this.buildPreview(client, payload);
        if (!preview.valid || !preview.previewToken) {
          throw new BadRequestException(preview.errors[0] ?? '换届预览校验未通过');
        }
        if (preview.previewToken !== dto.previewToken) {
          throw new BadRequestException('来源学期或换届方案已发生变化，请重新生成预览');
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO semesters(name, starts_on, ends_on, base_volunteer_hours, is_active, status)
           VALUES ($1, $2, $3, $4, FALSE, 'DRAFT') RETURNING id`,
          [payload.targetName, payload.targetStartsOn, payload.targetEndsOn, payload.targetBaseHours],
        );
        const targetSemesterId = inserted.rows[0].id;
        await this.policies.inherit(client, payload.sourceSemesterId, targetSemesterId, payload.targetBaseHours, actor.id);
        // Use the exact roster resolved and fingerprinted above. Each insert
        // runs once even for a large semester with multiple roles per person.
        const roster = JSON.stringify(payload.items);
        await client.query(
          `INSERT INTO semester_memberships(semester_id,user_id,member_type,grade_label,org_unit,is_active,duty_group,account_role)
           SELECT $1,"userId","targetMemberType","targetGradeLabel","orgUnit","isActive","targetDutyGroup","targetRole"
           FROM jsonb_to_recordset($2::jsonb) AS m("userId" uuid,"targetMemberType" text,"targetGradeLabel" text,
             "orgUnit" text,"isActive" boolean,"targetDutyGroup" text,"targetRole" text)`,
          [targetSemesterId, roster],
        );
        await client.query(
          `INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,assigned_by)
           SELECT $1,m."userId",d.id,d.id=m."targetDepartmentId",$3
           FROM jsonb_to_recordset($2::jsonb) AS m("userId" uuid,"targetDepartmentId" uuid,"departmentIds" uuid[])
           CROSS JOIN LATERAL unnest(m."departmentIds") AS d(id)`,
          [targetSemesterId, roster, actor.id],
        );
        await client.query(
          `INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
           SELECT $1,m."userId",p.code,$3
           FROM jsonb_to_recordset($2::jsonb) AS m("userId" uuid,"positionCodes" text[])
           CROSS JOIN LATERAL unnest(m."positionCodes") AS p(code)`,
          [targetSemesterId, roster, actor.id],
        );
        await copyApprovalRelations(client, payload.sourceSemesterId, targetSemesterId);

        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'semester.transition.apply', 'semester_transition', $2, $3::jsonb)`,
          [
            actor.id,
            targetSemesterId,
            JSON.stringify({
              sourceSemesterId: payload.sourceSemesterId,
              targetSemesterName: payload.targetName,
              summary: preview.summary,
              warnings: preview.warnings,
              previewToken: dto.previewToken,
            }),
          ],
        );
        return {
          id: targetSemesterId,
          status: 'DRAFT',
          summary: preview.summary,
          message: `换届方案已写入“${payload.targetName}”，当前学期数据和权限均未改变`,
        };
      });
    } catch (error) {
      if ((error as DatabaseError).code === '23505') throw new ConflictException('已经存在同名学期或重复的岗位分配');
      throw error;
    }
  }

  private normalize(dto: PreviewSemesterTransitionDto): NormalizedTransitionPayload {
    return {
      sourceSemesterId: dto.sourceSemesterId,
      targetName: dto.targetName.trim(),
      targetStartsOn: dto.targetStartsOn,
      targetEndsOn: dto.targetEndsOn,
      targetBaseHours: Number(dto.targetBaseHours),
      items: dto.items.map((item) => ({
        userId: item.userId,
        targetMemberType: item.targetMemberType,
        targetRole: item.targetRole,
        targetDutyGroup: item.targetDutyGroup ?? null,
        targetDepartmentId: item.targetDepartmentId,
        departmentIds: [],
        orgUnit: null,
        targetGradeLabel: item.targetGradeLabel?.trim() || null,
        positionCodes: [...item.positionCodes].sort(),
        isActive: item.isActive,
      })).sort((left, right) => left.userId.localeCompare(right.userId)),
    };
  }

  private targetDepartment(item: NormalizedTransitionItem, source: SourceMemberRow, departments: Awaited<ReturnType<typeof loadOrganizationDepartments>>) {
    if (!item.isActive) return undefined;
    if (item.targetDepartmentId !== undefined) {
      return departments.find(d => d.id === item.targetDepartmentId && departmentIsUsable(departments, d.id));
    }
    const preserved = item.targetDutyGroup === source.duty_group && source.primary_department_id
      ? departments.find(department => department.id===source.primary_department_id && departmentIsUsable(departments,department.id))
      : undefined;
    if (preserved) return preserved;
    if (item.targetDutyGroup) return departments.find(department => department.legacyDutyGroup===item.targetDutyGroup && departmentIsUsable(departments,department.id));
    return item.targetMemberType==='formal' ? undefined : departments.find(department => department.code==='TEAM' && department.isActive);
  }

  private async buildPreview(runner: QueryRunner, payload: NormalizedTransitionPayload) {
    const sourceResult = await runner.query<SourceSemesterRow>(
      `SELECT id, name, TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on,
              TO_CHAR(ends_on, 'YYYY-MM-DD') AS ends_on,
              base_volunteer_hours::text AS base_hours, status, is_active
       FROM semesters WHERE id = $1 AND status <> 'DRAFT'`,
      [payload.sourceSemesterId],
    );
    const sourceSemester = sourceResult.rows[0];
    if (!sourceSemester) {
      throw new BadRequestException('来源学期不存在或仍处于待启用状态');
    }
    const sourceMembers = await this.sourceMembers(runner, payload.sourceSemesterId);
    const sourceById = new Map(sourceMembers.map((member) => [member.id, member]));
    const errors: string[] = [];
    const warnings: string[] = [];
    const departments = await loadOrganizationDepartments(runner);
    const catalogRevision = (await runner.query<{revision:number}>('SELECT revision FROM organization_schema_state WHERE id=TRUE')).rows[0]?.revision;
    const { version: policyVersion } = await this.policies.get(payload.sourceSemesterId, runner);
    const positions = await this.availablePositions(runner);
    const activePositions = new Map(positions.map(p => [p.code, p]));
    if (payload.targetName.length < 4) errors.push('学期名称至少需要 4 个字符');
    if (payload.targetEndsOn < payload.targetStartsOn) errors.push('新学期结束日期不能早于开始日期');
    if (payload.targetStartsOn.slice(0, 10) <= sourceSemester.ends_on) errors.push('新学期开始日期必须晚于来源学期结束日期');
    if (!sourceSemester.is_active) {
      const current = await runner.query('SELECT 1 FROM semesters WHERE is_active AND ends_on >= $1::date', [payload.targetStartsOn]);
      if (current.rowCount) errors.push('新学期开始日期必须晚于当前学期结束日期');
      warnings.push('正在沿用历史学期的任职和计分规则，请核对人员、权限和训练默认安排');
    }
    const duplicateName = await runner.query('SELECT 1 FROM semesters WHERE name = $1 LIMIT 1', [payload.targetName]);
    if (duplicateName.rows[0]) errors.push('已经存在同名学期');

    const ids = payload.items.map((item) => item.userId);
    const idSet = new Set(ids);
    if (idSet.size !== ids.length) errors.push('换届名单中存在重复队员');
    const missing = sourceMembers.filter((member) => !idSet.has(member.id));
    const extra = payload.items.filter((item) => !sourceById.has(item.userId));
    if (missing.length) errors.push(`仍有 ${missing.length} 名在队人员未安排下一学期去向`);
    if (extra.length) errors.push(`换届名单包含 ${extra.length} 名不属于来源学期的人员`);

    const validRows: Array<{
      source: SourceMemberRow;
      item: NormalizedTransitionItem;
      kind: ReturnType<typeof transitionKind>;
      changedFields: string[];
      warnings: string[];
    }> = [];
    for (const item of payload.items) {
      const source = sourceById.get(item.userId);
      if (!source) continue;
      item.targetMemberType = reserveTypeForSemester(item.targetMemberType, source.joined_on, payload.targetStartsOn);
      if (item.isActive && item.targetRole !== source.source_role) errors.push(`${source.display_name}的账号级别已变化，请重新读取名单。账号级别由队员管理维护。`);
      if (item.positionCodes.some(code => !activePositions.has(code))) errors.push(`${source.display_name}的所选职务或部门已停用，请重新选择。`);
      if (item.positionCodes.some(code => source.permanent_positions.includes(code))) errors.push(`${source.display_name}已有相同的长期职务，无需重复任命。`);
      const primary = this.targetDepartment(item, source, departments);
      if (item.isActive && !primary) errors.push(`请为${source.display_name}选择有效的主部门`);
      item.targetDutyGroup = legacyDepartmentGroup(departments, primary?.id ?? null);
      item.targetDepartmentId = primary?.id ?? null;
      item.orgUnit = primary?.name ?? organizationUnitLabel(item.targetMemberType, item.targetDutyGroup, source.org_unit);
      item.departmentIds = primary ? [...new Set([
        primary.id,
        ...source.department_ids.filter(id => id !== source.primary_department_id && departmentIsUsable(departments, id)),
        ...item.positionCodes.flatMap(code => activePositions.get(code)?.departmentId ?? []),
      ])] : [];
      const profileError = transitionProfileError({
        memberType: item.targetMemberType,
        role: item.targetRole,
        dutyGroup: item.targetDutyGroup,
        positionCodes: item.positionCodes,
        isActive: item.isActive,
        primaryDepartmentId: primary?.id ?? null,
      });
      if (profileError) errors.push(`${source.display_name}：${profileError}`);
      const changedFields: string[] = [];
      if (source.member_type !== item.targetMemberType) changedFields.push('身份');
      if (source.source_role !== item.targetRole) changedFields.push('账号角色');
      if (source.primary_department_id !== item.targetDepartmentId) changedFields.push('主部门');
      if ((source.grade_label ?? '') !== (item.targetGradeLabel ?? '')) changedFields.push('年级');
      if (JSON.stringify([...source.position_codes].sort()) !== JSON.stringify(item.positionCodes)) changedFields.push('岗位');
      if (!item.isActive) changedFields.push('账号停用');
      const memberWarnings: string[] = [];
      if (item.isActive && source.expires_on && source.expires_on < payload.targetStartsOn) {
        memberWarnings.push(`账号将于 ${source.expires_on} 到期，请在启用前核对有效期`);
      }
      if (!item.isActive && source.permanent_positions.length) memberWarnings.push('退队后长期职务暂停生效，重新启用账号前请复核任职');
      if (!item.isActive && source.open_loan_count) memberWarnings.push(`仍有 ${source.open_loan_count} 笔未归还物资`);
      if (!item.isActive && source.pending_leave_count) memberWarnings.push(`仍有 ${source.pending_leave_count} 条待审批请假`);
      if (!item.isActive && source.pending_asset_request_count) memberWarnings.push(`仍有 ${source.pending_asset_request_count} 条待处理借用申请`);
      validRows.push({
        source,
        item,
        kind: transitionKind(source.member_type, item.targetMemberType, item.isActive),
        changedFields,
        warnings: memberWarnings,
      });
    }

    const activeTargets = payload.items.filter((item) => item.isActive);
    if (!activeTargets.some((item) => item.targetRole === 'admin')) errors.push('下一学期至少需要保留一个启用的系统管理员账号');
    const capabilities = new Set(activeTargets.flatMap(item =>
      [...item.positionCodes, ...(sourceById.get(item.userId)?.permanent_positions ?? [])]
        .flatMap(code => activePositions.get(code)?.capabilities ?? [])));
    if (!capabilities.has('semester.manage')) {
      warnings.push('当前安排未发现具备学期管理权限的职务，请核对长期和学期任职。启用时至少需要一位具有完整全队权限的管理员');
    }
    if (activeTargets.some(item => item.targetMemberType === 'formal') && !capabilities.has('leave.review.formal')) {
      warnings.push('未发现配置正式役请假审批权限的任职，请核对审批范围');
    }
    if (activeTargets.some(item => item.targetDutyGroup === 'LOGISTICS') && !capabilities.has('asset.uniform.dispatch')) {
      warnings.push('后勤组尚未安排具有礼服出库权限的职务');
    }
    if (activeTargets.some(item => item.targetMemberType.startsWith('reserve')) || capabilities.has('leave.review.squad')) {
      warnings.push('分队按学期独立编组。启用后请到队伍管理分配队员和分队长，再核对分队考勤与请假审批范围');
    }
    if (sourceSemester.status !== 'CLOSED') {
      warnings.push(`来源学期当前为${sourceSemester.status === 'ACTIVE' ? '进行中' : '结算复核'}；本次只创建待启用档案，不会提前切换权限`);
    }
    for (const row of validRows) {
      for (const warning of row.warnings) warnings.push(`${row.source.display_name}：${warning}`);
    }

    const summary = transitionSummary(validRows.map((row) => ({
      sourceMemberType: row.source.member_type,
      sourceRole: row.source.source_role,
      sourcePositionCodes: row.source.position_codes,
      target: {
        memberType: row.item.targetMemberType,
        role: row.item.targetRole,
        dutyGroup: row.item.targetDutyGroup,
        positionCodes: row.item.positionCodes,
        isActive: row.item.isActive,
      },
    })));
    const previewToken = errors.length ? null : createHash('sha256')
      .update(JSON.stringify({ payload, sourceSemester, sourceMembers, policyVersion, catalogRevision, warnings }))
      .digest('hex');

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      summary,
      source: { id: sourceSemester.id, name: sourceSemester.name, status: sourceSemester.status },
      target: {
        name: payload.targetName,
        startsOn: payload.targetStartsOn,
        endsOn: payload.targetEndsOn,
        baseHours: payload.targetBaseHours,
      },
      changes: validRows.map((row) => ({
        userId: row.source.id,
        username: row.source.username,
        displayName: row.source.display_name,
        kind: row.kind,
        sourceMemberType: row.source.member_type,
        targetMemberType: row.item.targetMemberType,
        sourceRole: row.source.source_role,
        targetRole: row.item.targetRole,
        targetDutyGroup: row.item.targetDutyGroup,
        targetDepartmentId: row.item.targetDepartmentId,
        targetGradeLabel: row.item.targetGradeLabel,
        positionCodes: row.item.positionCodes,
        isActive: row.item.isActive,
        changedFields: row.changedFields,
        warnings: row.warnings,
      })),
      previewToken,
    };
  }

  private async sourceMembers(runner: QueryRunner, semesterId: string) {
    const result = await runner.query<SourceMemberRow>(
      `SELECT u.id, u.username, u.display_name, u.student_no,
              u.role AS source_role,TO_CHAR(u.joined_on,'YYYY-MM-DD') AS joined_on,
              CASE WHEN NOT u.account_permanent THEN TO_CHAR(u.left_on,'YYYY-MM-DD') END AS expires_on,
              sm.member_type, sm.grade_label, sm.duty_group, sm.org_unit,
              (SELECT d.department_id FROM member_department_memberships d WHERE d.semester_id=sm.semester_id
                AND d.user_id=sm.user_id AND d.ended_at IS NULL AND d.is_primary) AS primary_department_id,
              ARRAY(SELECT d.department_id FROM member_department_memberships d WHERE d.semester_id=sm.semester_id
                AND d.user_id=sm.user_id AND d.ended_at IS NULL ORDER BY d.department_id) AS department_ids,
              ARRAY(SELECT mpa.position_code FROM member_position_assignments mpa
                JOIN organization_positions p ON p.code=mpa.position_code AND p.is_active
                WHERE mpa.semester_id=sm.semester_id AND mpa.user_id=sm.user_id AND mpa.ended_at IS NULL
                  AND mpa.started_at<=NOW() AND mpa.authority_confirmed AND organization_department_active(p.department_id)
                  AND p.department_id=COALESCE(mpa.department_id,p.department_id)
                  AND NOT EXISTS(SELECT 1 FROM member_position_assignments permanent
                    WHERE permanent.user_id=mpa.user_id AND permanent.position_code=mpa.position_code
                      AND permanent.semester_id IS NULL AND permanent.ended_at IS NULL)
                ORDER BY mpa.position_code) AS position_codes,
              ARRAY(SELECT position_code FROM effective_organization_position_assignments
                WHERE user_id=u.id AND semester_id IS NULL AND authority_confirmed ORDER BY position_code) AS permanent_positions,
              squadron.name AS squadron_name,
              (SELECT COUNT(*)::int FROM asset_loans loan
               WHERE loan.borrower_id = u.id AND loan.status IN ('BORROWED', 'PARTIAL', 'OVERDUE')) AS open_loan_count,
              (SELECT COUNT(*)::int FROM leave_requests leave
               WHERE leave.user_id = u.id AND leave.semester_id = sm.semester_id AND leave.status = 'PENDING') AS pending_leave_count,
              (SELECT COUNT(*)::int FROM asset_loan_requests request
               WHERE request.requester_id = u.id AND request.semester_id = sm.semester_id
                 AND request.status IN ('PENDING', 'APPROVED') AND request.loan_id IS NULL) AS pending_asset_request_count
       FROM semester_memberships sm
       JOIN users u ON u.id = sm.user_id
       LEFT JOIN squadron_memberships squadron_member
         ON squadron_member.user_id = u.id AND squadron_member.ended_at IS NULL
       LEFT JOIN squadrons squadron ON squadron.id = squadron_member.squadron_id
       WHERE sm.semester_id = $1 AND ${eligibleRosterSql}
       ORDER BY CASE sm.member_type
         WHEN 'retained' THEN 1 WHEN 'formal' THEN 2 WHEN 'reserve_second' THEN 3 ELSE 4 END,
         u.username`,
      [semesterId],
    );
    return result.rows.map((row) => ({
      ...row,
      position_codes: Array.isArray(row.position_codes) ? row.position_codes : [],
      open_loan_count: Number(row.open_loan_count),
      pending_leave_count: Number(row.pending_leave_count),
      pending_asset_request_count: Number(row.pending_asset_request_count),
    }));
  }

  private async availablePositions(runner: QueryRunner) {
    return (await runner.query<{ code: string; name: string; departmentId: string; capabilities: string[] }>(
      `SELECT p.code, p.name, p.department_id AS "departmentId",
          ARRAY(SELECT g.capability_code FROM organization_position_grants g WHERE g.position_code=p.code) AS capabilities
       FROM organization_positions p
       WHERE p.is_active AND organization_department_active(p.department_id)
       ORDER BY p.sort_order, p.code`,
    )).rows;
  }
}
