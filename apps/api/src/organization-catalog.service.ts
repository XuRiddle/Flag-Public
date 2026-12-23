import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { DatabaseError } from 'pg';
import { DatabaseService } from './database.service';
import { currentAppointmentTermSql, currentPositionHoldersSql } from './member-organization';
import { eligibleRosterSql } from './semester-transition-roster';
import { organizationCapabilityOptions, validatePositionGrants } from './organization-grant-policy';
import type { CreateOrganizationDepartmentDto, CreateOrganizationPositionDto, UpdateOrganizationDepartmentDto, UpdateOrganizationPositionDto } from './organization-catalog.dto';
import type { OrganizationCapabilityOption, OrganizationCatalog, OrganizationCatalogPosition, OrganizationDepartment, OrganizationGrantScope, OrganizationPositionGrant, PublicOrganizationCatalog } from './organization-catalog.types';
import { isSystemDeveloper } from './system-access';
import type { AuthUser } from './types';

type Runner = Pick<DatabaseService, 'query'>;
const maxDepartmentDepth = 12;
const departmentFields = 'id, parent_id AS "parentId", code, name, description, sort_order AS "sortOrder", is_active AS "isActive", is_builtin AS "isBuiltin", legacy_duty_group AS "legacyDutyGroup"';
const positionFields = 'code, department_id AS "departmentId", name, description, sort_order AS "sortOrder", is_active AS "isActive", is_builtin AS "isBuiltin"';
const groupLabels: Record<string, string> = {
  auth: '账号基础', dashboard: '工作台', leave: '请假与审批', attendance: '训练与考勤', score: '计分与统计',
  inventory: '物资库存', asset: '物资借还', member: '队员管理', approval: '审批关系', report: '报表导出',
  semester: '学期管理', organization: '组织架构', developer: '平台与日志', audit: '平台与日志',
};

export function validateOrganizationDepartmentTree(departments: ReadonlyArray<Pick<OrganizationDepartment, 'id' | 'parentId'>>): void {
  const nodes = new Map(departments.map(node => [node.id, node]));
  const depths = new Map<string, number>();
  for (const node of departments) {
    const path = new Set<string>();
    let current: typeof node | undefined = node;
    let depth = 0;
    while (current) {
      if (path.has(current.id)) throw new BadRequestException('部门不能放到自己或下属部门下面。');
      path.add(current.id); depth++;
      if (depth > maxDepartmentDepth) throw new BadRequestException(`部门最多支持${maxDepartmentDepth}级，请调整上级部门。`);
      if (!current.parentId) break;
      const cached = depths.get(current.parentId);
      if (cached !== undefined) { depth += cached; break; }
      current = nodes.get(current.parentId);
      if (!current) throw new BadRequestException('上级部门不存在，请重新选择。');
    }
    if (depth > maxDepartmentDepth) throw new BadRequestException(`部门最多支持${maxDepartmentDepth}级，请调整上级部门。`);
    depths.set(node.id, depth);
  }
}

function text(value: unknown, label: string, max: number, empty = false): string {
  if (typeof value !== 'string') throw new BadRequestException(`${label}格式无效。`);
  const normalized = value.trim();
  if ((!empty && !normalized) || normalized.length > max || normalized.includes('\0')
    || (!empty && /[\u0000-\u001f\u007f]/.test(normalized))) throw new BadRequestException(`${label}长度或内容无效。`);
  return normalized;
}
function sortOrder(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < -100000 || value > 100000) throw new BadRequestException('排序值必须是-100000到100000之间的整数。');
  return value;
}
function active(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new BadRequestException('启用状态必须为布尔值。');
  return value;
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && isUUID(value);
}

@Injectable()
export class OrganizationCatalogService {
  constructor(private readonly db: DatabaseService) {}

  private assertWrite(actor: AuthUser, dto: unknown, allowed: readonly string[], required: readonly string[] = []) {
    if (!actor || !isSystemDeveloper(actor)) throw new ForbiddenException('部门、职务和权限定义仅向平台开发者开放。');
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)
      || Object.keys(dto).some(key => !['expectedRevision', ...allowed].includes(key))
      || !['expectedRevision', ...required].every(key => Object.hasOwn(dto, key))) throw new BadRequestException('组织配置字段不完整，或包含不支持的字段。');
    const revision = (dto as { expectedRevision: unknown }).expectedRevision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) throw new BadRequestException('组织配置版本无效，请重新读取。');
  }
  private async revision(runner: Runner, lock: 'SHARE' | 'UPDATE'): Promise<number> {
    const row = (await runner.query<{ revision: number }>(`SELECT revision FROM organization_schema_state WHERE id=TRUE FOR ${lock}`)).rows[0];
    if (!row) throw new ServiceUnavailableException('组织配置暂时不可用。');
    return row.revision;
  }
  private async expectedRevision(runner: Runner, expected: number): Promise<number> {
    const revision = await this.revision(runner, 'UPDATE');
    if (revision !== expected) throw new ConflictException('组织架构已由其他开发者修改，请重新读取后保存。');
    return revision;
  }
  private async bump(runner: Runner, actor: AuthUser): Promise<number> {
    return (await runner.query<{ revision: number }>(`UPDATE organization_schema_state SET revision=revision+1, updated_at=NOW(), updated_by=$1 WHERE id=TRUE RETURNING revision`, [actor.id])).rows[0].revision;
  }
  private async audit(runner: Runner, actor: AuthUser, action: string, entity: string, id: string | null, details: unknown) {
    await runner.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5::jsonb)`, [actor.id, action, entity, id, JSON.stringify(details)]);
  }
  private async readCatalog(runner: Runner, revision: number): Promise<OrganizationCatalog> {
    const [departments, positions, grants, capabilities] = await Promise.all([
      runner.query<OrganizationDepartment>(`SELECT ${departmentFields},
        (SELECT COUNT(DISTINCT membership.user_id)::int FROM member_department_memberships membership
          JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active=TRUE AND semester.status IN ('ACTIVE','REVIEW')
          JOIN semester_memberships sm ON sm.semester_id=membership.semester_id AND sm.user_id=membership.user_id
          JOIN users u ON u.id=membership.user_id
          WHERE membership.department_id=department.id AND membership.ended_at IS NULL AND membership.started_at<=NOW()
            AND ${eligibleRosterSql}) AS "activeMemberCount",
        (SELECT COUNT(*)::int FROM member_department_memberships membership
          JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active=TRUE AND semester.status IN ('ACTIVE','REVIEW')
          WHERE membership.department_id=department.id AND membership.ended_at IS NULL) AS "openMembershipCount",
        (SELECT COUNT(*)::int FROM organization_positions position WHERE position.department_id=department.id AND position.is_active=TRUE) AS "activePositionCount",
        (SELECT COUNT(*)::int FROM organization_departments child WHERE child.parent_id=department.id AND child.is_active=TRUE) AS "childCount"
        FROM organization_departments department ORDER BY sort_order,name,id`),
      runner.query<Omit<OrganizationCatalogPosition, 'grants'>>(`WITH current_holders AS (${currentPositionHoldersSql})
        SELECT ${positionFields},
        (SELECT COUNT(*)::int FROM current_holders holder WHERE holder.position_code=position.code) AS "activeMemberCount",
        (SELECT COUNT(*)::int FROM member_position_assignments assignment
         WHERE assignment.position_code=position.code AND assignment.ended_at IS NULL AND ${currentAppointmentTermSql}) AS "openAppointmentCount"
        FROM organization_positions position ORDER BY sort_order,name,code`),
      runner.query<OrganizationPositionGrant & { positionCode: string }>(`SELECT position_code AS "positionCode",capability_code AS "capabilityCode",scope_type AS "scopeType" FROM organization_position_grants ORDER BY position_code,capability_code`),
      runner.query<{ code: string; name: string; description: string }>(`SELECT code,name,description FROM capability_catalog ORDER BY code`),
    ]);
    const metadata = new Map<string, ReturnType<typeof organizationCapabilityOptions>[number]>(organizationCapabilityOptions().map(option => [option.code, option]));
    const capabilityOptions: OrganizationCapabilityOption[] = capabilities.rows.flatMap(option => {
      const policy = metadata.get(option.code);
      if (!policy) return [];
      return [{ ...option, group: groupLabels[option.code.split('.')[0]] ?? '其他功能', scopeTypes: [...policy.allowedScopes] as OrganizationGrantScope[] }];
    });
    return { revision, departments: departments.rows, positions: positions.rows.map(position => ({ ...position, grants: grants.rows.filter(grant => grant.positionCode === position.code).map(({ capabilityCode, scopeType }) => ({ capabilityCode, scopeType })) })), capabilityOptions, maxDepartmentDepth };
  }
  getCatalog(): Promise<OrganizationCatalog> {
    return this.db.transaction(async client => this.readCatalog(client, await this.revision(client, 'SHARE')));
  }
  async getPublicCatalog(): Promise<PublicOrganizationCatalog> {
    const catalog = await this.getCatalog();
    const departments = catalog.departments.filter(department => department.isActive);
    const activeIds = new Set(departments.map(department => department.id));
    return { revision: catalog.revision,
      departments: departments.map(({ id, parentId, code, name, sortOrder, legacyDutyGroup }) => ({ id, parentId, code, name, sortOrder, legacyDutyGroup })),
      positions: catalog.positions.filter(position => position.isActive && activeIds.has(position.departmentId)).map(({ code, departmentId, name, description, sortOrder }) => ({ code, departmentId, name, description, sortOrder })),
    };
  }
  private async departments(runner: Runner): Promise<OrganizationDepartment[]> {
    return (await runner.query<OrganizationDepartment>(`SELECT ${departmentFields} FROM organization_departments ORDER BY id FOR UPDATE`)).rows;
  }
  private parentId(value: unknown, nodes: OrganizationDepartment[], fallback: string | null): string | null {
    if (value === undefined) return fallback;
    if (value === null) return null;
    if (!validId(value) || !nodes.some(node => node.id === value)) throw new BadRequestException('上级部门不存在，请重新选择。');
    return value;
  }
  private requireActiveDepartment(id: string, nodes: OrganizationDepartment[]) {
    const department = nodes.find(node => node.id === id);
    if (!department?.isActive) throw new BadRequestException('所选部门不存在或已停用。');
    return department;
  }
  private async grants(runner: Runner, value: unknown): Promise<OrganizationPositionGrant[]> {
    if (!Array.isArray(value) || value.length > 200 || value.some(grant => !grant || typeof grant !== 'object' || Array.isArray(grant)
      || Object.keys(grant).length !== 2 || !['capabilityCode', 'scopeType'].every(key => Object.hasOwn(grant, key)))) throw new BadRequestException('职务权限格式无效。');
    const prepared = validatePositionGrants(value).map(grant => ({ capabilityCode: grant.capabilityCode, scopeType: grant.scopeType as OrganizationGrantScope })).sort((a, b) => a.capabilityCode.localeCompare(b.capabilityCode));
    if (new Set(prepared.map(grant => grant.capabilityCode)).size !== prepared.length) throw new BadRequestException('同一职务的同一功能只能配置一个管理范围。');
    if (prepared.length) {
      const rows = (await runner.query<{ code: string }>('SELECT code FROM capability_catalog WHERE code=ANY($1::varchar[])', [prepared.map(grant => grant.capabilityCode)])).rows;
      if (rows.length !== prepared.length) throw new BadRequestException('部分功能权限不存在，请重新读取目录。');
    }
    return prepared;
  }
  private async replaceGrants(runner: Runner, code: string, grants: OrganizationPositionGrant[]) {
    await runner.query('DELETE FROM organization_position_grants WHERE position_code=$1', [code]);
    for (const grant of grants) await runner.query('INSERT INTO organization_position_grants(position_code,capability_code,scope_type) VALUES($1,$2,$3)', [code, grant.capabilityCode, grant.scopeType]);
  }
  private duplicate(error: unknown, message: string): never {
    if ((error as DatabaseError).code === '23505') throw new ConflictException(message);
    throw error;
  }

  async createDepartment(actor: AuthUser, dto: CreateOrganizationDepartmentDto): Promise<OrganizationCatalog> {
    this.assertWrite(actor, dto, ['name', 'parentId', 'description', 'sortOrder', 'isActive'], ['name']);
    const name = text(dto.name, '部门名称', 80), description = dto.description === undefined ? '' : text(dto.description, '部门说明', 500, true);
    const order = dto.sortOrder === undefined ? 0 : sortOrder(dto.sortOrder), isActive = dto.isActive === undefined ? true : active(dto.isActive);
    try {
      return await this.db.transaction(async client => {
        await this.expectedRevision(client, dto.expectedRevision);
        const nodes = await this.departments(client);
        const parentId = this.parentId(dto.parentId, nodes, nodes.find(node => node.code === 'TEAM')?.id ?? null);
        if (parentId) this.requireActiveDepartment(parentId, nodes);
        const id = randomUUID(), code = 'D_' + randomUUID().replace(/-/g, '').toUpperCase();
        validateOrganizationDepartmentTree([...nodes, { id, parentId }]);
        await client.query(`INSERT INTO organization_departments(id,parent_id,code,name,description,sort_order,is_active,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`, [id, parentId, code, name, description, order, isActive, actor.id]);
        const revision = await this.bump(client, actor);
        await this.audit(client, actor, 'organization.department.create', 'organization_department', id, { revision, after: { id, parentId, code, name, description, sortOrder: order, isActive } });
        return { ...await this.readCatalog(client, revision), createdDepartmentId: id };
      });
    } catch (error) { return this.duplicate(error, '相同上级部门下已存在同名部门。'); }
  }

  async updateDepartment(actor: AuthUser, id: string, dto: UpdateOrganizationDepartmentDto): Promise<OrganizationCatalog> {
    this.assertWrite(actor, dto, ['name', 'parentId', 'description', 'sortOrder', 'isActive']);
    if (!validId(id)) throw new BadRequestException('部门编号无效。');
    try {
      return await this.db.transaction(async client => {
        const currentRevision = await this.expectedRevision(client, dto.expectedRevision);
        const nodes = await this.departments(client), before = nodes.find(node => node.id === id);
        if (!before) throw new NotFoundException('部门不存在。');
        const after = { ...before,
          name: dto.name === undefined ? before.name : text(dto.name, '部门名称', 80),
          parentId: this.parentId(dto.parentId, nodes, before.parentId),
          description: dto.description === undefined ? before.description : text(dto.description, '部门说明', 500, true),
          sortOrder: dto.sortOrder === undefined ? before.sortOrder : sortOrder(dto.sortOrder),
          isActive: dto.isActive === undefined ? before.isActive : active(dto.isActive),
        };
        if (before.code === 'TEAM' && (!after.isActive || after.parentId !== null)) throw new BadRequestException('队伍根部门可改名称和说明，但必须保持启用且不能设置上级。');
        if (after.parentId && (after.isActive || after.parentId !== before.parentId)) this.requireActiveDepartment(after.parentId, nodes);
        validateOrganizationDepartmentTree(nodes.map(node => node.id === id ? after : node));
        if (before.isActive && !after.isActive) {
          const catalog = await this.readCatalog(client, currentRevision);
          const occupied = catalog.departments.find(node => node.id === id)!;
          const openMembershipCount = occupied.openMembershipCount ?? occupied.activeMemberCount;
          if (occupied.childCount || openMembershipCount || occupied.activePositionCount) throw new ConflictException({
            message: '部门仍有未结束的成员归属、启用职务或下属部门，请先处理这些关联。',
            childCount: occupied.childCount, activeMemberCount: occupied.activeMemberCount, openMembershipCount,
            activePositionCount: occupied.activePositionCount,
          });
        }
        if (['name', 'parentId', 'description', 'sortOrder', 'isActive'].every(key => before[key as keyof OrganizationDepartment] === after[key as keyof OrganizationDepartment])) return this.readCatalog(client, currentRevision);
        await client.query(`UPDATE organization_departments SET parent_id=$2,name=$3,description=$4,sort_order=$5,is_active=$6,updated_at=NOW(),updated_by=$7 WHERE id=$1`, [id, after.parentId, after.name, after.description, after.sortOrder, after.isActive, actor.id]);
        const revision = await this.bump(client, actor);
        await this.audit(client, actor, 'organization.department.update', 'organization_department', id, { revision, before, after });
        return this.readCatalog(client, revision);
      });
    } catch (error) { return this.duplicate(error, '相同上级部门下已存在同名部门。'); }
  }

  async createPosition(actor: AuthUser, dto: CreateOrganizationPositionDto): Promise<OrganizationCatalog> {
    this.assertWrite(actor, dto, ['name', 'departmentId', 'description', 'sortOrder', 'isActive', 'grants'], ['name', 'departmentId', 'grants']);
    if (!validId(dto.departmentId)) throw new BadRequestException('所属部门编号无效。');
    const name = text(dto.name, '职务名称', 80), description = dto.description === undefined ? '' : text(dto.description, '职务说明', 500, true);
    const order = dto.sortOrder === undefined ? 0 : sortOrder(dto.sortOrder), isActive = dto.isActive === undefined ? true : active(dto.isActive);
    try {
      return await this.db.transaction(async client => {
        await this.expectedRevision(client, dto.expectedRevision);
        this.requireActiveDepartment(dto.departmentId, await this.departments(client));
        const grants = await this.grants(client, dto.grants), code = 'P_' + randomUUID().replace(/-/g, '').toUpperCase();
        await client.query(`INSERT INTO organization_positions(code,department_id,name,description,sort_order,is_active,is_builtin,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,FALSE,$7,$7)`, [code, dto.departmentId, name, description, order, isActive, actor.id]);
        await this.replaceGrants(client, code, grants);
        const revision = await this.bump(client, actor);
        await this.audit(client, actor, 'organization.position.create', 'organization_position', null, { revision, positionCode: code, after: { code, departmentId: dto.departmentId, name, description, sortOrder: order, isActive, grants } });
        return { ...await this.readCatalog(client, revision), createdPositionCode: code };
      });
    } catch (error) { return this.duplicate(error, '该部门中已存在同名职务。'); }
  }

  async updatePosition(actor: AuthUser, code: string, dto: UpdateOrganizationPositionDto): Promise<OrganizationCatalog> {
    this.assertWrite(actor, dto, ['name', 'departmentId', 'description', 'sortOrder', 'isActive', 'grants', 'endAppointments']);
    if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(code)) throw new BadRequestException('职务编号无效。');
    if (dto.departmentId !== undefined && !validId(dto.departmentId)) throw new BadRequestException('所属部门编号无效。');
    if (dto.endAppointments !== undefined) active(dto.endAppointments);
    try {
      return await this.db.transaction(async client => {
        const currentRevision = await this.expectedRevision(client, dto.expectedRevision);
        const locked = (await client.query<OrganizationCatalogPosition>(`SELECT ${positionFields} FROM organization_positions WHERE code=$1 FOR UPDATE`, [code])).rows[0];
        if (!locked) throw new NotFoundException('职务不存在。');
        const catalog = await this.readCatalog(client, currentRevision), before = catalog.positions.find(position => position.code === code)!;
        const after = { ...before,
          departmentId: dto.departmentId === undefined ? before.departmentId : dto.departmentId,
          name: dto.name === undefined ? before.name : text(dto.name, '职务名称', 80),
          description: dto.description === undefined ? before.description : text(dto.description, '职务说明', 500, true),
          sortOrder: dto.sortOrder === undefined ? before.sortOrder : sortOrder(dto.sortOrder),
          isActive: dto.isActive === undefined ? before.isActive : active(dto.isActive),
          grants: dto.grants === undefined ? before.grants : await this.grants(client, dto.grants),
        };
        if (after.isActive || after.departmentId !== before.departmentId) this.requireActiveDepartment(after.departmentId, await this.departments(client));
        const appointmentCounts = { activeMemberCount: before.activeMemberCount, openAppointmentCount: before.openAppointmentCount };
        if (after.departmentId !== before.departmentId && before.openAppointmentCount) throw new ConflictException({ message: '该职务还有未结束的任职记录，请先处理任职再调整所属部门。', ...appointmentCounts });
        if (dto.endAppointments && after.isActive) throw new BadRequestException('结束全部任职仅可与停用职务同时进行。');
        if (!after.isActive && before.openAppointmentCount && !dto.endAppointments) throw new ConflictException({ message: '该职务还有未结束的任职记录，请明确选择结束任职后停用。', ...appointmentCounts, requiresEndAppointments: true });
        let endedAppointmentCount = 0;
        if (!after.isActive && dto.endAppointments) {
          const ended = await client.query(`UPDATE member_position_assignments assignment SET ended_at=GREATEST(NOW(),started_at),ended_by=$2
            WHERE assignment.position_code=$1 AND assignment.ended_at IS NULL AND ${currentAppointmentTermSql} RETURNING id`, [code, actor.id]);
          endedAppointmentCount = ended.rows.length;
        }
        if (!endedAppointmentCount && ['name', 'departmentId', 'description', 'sortOrder', 'isActive'].every(key => before[key as keyof OrganizationCatalogPosition] === after[key as keyof OrganizationCatalogPosition]) && JSON.stringify(before.grants) === JSON.stringify(after.grants)) return catalog;
        await client.query(`UPDATE organization_positions SET department_id=$2,name=$3,description=$4,sort_order=$5,is_active=$6,updated_at=NOW(),updated_by=$7 WHERE code=$1`, [code, after.departmentId, after.name, after.description, after.sortOrder, after.isActive, actor.id]);
        if (dto.grants !== undefined) await this.replaceGrants(client, code, after.grants);
        const revision = await this.bump(client, actor);
        await this.audit(client, actor, 'organization.position.update', 'organization_position', null, { revision, positionCode: code, before, after, endedAppointmentCount });
        return this.readCatalog(client, revision);
      });
    } catch (error) { return this.duplicate(error, '该部门中已存在同名职务。'); }
  }
}
