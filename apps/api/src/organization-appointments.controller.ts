import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  NotFoundException, Param, ParseUUIDPipe, Patch, UseGuards,
} from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDateString, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser } from './auth';
import { DatabaseService } from './database.service';
import { OrganizationAccessService } from './organization-access';
import { departmentGrantCanBeDelegated, departmentIsUsable, type AppointmentDepartment } from './organization-appointments.policy';
import { endIneligibleSquadAssignments } from './member-organization';
import { isSystemDeveloper } from './system-access';
import type { AuthUser } from './types';
import type { CapabilityCode } from './authorization';

export class UpdateMemberAppointmentsDto {
  @IsOptional() @IsUUID() primaryDepartmentId?: string | null;
  @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsUUID('all', { each: true }) departmentIds!: string[];
  @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(40, { each: true }) positionCodes!: string[];
  @IsDateString() expectedUpdatedAt!: string;
  @IsInt() @Min(1) @Max(2147483647) expectedSchemaRevision!: number;
}

@Controller('organization')
@UseGuards(AppAuthGuard)
export class OrganizationAppointmentsController {
  constructor(private readonly db: DatabaseService) {}

  @Get('appointments')
  async list(@CurrentUser() actor: AuthUser) {
    const canManage = isSystemDeveloper(actor) || actor.capabilities.includes('organization.structure.manage');
    if (!canManage && !actor.capabilities.includes('organization.structure.read')) throw new ForbiddenException('当前账号无权查看成员任职');
    const semester = (await this.db.query<{ id: string; name: string; status: string }>(
      'SELECT id,name,status FROM semesters WHERE is_active=TRUE LIMIT 1',
    )).rows[0] ?? null;
    if (!semester) return { semester, members: [], canManage };
    const capability = canManage ? 'organization.structure.manage' : 'organization.structure.read';
    const scope = isSystemDeveloper(actor) ? null : await new OrganizationAccessService(this.db).managedUserIds(actor, capability, semester.id);
    const members = await this.db.query(
      `SELECT u.id,u.username,u.display_name AS "displayName",u.role,
         COALESCE(sm.member_type,u.member_type) AS "memberType",u.updated_at AS "updatedAt",
         sm.org_unit AS "orgUnit",
         (SELECT department_id FROM member_department_memberships d WHERE d.user_id=u.id
           AND d.semester_id=$1 AND d.ended_at IS NULL AND d.is_primary LIMIT 1) AS "primaryDepartmentId",
         ARRAY(SELECT department_id FROM member_department_memberships d WHERE d.user_id=u.id
           AND d.semester_id=$1 AND d.ended_at IS NULL ORDER BY d.is_primary DESC,d.department_id) AS "departmentIds",
         ARRAY(SELECT DISTINCT p.position_code FROM member_position_assignments p
           WHERE p.user_id=u.id AND (p.semester_id=$1 OR p.semester_id IS NULL) AND p.ended_at IS NULL ORDER BY p.position_code) AS "positionCodes",
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'positionCode',a.position_code,
           'departmentId',a.department_id,'positionName',COALESCE(p.name,a.position_name_snapshot),
           'departmentName',d.name,'startedAt',a.started_at,'permanent',a.semester_id IS NULL))
           FROM member_position_assignments a JOIN organization_positions p ON p.code=a.position_code
           LEFT JOIN organization_departments d ON d.id=a.department_id
           WHERE a.user_id=u.id AND (a.semester_id=$1 OR a.semester_id IS NULL) AND a.ended_at IS NULL),'[]'::jsonb) AS appointments
       FROM users u LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$1
       WHERE u.is_active AND (sm.is_active OR EXISTS(SELECT 1 FROM member_position_assignments p
         WHERE p.user_id=u.id AND p.semester_id IS NULL AND p.ended_at IS NULL))
         AND ($2::uuid[] IS NULL OR u.id=ANY($2::uuid[]))
       ORDER BY u.display_name,u.username`, [semester.id, scope],
    );
    return { semester, members: members.rows, canManage };
  }

  @Patch('members/:id/appointments')
  async update(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMemberAppointmentsDto) {
    if (!isSystemDeveloper(actor) && !actor.capabilities.includes('organization.structure.manage')) throw new ForbiddenException('当前账号无权维护成员任职');
    const access = new OrganizationAccessService(this.db);
    return this.db.transaction(async client => {
      const state = (await client.query<{ revision: number }>('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE')).rows[0];
      if (state?.revision !== dto.expectedSchemaRevision) throw new ConflictException('部门或职务已更新，请重新读取目录后再保存，当前选择可以保留核对。');
      const semester = (await client.query<{ id: string; status: string }>(
        "SELECT id,status FROM semesters WHERE is_active=TRUE AND status IN ('ACTIVE','REVIEW') LIMIT 1 FOR SHARE",
      )).rows[0];
      if (!semester) throw new BadRequestException('当前没有可维护任职的学期');
      const member = (await client.query<{ role: string; member_type: string; updated_at: Date; org_unit: string | null }>(
        `SELECT u.role,COALESCE(sm.member_type,u.member_type) AS member_type,u.updated_at,u.org_unit
         FROM users u LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$2
         WHERE u.id=$1 AND u.is_active AND (sm.is_active OR EXISTS(SELECT 1 FROM member_position_assignments p
           WHERE p.user_id=u.id AND p.semester_id IS NULL AND p.ended_at IS NULL)) FOR UPDATE OF u`, [id, semester.id],
      )).rows[0];
      if (!member) throw new NotFoundException('当前可维护的队员不存在');
      if (new Date(member.updated_at).getTime() !== Date.parse(dto.expectedUpdatedAt)) throw new ConflictException('队员资料或任职已被更新，请重新读取后再保存。');
      if (!isSystemDeveloper(actor)) await access.assertMemberScope(actor, 'organization.structure.manage', id, semester.id, client);
      const departments = (await client.query<AppointmentDepartment & { name: string }>(
        'SELECT id,parent_id AS "parentId",name,is_active AS "isActive",legacy_duty_group AS "legacyDutyGroup" FROM organization_departments FOR SHARE',
      )).rows;
      const positions = dto.positionCodes.length ? (await client.query<{
        code: string; department_id: string; name: string; is_active: boolean;
      }>('SELECT code,department_id,name,is_active FROM organization_positions WHERE code=ANY($1::varchar[]) FOR SHARE', [dto.positionCodes])).rows : [];
      const before = (await client.query<{ position_code: string; semester_id: string | null }>(
        `SELECT position_code,semester_id FROM member_position_assignments WHERE user_id=$1
         AND (semester_id=$2 OR semester_id IS NULL) AND ended_at IS NULL FOR UPDATE`, [id, semester.id],
      )).rows;
      if (positions.length !== dto.positionCodes.length || positions.some(p => (!p.is_active || !departmentIsUsable(departments, p.department_id)) && !before.some(old => old.position_code === p.code))) throw new BadRequestException('所选职务或其部门已停用，请重新读取目录。');
      const oldDepartments = (await client.query<{ department_id: string; is_primary: boolean }>(
        'SELECT department_id,is_primary FROM member_department_memberships WHERE user_id=$1 AND semester_id=$2 AND ended_at IS NULL FOR UPDATE', [id, semester.id],
      )).rows;
      if (member.role === 'observer' && (dto.positionCodes.length || dto.departmentIds.length || dto.primaryDepartmentId)) throw new BadRequestException('参观者不能分配部门和职务');
      if (member.member_type === 'retired' && positions.some(p => !before.some(old => old.position_code === p.code))) throw new BadRequestException('已退队人员不能新增在役职务；现有长期任职可以保留或结束。');
      if (member.member_type === 'formal' && !dto.primaryDepartmentId) throw new BadRequestException('正式役队员需要选择主部门');
      const departmentIds = [...new Set([
        ...dto.departmentIds, ...positions.filter(position=>position.is_active).map(position=>position.department_id),
        ...(dto.primaryDepartmentId ? [dto.primaryDepartmentId] : []),
      ])];
      if (departmentIds.some(department => !departmentIsUsable(departments, department))) throw new BadRequestException('所选部门或其上级已停用');
      if (!isSystemDeveloper(actor) && actor.role !== 'admin') {
        const changedCodes = [
          ...dto.positionCodes.filter(code => !before.some(old => old.position_code === code)),
          ...before.filter(old => !dto.positionCodes.includes(old.position_code)).map(old => old.position_code),
        ];
        const grants = changedCodes.length ? (await client.query<{ capability_code: CapabilityCode; scope_type: string; department_id: string }>(
          `SELECT g.capability_code,g.scope_type,p.department_id FROM organization_position_grants g
           JOIN organization_positions p ON p.code=g.position_code WHERE p.code=ANY($1::varchar[])`, [changedCodes],
        )).rows : [];
        for (const grant of grants) {
          const denied = (actor.capabilityOverrides ?? []).some(rule =>
            rule.capabilityCode === grant.capability_code && rule.effect === 'DENY');
          if (denied) throw new ForbiddenException('本人受限的权限不能通过任命授予其他成员。');
          if (access.isGlobalCapability(actor, grant.capability_code)) continue;
          if (grant.scope_type === 'SELF') { await access.assertMemberScope(actor, grant.capability_code, id, semester.id, client); continue; }
          const delegable = departmentGrantCanBeDelegated(
            (actor.organizationGrants ?? []).filter(g => g.scopeType !== 'GLOBAL'),
            { capabilityCode: grant.capability_code, scopeType: grant.scope_type }, grant.department_id, departments,
          );
          if (!delegable) throw new ForbiddenException('不能任免超出本人功能权限或管理范围的职务。');
          // Scoped personal DENY takes priority over a department grant.
          await access.assertMemberScope(actor, grant.capability_code, id, semester.id, client);
        }
      }
      if (!isSystemDeveloper(actor) && actor.role !== 'admin' && !access.isGlobalCapability(actor, 'organization.structure.manage')) {
        const editedDepartments = [...new Set([
          ...departmentIds.filter(departmentId => !oldDepartments.some(old => old.department_id === departmentId && old.is_primary === (departmentId === dto.primaryDepartmentId))),
          ...oldDepartments.filter(old => !departmentIds.includes(old.department_id) || old.is_primary !== (old.department_id === dto.primaryDepartmentId)).map(old => old.department_id),
        ])];
        const removedCodes = before.filter(old => !dto.positionCodes.includes(old.position_code)).map(old => old.position_code);
        const removedDepartments = removedCodes.length ? (await client.query<{ department_id: string }>(
          'SELECT department_id FROM organization_positions WHERE code=ANY($1::varchar[])', [removedCodes],
        )).rows.map(position => position.department_id) : [];
        for (const departmentId of [...editedDepartments, ...removedDepartments]) {
          if (!departmentGrantCanBeDelegated(actor.organizationGrants ?? [],
            { capabilityCode: 'organization.structure.manage', scopeType: 'DEPARTMENT' }, departmentId, departments)) {
            throw new ForbiddenException('不能调整本人管理部门之外的归属或任职；跨部门转移请由有权限的管理者处理。');
          }
        }
      }
      const departmentsToEnd = oldDepartments.filter(old => !departmentIds.includes(old.department_id)
        || old.is_primary !== (old.department_id===dto.primaryDepartmentId)).map(old=>old.department_id);
      if (departmentsToEnd.length) await client.query(`UPDATE member_department_memberships
        SET ended_at=GREATEST(NOW(),started_at),ended_by=$3
        WHERE user_id=$1 AND semester_id=$2 AND ended_at IS NULL AND department_id=ANY($4::uuid[])`,
      [id,semester.id,actor.id,departmentsToEnd]);
      for (const departmentId of departmentIds) {
        if (oldDepartments.some(old=>old.department_id===departmentId) && !departmentsToEnd.includes(departmentId)) continue;
        await client.query(
          `INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,assigned_by)
           VALUES($1,$2,$3,$4,$5)`, [semester.id,id,departmentId,departmentId===dto.primaryDepartmentId,actor.id],
        );
      }
      await client.query(`UPDATE member_position_assignments SET ended_at=GREATEST(NOW(),started_at),ended_by=$3
        WHERE user_id=$1 AND (semester_id=$2 OR semester_id IS NULL) AND ended_at IS NULL
          AND NOT(position_code=ANY($4::varchar[]))`, [id,semester.id,actor.id,dto.positionCodes]);
      for (const position of positions) if (!before.some(p => p.position_code === position.code)) await client.query(
        `INSERT INTO member_position_assignments(semester_id,user_id,position_code,department_id,position_name_snapshot,assigned_by)
         VALUES($1,$2,$3,$4,$5,$6)`, [semester.id,id,position.code,position.department_id,position.name,actor.id],
      );
      let primary = departments.find(d => d.id === dto.primaryDepartmentId);
      let legacy: string | null = null;
      const seen = new Set<string>();
      while (primary && !seen.has(primary.id)) {
        seen.add(primary.id);
        if (primary.legacyDutyGroup) { legacy = primary.legacyDutyGroup; break; }
        primary = departments.find(d => d.id === primary?.parentId);
      }
      const label = departments.find(d => d.id === dto.primaryDepartmentId)?.name
        ?? (member.member_type.startsWith('reserve') ? '预备役' : member.member_type==='retired' ? '已退队' : null);
      await client.query('UPDATE semester_memberships SET duty_group=$3,org_unit=$4,updated_at=CLOCK_TIMESTAMP() WHERE user_id=$1 AND semester_id=$2', [id,semester.id,legacy,label]);
      const saved = (await client.query<{ updated_at: Date }>('UPDATE users SET org_unit=$2,updated_at=CLOCK_TIMESTAMP() WHERE id=$1 RETURNING updated_at', [id,label])).rows[0];
      await endIneligibleSquadAssignments(client, semester.id, id, actor.id);
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES($1,'organization.appointments.update','user',$2,$3::jsonb)`, [actor.id,id,JSON.stringify({semesterId:semester.id,
        before:{departments:oldDepartments,positions:before},after:{primaryDepartmentId:dto.primaryDepartmentId ?? null,departmentIds,positionCodes:dto.positionCodes}})]);
      return { message:'部门和兼任职务已保存，原任职记录已保留。', updatedAt:saved.updated_at };
    });
  }
}
