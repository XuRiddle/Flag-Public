import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuthorizationService, type CapabilityCode } from './authorization';
import type { DatabaseService } from './database.service';
import { departmentContains, departmentGrantCanBeDelegated, departmentIsUsable, type AppointmentDepartment } from './organization-appointments.policy';
import { isGlobalCapability, OrganizationAccessService } from './organization-access';
import { DUTY_GROUPS, POSITION_CODES, type DutyGroup } from './organization-policy';
import { isSystemDeveloper } from './system-access';
import type { AuthUser, MemberType, UserRole } from './types';
type DirectoryRunner = Pick<DatabaseService,'query'>;

export interface DirectoryDepartment extends AppointmentDepartment { code: string; name: string; legacyDutyGroup: DutyGroup | null }
export interface DirectoryPosition { code: string; departmentId: string; name: string; isActive: boolean }
export interface DirectoryProfile {
  memberType: MemberType;
  role?: UserRole;
  primaryDepartmentId?: string | null;
  dutyGroup?: DutyGroup | null;
  positionCodes?: readonly string[];
}
export interface OrganizationSelection {
  primaryDepartmentId: string | null;
  dutyGroup: DutyGroup | null;
  orgUnit: string | null;
  positionCodes: string[];
  departmentIds: string[];
  departments: DirectoryDepartment[];
  positions: DirectoryPosition[];
  previousDepartmentIds: string[];
  previousPositionCodes: string[];
  previousPrimaryDepartmentId: string | null;
}
export function organizationSelectionChangesAppointments(selection: OrganizationSelection): boolean {
  return selection.primaryDepartmentId!==selection.previousPrimaryDepartmentId
    || selection.positionCodes.some(code=>!selection.previousPositionCodes.includes(code))
    || selection.previousPositionCodes.some(code=>!selection.positionCodes.includes(code));
}
const legacyCodes = new Set<string>(POSITION_CODES);

export function legacyDepartmentGroup(departments: readonly DirectoryDepartment[], id: string | null): DutyGroup | null {
  const byId = new Map(departments.map(item => [item.id, item]));
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const department = byId.get(current);
    if (!department) return null;
    if (department.legacyDutyGroup && DUTY_GROUPS.includes(department.legacyDutyGroup)) return department.legacyDutyGroup;
    current = department.parentId;
  }
  return null;
}

export async function loadOrganizationDepartments(client: DirectoryRunner): Promise<DirectoryDepartment[]> {
  await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
  return (await client.query<DirectoryDepartment>(`SELECT id,parent_id AS "parentId",code,name,is_active AS "isActive",legacy_duty_group AS "legacyDutyGroup"
    FROM organization_departments ORDER BY sort_order,id FOR SHARE`)).rows;
}

/** Resolve the old dutyGroup projection without replacing an existing custom primary department. */
export async function resolveOrganizationSelection(client: DirectoryRunner, profile: DirectoryProfile,
  options: { semesterId: string; userId?: string; preserveExisting?: boolean; allowTeamFallback?: boolean }): Promise<OrganizationSelection> {
  const departments = await loadOrganizationDepartments(client);
  const previousDepartments = options.userId ? (await client.query<{ department_id: string; is_primary: boolean }>(
    'SELECT department_id,is_primary FROM member_department_memberships WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL FOR UPDATE', [options.semesterId, options.userId],
  )).rows : [];
  const previousPositions = options.userId ? (await client.query<{ position_code: string; semester_id: string | null }>(
    'SELECT position_code,semester_id FROM member_position_assignments WHERE user_id=$1 AND (semester_id=$2 OR semester_id IS NULL) AND ended_at IS NULL FOR UPDATE', [options.userId, options.semesterId],
  )).rows : [];
  const previousPrimaryDepartmentId = previousDepartments.find(item => item.is_primary)?.department_id ?? null;
  let primaryDepartmentId: string | null;
  if (profile.primaryDepartmentId !== undefined) primaryDepartmentId = profile.primaryDepartmentId;
  else {
    const previous = departments.find(item => item.id === previousPrimaryDepartmentId);
    const customPrimary = previous && !DUTY_GROUPS.some(group => group === previous.code);
    if (options.preserveExisting !== false && previous && (customPrimary || profile.dutyGroup === undefined)) primaryDepartmentId = previous.id;
    else if (profile.dutyGroup) primaryDepartmentId = departments.find(item => item.legacyDutyGroup === profile.dutyGroup)?.id ?? null;
    else primaryDepartmentId = previousPrimaryDepartmentId ?? (profile.memberType === 'formal' && !options.allowTeamFallback
      ? null : departments.find(item => item.code === 'TEAM')?.id ?? null);
  }
  let positionCodes = profile.positionCodes === undefined ? previousPositions.map(item => item.position_code) : [...profile.positionCodes];
  if (options.preserveExisting !== false) positionCodes = [...new Set([...positionCodes, ...previousPositions.filter(item => item.semester_id === null
    || profile.primaryDepartmentId === undefined && !legacyCodes.has(item.position_code)).map(item => item.position_code)])];
  if (positionCodes.length > 100 || positionCodes.some(code => typeof code !== 'string' || !code || code.length > 40) || new Set(positionCodes).size !== positionCodes.length) throw new BadRequestException('职务选择无效，请从当前目录中选择。');
  const positions = positionCodes.length ? (await client.query<DirectoryPosition>(
    'SELECT code,department_id AS "departmentId",name,is_active AS "isActive" FROM organization_positions WHERE code=ANY($1::varchar[]) FOR SHARE', [positionCodes],
  )).rows : [];
  if (positions.length !== positionCodes.length) throw new BadRequestException('部分职务不存在，请重新读取目录。');
  for (const position of positions) {
    if ((!position.isActive || !departmentIsUsable(departments, position.departmentId)) && !previousPositions.some(item => item.position_code === position.code)) throw new BadRequestException('部分职务或所属部门已停用，请重新选择。');
  }
  const role = profile.role ?? 'member';
  if (role === 'observer') {
    if (positionCodes.length || profile.primaryDepartmentId || profile.dutyGroup) throw new BadRequestException('参观者不能分配部门或职务。');
    primaryDepartmentId = null;
  }
  if (profile.memberType === 'retired' && positionCodes.some(code => !previousPositions.some(item => item.position_code === code))) throw new BadRequestException('已退队人员不能新增在役职务。');
  if (profile.memberType === 'formal' && !primaryDepartmentId) throw new BadRequestException('正式役队员需要选择主部门。');
  if (primaryDepartmentId && !departmentIsUsable(departments, primaryDepartmentId)) throw new BadRequestException('主部门或其上级已停用，请重新选择。');
  // An old profile save must not fabricate extra department memberships for a
  // pre-existing permanent appointment. Full reconciliation belongs to the
  // dedicated appointments editor; only a newly selected role adds its unit.
  const departmentIds = [...new Set([...(primaryDepartmentId ? [primaryDepartmentId] : []), ...positions.filter(item=>
    !previousPositions.some(previous=>previous.position_code===item.code)
      || previousDepartments.some(previous=>previous.department_id===item.departmentId)).map(item => item.departmentId)])];
  return { primaryDepartmentId, dutyGroup: legacyDepartmentGroup(departments, primaryDepartmentId),
    orgUnit: primaryDepartmentId ? departments.find(item => item.id === primaryDepartmentId)!.name : role === 'observer' || profile.memberType === 'retired' ? '已退队' : '预备役',
    positionCodes, departmentIds, departments, positions, previousDepartmentIds: previousDepartments.map(item => item.department_id),
    previousPositionCodes: previousPositions.map(item => item.position_code), previousPrimaryDepartmentId };
}

/** Legacy profile edits preserve explicit secondary memberships; the appointments editor owns full replacement. */
export async function syncMemberDepartmentSelection(client: DirectoryRunner, semesterId: string, userId: string, actorId: string, selection: OrganizationSelection) {
  const desired = new Set([...selection.previousDepartmentIds, ...selection.departmentIds]);
  if (selection.previousPrimaryDepartmentId && selection.previousPrimaryDepartmentId !== selection.primaryDepartmentId
    && !selection.positions.some(position => position.departmentId === selection.previousPrimaryDepartmentId)) desired.delete(selection.previousPrimaryDepartmentId);
  await client.query(`UPDATE member_department_memberships SET ended_at=GREATEST(NOW(),started_at),ended_by=$3
    WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL
      AND (NOT(department_id=ANY($4::uuid[])) OR is_primary IS DISTINCT FROM (department_id IS NOT DISTINCT FROM $5::uuid))`,
    [semesterId,userId,actorId,[...desired],selection.primaryDepartmentId]);
  for (const departmentId of desired) {
    await client.query(`INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,assigned_by)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(semester_id,user_id,department_id) WHERE ended_at IS NULL
      DO NOTHING`, [semesterId,userId,departmentId,departmentId===selection.primaryDepartmentId,actorId]);
  }
}

export function assertDepartmentOperation(actor: AuthUser, capability: CapabilityCode, departmentId: string | null, departments: readonly DirectoryDepartment[]) {
  if (actor.role === 'observer') throw new ForbiddenException('参观者不能修改队伍资料。');
  if (isGlobalCapability(actor, capability)) return;
  if (!actor.capabilities.includes(capability) || !departmentId || !(actor.organizationGrants ?? []).some(grant => grant.capabilityCode === capability
    && (grant.scopeType === 'DEPARTMENT' && grant.departmentId === departmentId || grant.scopeType === 'SUBTREE' && Boolean(grant.departmentId && departmentContains(departments, grant.departmentId, departmentId))))) throw new ForbiddenException('所选部门不在当前职务的管理范围内。');
}

export async function assertOrganizationSelectionDelegable(client: DirectoryRunner, actor: AuthUser, semesterId: string,
  selection: OrganizationSelection, targetId?: string, capability: CapabilityCode = 'organization.structure.manage',
  options: { recheckRetainedPositions?: boolean } = {}) {
  const access = new OrganizationAccessService(client);
  if (targetId) await access.assertMemberScope(actor, capability, targetId, semesterId, client);
  else assertDepartmentOperation(actor, capability, selection.primaryDepartmentId, selection.departments);
  if (isSystemDeveloper(actor) || await new AuthorizationService(client).hasFullAdministratorPermissions(actor)) return;
  for (const departmentId of selection.departmentIds.filter(id => !selection.previousDepartmentIds.includes(id))) assertDepartmentOperation(actor, capability, departmentId, selection.departments);
  if (selection.previousPrimaryDepartmentId && selection.primaryDepartmentId !== selection.previousPrimaryDepartmentId) assertDepartmentOperation(actor, capability, selection.previousPrimaryDepartmentId, selection.departments);
  const removedCodes = selection.previousPositionCodes.filter(code => !selection.positionCodes.includes(code));
  if (removedCodes.length) {
    const removed = (await client.query<{department_id:string}>('SELECT department_id FROM organization_positions WHERE code=ANY($1::varchar[])',[removedCodes])).rows;
    for (const position of removed) assertDepartmentOperation(actor, capability, position.department_id, selection.departments);
  }
  const affectedCodes = options.recheckRetainedPositions ? selection.positionCodes
    : selection.positionCodes.filter(code => !selection.previousPositionCodes.includes(code));
  const changedCodes = [...affectedCodes, ...removedCodes];
  if (!changedCodes.length) return;
  const grants = (await client.query<{ capability_code: CapabilityCode; scope_type: string; department_id: string }>(`SELECT g.capability_code,g.scope_type,p.department_id
    FROM organization_position_grants g JOIN organization_positions p ON p.code=g.position_code WHERE p.code=ANY($1::varchar[])`, [changedCodes])).rows;
  for (const grant of grants) {
    if (access.isGlobalCapability(actor, grant.capability_code)) continue;
    if ((actor.capabilityOverrides??[]).some(override=>override.effect==='DENY'&&override.capabilityCode===grant.capability_code)) throw new ForbiddenException('该功能还存在个人拒绝限制，请由具有完整范围的管理者任免此职务。');
    if (grant.scope_type === 'SELF' && targetId) { await access.assertMemberScope(actor, grant.capability_code, targetId, semesterId, client); continue; }
    if (!departmentGrantCanBeDelegated(actor.organizationGrants ?? [], { capabilityCode: grant.capability_code, scopeType: grant.scope_type }, grant.department_id, selection.departments)) throw new ForbiddenException('不能任免超出本人功能权限或管理范围的职务。');
    if (targetId) await access.assertMemberScope(actor, grant.capability_code, targetId, semesterId, client);
  }
}

export async function ensureTeamAdminAppointment(client: DirectoryRunner, userId: string, actor: AuthUser) {
  if (!isSystemDeveloper(actor) && !(await new AuthorizationService(client).hasFullAdministratorPermissions(actor))) throw new ForbiddenException('只有完整管理权限或平台开发者可以授予全权管理职务。');
  const position = (await client.query<{ code: string }>("SELECT code FROM organization_positions WHERE code='TEAM_ADMIN' AND is_active FOR SHARE")).rows[0];
  if (!position) throw new BadRequestException('全权管理职务尚未就绪，不能建立管理员级账号。');
  await client.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
    SELECT NULL,$1,'TEAM_ADMIN',$2 WHERE NOT EXISTS(SELECT 1 FROM member_position_assignments
      WHERE user_id=$1 AND position_code='TEAM_ADMIN' AND semester_id IS NULL AND ended_at IS NULL)`, [userId,actor.id]);
}
