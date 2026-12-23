import { reserveTypeForSemester } from './member-profile-policy';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { DatabaseError } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';
import { currentPositionHoldersSql, endIneligibleSquadAssignments, replaceMemberPositions } from './member-organization';
import {
  DUTY_GROUPS,
  POSITION_CODES,
  organizationProfileError,
  organizationUnitLabel,
  type DutyGroup,
  type PositionCode,
} from './organization-policy';
import type { AuthUser, MemberType, UserRole } from './types';
import { OrganizationAccessService } from './organization-access';
import { isSystemDeveloper } from './system-access';
import { resolveOrganizationSelection, syncMemberDepartmentSelection, assertOrganizationSelectionDelegable, loadOrganizationDepartments } from './organization-directory';

const memberTypes = ['reserve_first', 'reserve_second', 'formal', 'retained', 'retired'] as const;
const squadronStatuses = ['ACTIVE', 'ARCHIVED'] as const;

class CreateSquadronDto {
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: '中队编号只能包含字母、数字、下划线和短横线' })
  code!: string;

  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsInt() @Min(2000) @Max(2100) entryYear!: number;
}

class UpdateSquadronDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
  @IsOptional() @IsIn(squadronStatuses) status?: (typeof squadronStatuses)[number];
}

class ConfigureSquadronDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
  @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID('4', { each: true }) memberIds!: string[];
}

class UpdateOrganizationProfileDto {
  @IsIn(memberTypes) memberType!: MemberType;
  @IsOptional() @IsIn(DUTY_GROUPS) dutyGroup?: DutyGroup | null;
  @IsOptional() @IsUUID() squadronId?: string | null;
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true }) @MinLength(1,{each:true}) @MaxLength(40,{each:true})
  positionCodes!: PositionCode[];
  @IsOptional() @IsUUID() primaryDepartmentId?: string | null;
}

@Controller('organization')
@UseGuards(AppAuthGuard)
export class OrganizationController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async overview(@CurrentUser() user: AuthUser) {
    if (!user.capabilities.some((code) => code === 'organization.structure.read' || code === 'organization.structure.manage')) {
      throw new ForbiddenException('当前账号无权查看队伍架构');
    }
    const semesterResult = await this.db.query<{
      id: string;
      name: string;
      status: string;
    }>('SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1');
    const semester = semesterResult.rows[0] ?? null;

    const scope = semester ? isSystemDeveloper(user) ? null : await new OrganizationAccessService(this.db).managedUserIds(user, user.capabilities.includes('organization.structure.manage') ? 'organization.structure.manage' : 'organization.structure.read', semester.id) : [];
    const departments = await loadOrganizationDepartments(this.db);
    const [squadronResult, positionResult, memberResult] = await Promise.all([
      this.db.query(
        `SELECT sq.id, sq.code, sq.name, sq.notes, sq.entry_year AS "entryYear", sq.status,
                sq.created_at AS "createdAt",
                COUNT(sm.user_id) FILTER (WHERE sm.user_id IS NOT NULL)::int AS "activeMemberCount"
         FROM squadrons sq
         LEFT JOIN squadron_memberships sqm
           ON sqm.squadron_id = sq.id AND sqm.ended_at IS NULL
         LEFT JOIN semester_memberships sm
           ON sm.user_id = sqm.user_id AND sm.semester_id = $1::uuid AND sm.is_active = TRUE
         GROUP BY sq.id
         ORDER BY sq.entry_year DESC, sq.code`,
        [semester?.id ?? null],
      ),
      this.db.query(
        `SELECT code, name, description
         FROM organization_positions WHERE is_active = TRUE
         ORDER BY sort_order, code`,
      ),
      semester
        ? this.db.query(
            `WITH current_holders AS (${currentPositionHoldersSql})
             SELECT u.id, u.username, u.display_name AS "displayName", u.role, u.updated_at AS "updatedAt",
                    sm.member_type AS "memberType", sm.duty_group AS "dutyGroup",
                    sm.grade_label AS "gradeLabel", sm.org_unit AS "orgUnit",
                    (SELECT department_id FROM member_department_memberships dm WHERE dm.user_id=u.id AND dm.semester_id=$1 AND dm.is_primary AND dm.ended_at IS NULL LIMIT 1) AS "primaryDepartmentId",
                    sq.id AS "squadronId", sq.code AS "squadronCode", sq.name AS "squadronName",
                    COALESCE(
                      ARRAY_AGG(mpa.position_code ORDER BY op.sort_order)
                        FILTER (WHERE mpa.position_code IS NOT NULL),
                      ARRAY[]::varchar[]
                    ) AS "positionCodes",
                    ARRAY(SELECT holder.position_code FROM current_holders holder WHERE holder.user_id=u.id ORDER BY holder.position_code) AS "currentPositionCodes"
             FROM semester_memberships sm
             JOIN users u ON u.id = sm.user_id
             LEFT JOIN squadron_memberships sqm
               ON sqm.user_id = u.id AND sqm.ended_at IS NULL
             LEFT JOIN squadrons sq ON sq.id = sqm.squadron_id
             LEFT JOIN member_position_assignments mpa
               ON mpa.user_id = u.id AND (mpa.semester_id = sm.semester_id OR mpa.semester_id IS NULL) AND mpa.ended_at IS NULL
             LEFT JOIN organization_positions op ON op.code = mpa.position_code
             WHERE sm.semester_id = $1 AND sm.is_active = TRUE AND u.is_active = TRUE
               AND ($2::uuid[] IS NULL OR u.id=ANY($2::uuid[]))
             GROUP BY u.id, sm.member_type, sm.duty_group, sm.grade_label, sm.org_unit,
                      sq.id, sq.code, sq.name
             ORDER BY CASE sm.member_type
                        WHEN 'formal' THEN 0 WHEN 'reserve_second' THEN 1
                        WHEN 'reserve_first' THEN 2 WHEN 'retained' THEN 3 ELSE 4 END,
                      u.display_name`,
            [semester.id, scope],
          )
        : Promise.resolve({ rows: [] }),
    ]);

    return {
      semester,
      departments,
      dutyGroups: departments.filter(department=>department.isActive&&department.legacyDutyGroup).map(department=>({code:department.legacyDutyGroup,name:department.name})),
      positionOptions: positionResult.rows,
      squadrons: squadronResult.rows,
      members: memberResult.rows,
    };
  }

  @Post('squadrons')
  @RequireCapabilities('organization.squadron.manage')
  async createSquadron(@CurrentUser() actor: AuthUser, @Body() dto: CreateSquadronDto) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name?.trim() || `${code}中队`;
    try {
      const result = await this.db.transaction(async (client) => {
        const created = await client.query<{ id: string }>(
          `INSERT INTO squadrons(code, name, notes, entry_year, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [code, name, dto.notes?.trim() || null, dto.entryYear, actor.id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'organization.squadron.create', 'squadron', $2, $3::jsonb)`,
          [actor.id, created.rows[0].id, JSON.stringify({ code, name, notes: dto.notes?.trim() || null, entryYear: dto.entryYear })],
        );
        return created.rows[0];
      });
      return { ...result, message: `${name}已创建` };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('中队编号或名称已经存在');
      }
      throw error;
    }
  }

  @Patch('squadrons/:id')
  @RequireCapabilities('organization.squadron.manage')
  async updateSquadron(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateSquadronDto,
  ) {
    if (dto.name === undefined && dto.notes === undefined && dto.status === undefined) {
      throw new BadRequestException('没有需要更新的中队信息');
    }
    try {
      await this.db.transaction(async (client) => {
        const updated = await client.query(
          `UPDATE squadrons
           SET name = CASE WHEN $2 THEN $3 ELSE name END,
               notes = CASE WHEN $4 THEN $5 ELSE notes END,
               status = COALESCE($6, status), updated_at = NOW()
           WHERE id = $1 RETURNING id`,
          [
            id,
            dto.name !== undefined,
            dto.name?.trim() || null,
            dto.notes !== undefined,
            dto.notes?.trim() || null,
            dto.status ?? null,
          ],
        );
        if (!updated.rows[0]) throw new NotFoundException('中队不存在');
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'organization.squadron.update', 'squadron', $2, $3::jsonb)`,
          [actor.id, id, JSON.stringify(dto)],
        );
      });
      return { message: '中队信息已更新，历史归属保持不变' };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('中队名称已经存在');
      }
      throw error;
    }
  }

  @Patch('squadrons/:id/configuration')
  @RequireCapabilities('organization.squadron.manage')
  async configureSquadron(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: ConfigureSquadronDto,
  ) {
    const name = dto.name.trim();
    const notes = dto.notes?.trim() || null;
    try {
      const summary = await this.db.transaction(async (client) => {
        const semesterResult = await client.query<{ id: string }>(
          `SELECT id FROM semesters
           WHERE is_active = TRUE AND status IN ('ACTIVE', 'REVIEW')
           LIMIT 1 FOR UPDATE`,
        );
        const semester = semesterResult.rows[0];
        if (!semester) throw new BadRequestException('当前没有可维护中队成员的学期');

        const squadronResult = await client.query<{ status: string }>(
          'SELECT status FROM squadrons WHERE id = $1 FOR UPDATE',
          [id],
        );
        const squadron = squadronResult.rows[0];
        if (!squadron) throw new NotFoundException('中队不存在');

        const selectedMembers = dto.memberIds.length
          ? await client.query<{ user_id: string }>(
              `SELECT sm.user_id
               FROM semester_memberships sm
               JOIN users u ON u.id = sm.user_id
               WHERE sm.semester_id = $1 AND sm.is_active = TRUE AND u.is_active = TRUE
                 AND sm.user_id = ANY($2::uuid[])
               FOR UPDATE OF sm, u`,
              [semester.id, dto.memberIds],
            )
          : { rows: [] as Array<{ user_id: string }> };
        if (selectedMembers.rows.length !== dto.memberIds.length) {
          throw new BadRequestException('勾选名单中包含不属于当前学期的有效队员');
        }

        const currentTarget = await client.query<{ user_id: string }>(
          `SELECT membership.user_id
           FROM squadron_memberships membership
           JOIN semester_memberships sm
             ON sm.user_id = membership.user_id AND sm.semester_id = $2 AND sm.is_active = TRUE
           JOIN users u ON u.id = membership.user_id AND u.is_active = TRUE
           WHERE membership.squadron_id = $1 AND membership.ended_at IS NULL
           FOR UPDATE OF membership`,
          [id, semester.id],
        );
        const relevantIds = [...new Set([...dto.memberIds, ...currentTarget.rows.map((row) => row.user_id)])];
        const memberships = relevantIds.length
          ? await client.query<{ id: string; user_id: string; squadron_id: string }>(
              `SELECT id, user_id, squadron_id
               FROM squadron_memberships
               WHERE user_id = ANY($1::uuid[]) AND ended_at IS NULL
               FOR UPDATE`,
              [relevantIds],
            )
          : { rows: [] as Array<{ id: string; user_id: string; squadron_id: string }> };
        const membershipByUser = new Map(memberships.rows.map((row) => [row.user_id, row]));
        const selectedSet = new Set(dto.memberIds);
        const removed = currentTarget.rows.filter((row) => !selectedSet.has(row.user_id));
        const added = dto.memberIds.filter((userId) => membershipByUser.get(userId)?.squadron_id !== id);

        if (squadron.status !== 'ACTIVE' && (removed.length || added.length)) {
          throw new BadRequestException('已归档中队只能修改名称和备注，不能调整队员');
        }

        await client.query(
          `UPDATE squadrons SET name = $2, notes = $3, updated_at = NOW() WHERE id = $1`,
          [id, name, notes],
        );
        if (removed.length) {
          await client.query(
            `UPDATE squadron_memberships
             SET ended_at = NOW(), ended_by = $2
             WHERE user_id = ANY($1::uuid[]) AND squadron_id = $3 AND ended_at IS NULL`,
            [removed.map((row) => row.user_id), actor.id, id],
          );
        }

        let transferred = 0;
        for (const userId of added) {
          const existing = membershipByUser.get(userId);
          if (existing) {
            transferred += 1;
            await client.query(
              `UPDATE squadron_memberships
               SET ended_at = NOW(), ended_by = $2
               WHERE id = $1`,
              [existing.id, actor.id],
            );
          }
          await client.query(
            `INSERT INTO squadron_memberships(squadron_id, user_id, assigned_by)
             VALUES ($1, $2, $3)`,
            [id, userId, actor.id],
          );
        }

        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'organization.squadron.configure', 'squadron', $2, $3::jsonb)`,
          [actor.id, id, JSON.stringify({
            name,
            notes,
            selectedMemberIds: dto.memberIds,
            addedMemberIds: added,
            removedMemberIds: removed.map((row) => row.user_id),
            transferred,
          })],
        );
        return { added: added.length, removed: removed.length, transferred };
      });
      return {
        ...summary,
        message: `队伍配置已保存：加入 ${summary.added} 人，移出 ${summary.removed} 人${summary.transferred ? `，其中跨中队转入 ${summary.transferred} 人` : ''}`,
      };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('中队名称已经存在，或队员归属发生冲突');
      }
      throw error;
    }
  }

  @Patch('members/:id')
  @RequireCapabilities('organization.structure.manage')
  async updateMemberOrganization(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateOrganizationProfileDto,
  ) {


    await this.db.transaction(async (client) => {
      await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
      const semesterResult = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM semesters
         WHERE is_active = TRUE AND status IN ('ACTIVE', 'REVIEW')
         LIMIT 1 FOR UPDATE`,
      );
      const semester = semesterResult.rows[0];
      if (!semester) throw new BadRequestException('当前没有可维护组织架构的学期');

      const memberResult = await client.query<{
        role: UserRole;
        member_type: MemberType;
        duty_group: DutyGroup | null;
        org_unit: string | null;
        is_active: boolean;
      }>(
        `SELECT u.role, sm.member_type, sm.duty_group, sm.org_unit, u.is_active
         FROM users u
         JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $2
         WHERE u.id = $1 AND sm.is_active = TRUE
         FOR UPDATE OF u, sm`,
        [id, semester.id],
      );
      const member = memberResult.rows[0];
      if (!member?.is_active) throw new NotFoundException('当前学期的有效队员不存在');
      if (!isSystemDeveloper(actor)) await new OrganizationAccessService(this.db).assertMemberScope(actor,'organization.structure.manage',id,semester.id,client);

      const dates=(await client.query<{joined_on:string|null;starts_on:string}>("SELECT TO_CHAR(u.joined_on,'YYYY-MM-DD') AS joined_on,TO_CHAR(s.starts_on,'YYYY-MM-DD') AS starts_on FROM users u CROSS JOIN semesters s WHERE u.id=$1 AND s.id=$2",[id,semester.id])).rows[0];
      dto.memberType=reserveTypeForSemester(dto.memberType,dates.joined_on,dates.starts_on);
      const selection = await resolveOrganizationSelection(client,{memberType:dto.memberType,role:member.role,
        dutyGroup:dto.dutyGroup,primaryDepartmentId:dto.primaryDepartmentId,positionCodes:dto.positionCodes},{semesterId:semester.id,userId:id});
      const desiredDutyGroup = selection.dutyGroup;
      const desiredPositions = selection.positionCodes;
      const profileError = organizationProfileError(member.role,dto.memberType,desiredDutyGroup,desiredPositions,dto.primaryDepartmentId);
      if (profileError) throw new BadRequestException(profileError);
      const changesRetirement = (member.member_type === 'retired') !== (dto.memberType === 'retired');
      await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,id,'organization.structure.manage',
        { recheckRetainedPositions: changesRetirement });
      const currentSquadronResult = await client.query<{ squadron_id: string }>(
        `SELECT squadron_id FROM squadron_memberships
         WHERE user_id = $1 AND ended_at IS NULL FOR UPDATE`,
        [id],
      );
      const currentSquadronId = currentSquadronResult.rows[0]?.squadron_id ?? null;
      const desiredSquadronId = dto.squadronId ?? null;
      if (desiredSquadronId && desiredSquadronId !== currentSquadronId) {
        const squadron = await client.query<{ status: string }>(
          'SELECT status FROM squadrons WHERE id = $1',
          [desiredSquadronId],
        );
        if (!squadron.rows[0]) throw new BadRequestException('选择的中队不存在');
        if (squadron.rows[0].status !== 'ACTIVE') throw new BadRequestException('不能加入已经归档的中队');
      }

      if (currentSquadronId !== desiredSquadronId) {
        if (currentSquadronId) {
          await client.query(
            `UPDATE squadron_memberships
             SET ended_at = NOW(), ended_by = $2
             WHERE user_id = $1 AND ended_at IS NULL`,
            [id, actor.id],
          );
        }
        if (desiredSquadronId) {
          await client.query(
            `INSERT INTO squadron_memberships(squadron_id, user_id, assigned_by)
             VALUES ($1, $2, $3)`,
            [desiredSquadronId, id, actor.id],
          );
        }
      }

      const currentPositionsResult = await client.query<{position_code:string}>(`SELECT position_code FROM member_position_assignments
        WHERE user_id=$1 AND (semester_id=$2 OR semester_id IS NULL) AND ended_at IS NULL FOR UPDATE`,[id,semester.id]);
      const currentPositions = currentPositionsResult.rows.map(row=>row.position_code);
      await replaceMemberPositions(client,semester.id,id,actor.id,desiredPositions,{replaceCustom:dto.primaryDepartmentId!==undefined});

      await syncMemberDepartmentSelection(client,semester.id,id,actor.id,selection);
      const orgUnit = selection.orgUnit;
      await client.query(
        `UPDATE semester_memberships
         SET member_type = $3, duty_group = $4, org_unit = $5, updated_at = NOW()
         WHERE semester_id = $1 AND user_id = $2`,
        [semester.id, id, dto.memberType, desiredDutyGroup, orgUnit],
      );
      await client.query(
        `UPDATE users SET member_type = $2, org_unit = $3, updated_at = NOW() WHERE id = $1`,
        [id, dto.memberType, orgUnit],
      );
      await endIneligibleSquadAssignments(client, semester.id, id, actor.id);
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'organization.member.update', 'user', $2, $3::jsonb)`,
        [
          actor.id,
          id,
          JSON.stringify({
            semesterId: semester.id,
            before: {
              memberType: member.member_type,
              dutyGroup: member.duty_group,
              squadronId: currentSquadronId,
              positionCodes: currentPositions,
            },
            after: {
              memberType: dto.memberType,
              dutyGroup: desiredDutyGroup,
              squadronId: desiredSquadronId,
              positionCodes: desiredPositions,
            },
          }),
        ],
      );
    });

    return { message: '队员的中队、组别与职务已更新，原归属记录已存入历史' };
  }
}
