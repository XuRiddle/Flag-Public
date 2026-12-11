import { Inject, Injectable, SetMetadata } from '@nestjs/common';
import { DatabaseService } from './database.service';
import type { AuthUser, UserRole } from './types';
import { OBSERVER_CAPABILITIES } from './observer-policy';

export const SQUAD_ATTENDANCE_RECORDS = 'attendance.records.manage.squad';
export const DEVELOPER_SETTINGS_MANAGE = 'developer.settings.manage';
export const OPERATION_LOGS_READ = 'audit.logs.read';
export type DeveloperCapability = typeof DEVELOPER_SETTINGS_MANAGE | typeof OPERATION_LOGS_READ;

export const CAPABILITY_CODES = [
  'auth.password.change',
  'dashboard.read',
  'leave.submit',
  'leave.read.own',
  'leave.read.managed',
  'leave.review.assigned',
  'leave.review.unassigned_reserve',
  'leave.review.competition',
  'attendance.read.own',
  'attendance.read.managed',
  'attendance.manage',
  SQUAD_ATTENDANCE_RECORDS,
  'score.read.own',
  'score.read.managed',
  'score.workspace.read',
  'score.workspace.read.squad',
  'score.manage',
  'score.deduct',
  'inventory.read',
  'asset.loan.submit',
  'asset.loan.read.own',
  'asset.loan.read.managed',
  'asset.loan.review.assigned',
  'asset.loan.dispatch.assigned',
  'asset.loan.return.manage',
  'asset.catalog.manage',
  'asset.stock.manage',
  'asset.note.manage',
  'member.read.managed',
  'member.manage',
  'approval.relation.manage',
  'report.export',
  'business.snapshot.export',
  'semester.read',
  'semester.manage',
  'audit.read',
  DEVELOPER_SETTINGS_MANAGE,
  OPERATION_LOGS_READ,
  'organization.squadron.manage',
  'organization.structure.manage',
  'organization.structure.read',
  'organization.squad.manage',
  'organization.squad.configure.all',
  'organization.squad.read.managed',
  'organization.squad.join',
  'leave.review.squad',
  'leave.review.formal',
  'asset.category.propose',
  'asset.category.review',
  'asset.uniform.review',
  'asset.uniform.dispatch',
  'asset.uniform.self_dispatch',
  'asset.non_uniform.issue',
  'asset.non_uniform.consume',
  'asset.non_uniform.return_issued',
] as const;

export type CapabilityCode = (typeof CAPABILITY_CODES)[number];
export type CapabilityEffect = 'ALLOW' | 'DENY';
export type CapabilityScopeType = 'GLOBAL' | 'SEMESTER' | 'SQUADRON' | 'SQUAD';

export interface CapabilityOverride {
  capabilityCode: CapabilityCode;
  effect: CapabilityEffect;
}

export interface CapabilityScope {
  type: Exclude<CapabilityScopeType, 'GLOBAL'>;
  id: string;
}

export const CAPABILITIES_KEY = 'capabilities';
export const RequireCapabilities = (...capabilities: CapabilityCode[]) =>
  SetMetadata(CAPABILITIES_KEY, capabilities);

const capabilityCodeSet = new Set<string>(CAPABILITY_CODES);

export function isCapabilityCode(value: string): value is CapabilityCode {
  return capabilityCodeSet.has(value);
}

export function resolveCapabilityCodes(
  roleCapabilities: readonly CapabilityCode[],
  overrides: readonly CapabilityOverride[],
): CapabilityCode[] {
  const denied = new Set(
    overrides.filter((item) => item.effect === 'DENY').map((item) => item.capabilityCode),
  );
  const effective = new Set(roleCapabilities);
  for (const override of overrides) {
    if (override.effect === 'ALLOW') effective.add(override.capabilityCode);
  }
  for (const capability of denied) effective.delete(capability);
  return [...effective].sort();
}

export function capabilityAllowedInScope(
  globalCapabilities: readonly CapabilityCode[],
  capability: CapabilityCode,
  applicableOverrides: readonly CapabilityOverride[],
): boolean {
  const matchingOverrides = applicableOverrides.filter(
    (item) => item.capabilityCode === capability,
  );
  if (matchingOverrides.some((item) => item.effect === 'DENY')) return false;
  return globalCapabilities.includes(capability)
    || matchingOverrides.some((item) => item.effect === 'ALLOW');
}

export interface OrganizationCapabilityGrant {
  positionCode: string;
  positionName: string;
  departmentId: string | null;
  semesterId?: string | null;
  capabilityCode: CapabilityCode;
  scopeType: 'GLOBAL' | 'DEPARTMENT' | 'SUBTREE' | 'SELF' | 'ASSIGNED_SQUADS';
}
export interface EffectiveCapabilityOverride extends CapabilityOverride {
  scopeType: CapabilityScopeType;
  scopeId: string | null;
}
export interface OrganizationPositionIdentity { code: string; name: string; departmentId: string; departmentName: string }
export interface OrganizationDepartmentIdentity { id: string; name: string; parentId: string | null }
export interface ResolvedAuthorization {
  role: UserRole;
  accountRole: UserRole;
  capabilities: CapabilityCode[];
  globalCapabilities: CapabilityCode[];
  organizationGrants: OrganizationCapabilityGrant[];
  capabilityOverrides: EffectiveCapabilityOverride[];
  organizationPositions: OrganizationPositionIdentity[];
  organizationDepartments: OrganizationDepartmentIdentity[];
}

const protectedTeamCapabilities = new Set<CapabilityCode>(['audit.read', 'business.snapshot.export']);
const ownerRecoveryCapabilities: CapabilityCode[] = ['organization.structure.read', 'organization.structure.manage'];

@Injectable()
export class AuthorizationService {
  constructor(@Inject(DatabaseService) private readonly db: Pick<DatabaseService, 'query'>) {}

  private async getRoleCapabilities(role: UserRole): Promise<CapabilityCode[]> {
    const { rows } = await this.db.query<{ capability_code: string }>(
      `SELECT capability_code FROM role_capabilities WHERE role = $1 ORDER BY capability_code`, [role],
    );
    return rows.map(row => row.capability_code).filter(isCapabilityCode);
  }

  async hasFullAdministratorPermissions(actor: Pick<AuthUser, 'role' | 'capabilities' | 'globalCapabilities' | 'capabilityOverrides'>) {
    if (actor.role !== 'admin') return false;
    const required = (await this.getRoleCapabilities('admin')).filter(code => !protectedTeamCapabilities.has(code));
    const global = actor.globalCapabilities ?? actor.capabilities;
    return required.length > 0 && required.every(code => global.includes(code))
      && !(actor.capabilityOverrides ?? []).some(item => item.effect === 'DENY' && !protectedTeamCapabilities.has(item.capabilityCode));
  }

  async resolveAccess(userId: string, role: UserRole, systemAccessLevel: 'TEAM' | 'DEVELOPER' = 'TEAM'): Promise<ResolvedAuthorization> {
    if (role === 'observer') return { role, accountRole: role, capabilities: [...OBSERVER_CAPABILITIES],
      globalCapabilities: [...OBSERVER_CAPABILITIES], organizationGrants: [], capabilityOverrides: [], organizationPositions: [], organizationDepartments: [] };
    const [roles, positions, overrides, appointments, departments] = await Promise.all([
      this.db.query<{ role: UserRole; capability_code: string }>(
        `SELECT role, capability_code FROM role_capabilities WHERE role IN ('member','admin')
         UNION SELECT 'member','organization.squad.join' WHERE EXISTS(
           SELECT 1 FROM semester_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
           WHERE membership.user_id=$1 AND membership.is_active AND membership.member_type IN ('reserve_first','reserve_second'))
         UNION SELECT 'member','asset.category.propose' WHERE EXISTS(
           SELECT 1 FROM semester_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
           WHERE membership.user_id=$1 AND membership.is_active AND membership.member_type='formal')
         ORDER BY role,capability_code`, [userId],
      ),
      this.db.query<OrganizationCapabilityGrant & { hasManagedSquad?: boolean }>(
        `SELECT position_code AS "positionCode", position_name AS "positionName", department_id AS "departmentId", semester_id AS "semesterId",
           capability_code AS "capabilityCode", scope_type AS "scopeType",
           CASE WHEN scope_type='ASSIGNED_SQUADS' THEN EXISTS(
             SELECT 1 FROM eligible_training_squad_captains captain
             JOIN training_squads squad ON squad.id=captain.squad_id AND squad.status='ACTIVE'
             JOIN semesters term ON term.id=squad.semester_id AND term.is_active
             WHERE captain.user_id=$1 AND captain.ended_at IS NULL
               AND (permission.semester_id IS NULL OR permission.semester_id=squad.semester_id)
           ) ELSE TRUE END AS "hasManagedSquad"
         FROM effective_organization_position_grants permission WHERE user_id=$1 ORDER BY position_code,capability_code`, [userId],
      ),
      this.db.query<{ capability_code: string; effect: CapabilityEffect; scope_type: CapabilityScopeType; scope_id: string | null }>(
        `SELECT capability_code,effect,scope_type,scope_id FROM user_capability_overrides
         WHERE user_id=$1 AND revoked_at IS NULL AND starts_at<=NOW() AND (ends_at IS NULL OR ends_at>NOW())
          ORDER BY created_at`, [userId],
      ),
      this.db.query<OrganizationPositionIdentity>(
        `SELECT DISTINCT position_code AS code,position_name AS name,department_id AS "departmentId",department_name AS "departmentName"
         FROM effective_organization_position_assignments WHERE user_id=$1 ORDER BY name,code`, [userId],
      ),
      this.db.query<OrganizationDepartmentIdentity>(
        `SELECT DISTINCT department.id,department.name,department.parent_id AS "parentId" FROM organization_departments department
         WHERE organization_department_active(department.id) AND (EXISTS(
           SELECT 1 FROM member_department_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
           WHERE membership.user_id=$1 AND membership.department_id=department.id AND membership.ended_at IS NULL AND membership.started_at<=NOW())
           OR EXISTS(SELECT 1 FROM effective_organization_position_assignments assignment WHERE assignment.user_id=$1 AND assignment.department_id=department.id))
         ORDER BY department.name,department.id`, [userId],
      ),
    ]);
    const baseline = roles.rows.filter(row => row.role === 'member').map(row => row.capability_code).filter(isCapabilityCode)
      .filter(code => !['score.read.own','score.read.managed'].includes(code));
    const organizationGrants = positions.rows
      .filter(row => isCapabilityCode(row.capabilityCode) && !protectedTeamCapabilities.has(row.capabilityCode) && row.hasManagedSquad !== false)
      .map(({ hasManagedSquad: _availability, ...grant }) => grant);
    const capabilityOverrides: EffectiveCapabilityOverride[] = overrides.rows.filter(row => isCapabilityCode(row.capability_code))
      .map(row => ({ capabilityCode: row.capability_code as CapabilityCode, effect: row.effect, scopeType: row.scope_type, scopeId: row.scope_id }));
    // Individual legacy ALLOW entries never unlock score ledgers. Explicit job
    // grants may do so, and personal DENY entries continue to constrain them.
    const mayUnlockScore = (item: EffectiveCapabilityOverride) =>
      item.effect !== 'ALLOW' || !['score.read.own','score.read.managed'].includes(item.capabilityCode);
    const globalOverrides = capabilityOverrides.filter(item => item.scopeType === 'GLOBAL' && mayUnlockScore(item));
    const team = (code: CapabilityCode) => !protectedTeamCapabilities.has(code);
    const globalCapabilities = resolveCapabilityCodes([
      ...baseline, ...organizationGrants.filter(item => item.scopeType === 'GLOBAL').map(item => item.capabilityCode),
    ], globalOverrides).filter(team);
    const capabilities = resolveCapabilityCodes([
      ...baseline, ...organizationGrants.map(item => item.capabilityCode),
      ...capabilityOverrides.filter(item => item.effect === 'ALLOW' && mayUnlockScore(item)).map(item => item.capabilityCode),
    ], globalOverrides).filter(team);
    // Sensitive business backups retain the old administrator identity gate.
    // This capability is never configurable on, or inherited from, a position.
    if (role === 'admin' && roles.rows.some(row => row.role === 'admin' && row.capability_code === 'business.snapshot.export')
      && !globalOverrides.some(item => item.capabilityCode === 'business.snapshot.export' && item.effect === 'DENY')) {
      capabilities.push('business.snapshot.export');
      globalCapabilities.push('business.snapshot.export');
    }
    // Developer identity is not a team appointment. Its recovery entry remains
    // available even after the last team-management position is removed.
    if (systemAccessLevel === 'DEVELOPER') for (const code of ownerRecoveryCapabilities) {
      if (!capabilities.includes(code)) capabilities.push(code);
      if (!globalCapabilities.includes(code)) globalCapabilities.push(code);
    }
    const required = roles.rows.filter(row => row.role === 'admin').map(row => row.capability_code).filter(isCapabilityCode).filter(team);
    const hasTeamDeny = capabilityOverrides.some(item => item.effect === 'DENY' && team(item.capabilityCode));
    const full = required.length > 0 && !hasTeamDeny && required.every(code => globalCapabilities.includes(code));
    const effectiveRole: UserRole = full ? 'admin'
      : role === 'leader' && organizationGrants.some(item => item.positionCode === 'LEGACY_LEADER') ? 'leader' : 'member';
    return { role: effectiveRole, accountRole: role, capabilities: capabilities.sort(), globalCapabilities: globalCapabilities.sort(),
      organizationGrants, capabilityOverrides, organizationPositions: appointments.rows, organizationDepartments: departments.rows };
  }

  // Compatibility name retained for callers that only need navigation codes.
  async getGlobalCapabilities(userId: string, role: UserRole): Promise<CapabilityCode[]> {
    return (await this.resolveAccess(userId, role)).capabilities;
  }

  async hasCapability(user: AuthUser, capability: CapabilityCode, scope?: CapabilityScope): Promise<boolean> {
    if (user.role === 'observer') return OBSERVER_CAPABILITIES.includes(capability);
    if (!scope) return user.capabilities.includes(capability);
    const result = await this.db.query<{ capability_code: CapabilityCode; effect: CapabilityEffect }>(
      `SELECT capability_code,effect FROM user_capability_overrides WHERE user_id=$1 AND capability_code=$2
       AND (scope_type='GLOBAL' OR (scope_type=$3 AND scope_id=$4)) AND revoked_at IS NULL
       AND starts_at<=NOW() AND (ends_at IS NULL OR ends_at>NOW())`, [user.id,capability,scope.type,scope.id],
    );
    return capabilityAllowedInScope(user.globalCapabilities ?? user.capabilities, capability,
      result.rows.map(row => ({ capabilityCode: row.capability_code, effect: row.effect })));
  }
}
