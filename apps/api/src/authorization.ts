import { Injectable, SetMetadata } from '@nestjs/common';
import { DatabaseService } from './database.service';
import type { AuthUser, UserRole } from './types';
import { OBSERVER_CAPABILITIES } from './observer-policy';

export const CAPABILITY_CODES = [
  'auth.password.change',
  'dashboard.read',
  'leave.submit',
  'leave.read.own',
  'leave.read.managed',
  'leave.review.assigned',
  'attendance.read.own',
  'attendance.read.managed',
  'attendance.manage',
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

@Injectable()
export class AuthorizationService {
  constructor(private readonly db: DatabaseService) {}

  private async getRoleCapabilities(role: UserRole): Promise<CapabilityCode[]> {
    const { rows } = await this.db.query<{ capability_code: string }>(
      `SELECT capability_code
       FROM role_capabilities
       WHERE role = $1
       ORDER BY capability_code`,
      [role],
    );
    return rows.map((row) => row.capability_code).filter(isCapabilityCode);
  }

  async hasFullAdministratorPermissions(actor: Pick<AuthUser, 'role' | 'capabilities'>) {
    if (actor.role !== 'admin') return false;
    // 管理员默认授权是完整权限的基线。职务专属能力按有效任命授予。
    const required = await this.getRoleCapabilities('admin');
    return required.length > 0 && required.every((code) => actor.capabilities.includes(code));
  }

  async getGlobalCapabilities(userId: string, role: UserRole): Promise<CapabilityCode[]> {
    if (role === 'observer') return [...OBSERVER_CAPABILITIES];
    const [defaults, overrideResult, organizationResult] = await Promise.all([
      this.getRoleCapabilities(role),
      this.db.query<{ capability_code: string; effect: CapabilityEffect }>(
        `SELECT capability_code, effect
         FROM user_capability_overrides
         WHERE user_id = $1 AND scope_type = 'GLOBAL' AND revoked_at IS NULL
           AND starts_at <= NOW() AND (ends_at IS NULL OR ends_at > NOW())
         ORDER BY created_at`,
        [userId],
      ),
      this.db.query<{ capability_code: string }>(
        `SELECT 'organization.squad.read.managed' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM semester_memberships sm
           JOIN semesters s ON s.id = sm.semester_id AND s.is_active = TRUE
           WHERE sm.user_id = $1 AND sm.is_active = TRUE
             AND sm.member_type = 'formal' AND sm.duty_group = 'TRAINING'
         )
         UNION ALL
         SELECT 'organization.squad.manage' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM eligible_training_squad_captains tsc
           JOIN training_squads ts ON ts.id = tsc.squad_id
           JOIN semesters s ON s.id = ts.semester_id AND s.is_active = TRUE
           WHERE tsc.user_id = $1 AND tsc.ended_at IS NULL
         )
         UNION ALL
         SELECT capability_code
         FROM (VALUES ('leave.review.squad'), ('score.workspace.read.squad')) AS captain_capabilities(capability_code)
         WHERE EXISTS (
           SELECT 1
           FROM eligible_training_squad_captains tsc
           JOIN training_squads ts ON ts.id = tsc.squad_id AND ts.status = 'ACTIVE'
           JOIN semesters s ON s.id = ts.semester_id AND s.is_active = TRUE
           WHERE tsc.user_id = $1 AND tsc.ended_at IS NULL
         )
         UNION ALL
         SELECT 'leave.review.formal' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code IN ('SABER_BEARER', 'CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR')
         )
         UNION ALL
         SELECT 'leave.read.managed' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM eligible_training_squad_captains tsc
           JOIN training_squads ts ON ts.id = tsc.squad_id AND ts.status = 'ACTIVE'
           JOIN semesters s ON s.id = ts.semester_id AND s.is_active = TRUE
           WHERE tsc.user_id = $1 AND tsc.ended_at IS NULL
         ) OR EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code IN ('SABER_BEARER', 'CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR')
         )
         UNION ALL
         SELECT capability_code
         FROM (VALUES ('attendance.read.managed'), ('attendance.manage'),
           ('organization.squad.manage'), ('organization.squad.configure.all'),
           ('score.workspace.read')) AS training_capabilities(capability_code)
         WHERE EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           JOIN semester_memberships sm ON sm.semester_id = mpa.semester_id
             AND sm.user_id = mpa.user_id AND sm.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code = 'SABER_BEARER'
             AND sm.member_type = 'formal' AND sm.duty_group = 'TRAINING'
         )
         UNION ALL
         SELECT 'organization.squad.join' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM semester_memberships sm
           JOIN semesters s ON s.id = sm.semester_id AND s.is_active = TRUE
           WHERE sm.user_id = $1 AND sm.is_active = TRUE
             AND sm.member_type IN ('reserve_first', 'reserve_second')
         )
         UNION ALL
         SELECT 'asset.category.propose' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM semester_memberships sm
           JOIN semesters s ON s.id = sm.semester_id AND s.is_active = TRUE
           WHERE sm.user_id = $1 AND sm.is_active = TRUE
             AND sm.member_type = 'formal'
         )
         UNION ALL
         SELECT capability_code
         FROM (VALUES
           ('asset.category.review'),
           ('asset.uniform.review'),
           ('asset.loan.read.managed'),
           ('asset.loan.return.manage'),
           ('asset.non_uniform.issue'),
           ('asset.non_uniform.consume'),
           ('asset.note.manage')
         ) AS logistics_capabilities(capability_code)
         WHERE EXISTS (
           SELECT 1
           FROM semester_memberships sm
           JOIN semesters s ON s.id = sm.semester_id AND s.is_active = TRUE
           WHERE sm.user_id = $1 AND sm.is_active = TRUE
             AND sm.member_type = 'formal' AND sm.duty_group = 'LOGISTICS'
         )
         UNION ALL
         SELECT capability_code
         FROM (VALUES ('asset.catalog.manage'), ('asset.stock.manage'))
           AS logistics_lead_capabilities(capability_code)
         WHERE EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           JOIN semester_memberships sm ON sm.semester_id = mpa.semester_id
             AND sm.user_id = mpa.user_id AND sm.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code = 'LOGISTICS_LEAD'
             AND sm.member_type = 'formal' AND sm.duty_group = 'LOGISTICS'
         )
         UNION ALL
         SELECT 'asset.uniform.dispatch' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           JOIN semester_memberships sm ON sm.semester_id = mpa.semester_id
             AND sm.user_id = mpa.user_id AND sm.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code = 'LOGISTICS_LEAD'
             AND sm.member_type = 'formal' AND sm.duty_group = 'LOGISTICS'
         )
         UNION ALL
         SELECT 'asset.uniform.self_dispatch' AS capability_code
         WHERE EXISTS (
           SELECT 1
           FROM member_position_assignments mpa
           JOIN semesters s ON s.id = mpa.semester_id AND s.is_active = TRUE
           WHERE mpa.user_id = $1 AND mpa.ended_at IS NULL
             AND mpa.position_code IN ('SABER_BEARER', 'LOGISTICS_LEAD', 'CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR')
         )
         UNION ALL
         SELECT capability_code
         FROM (VALUES
           ('asset.non_uniform.issue'),
           ('asset.non_uniform.consume'),
           ('asset.loan.return.manage')
         ) AS publicity_capabilities(capability_code)
         WHERE EXISTS (
           SELECT 1
           FROM semester_memberships sm
           JOIN semesters s ON s.id = sm.semester_id AND s.is_active = TRUE
           WHERE sm.user_id = $1 AND sm.is_active = TRUE
             AND sm.member_type = 'formal' AND sm.duty_group = 'PUBLICITY'
         )`,
        [userId],
      ),
    ]);
    const roleCapabilities = [...defaults, ...organizationResult.rows.map((row) => row.capability_code).filter(isCapabilityCode)];
    const overrides = overrideResult.rows
      .filter((row): row is { capability_code: CapabilityCode; effect: CapabilityEffect } =>
        isCapabilityCode(row.capability_code),
      )
      .map((row) => ({ capabilityCode: row.capability_code, effect: row.effect }));
    return resolveCapabilityCodes(roleCapabilities, overrides).filter((code) =>
      role === 'admin' || !['score.read.own', 'score.read.managed'].includes(code));
  }

  async hasCapability(
    user: AuthUser,
    capability: CapabilityCode,
    scope?: CapabilityScope,
  ): Promise<boolean> {
    if (user.role !== 'admin' && ['score.read.own', 'score.read.managed'].includes(capability)) return false;
    if (user.role === 'observer') return OBSERVER_CAPABILITIES.includes(capability);
    if (!scope) return user.capabilities.includes(capability);

    const result = await this.db.query<{ capability_code: CapabilityCode; effect: CapabilityEffect }>(
      `SELECT capability_code, effect
       FROM user_capability_overrides
       WHERE user_id = $1 AND capability_code = $2
         AND (scope_type = 'GLOBAL' OR (scope_type = $3 AND scope_id = $4))
         AND revoked_at IS NULL AND starts_at <= NOW() AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY CASE effect WHEN 'DENY' THEN 0 ELSE 1 END, created_at DESC`,
      [user.id, capability, scope.type, scope.id],
    );
    return capabilityAllowedInScope(
      user.capabilities,
      capability,
      result.rows.map((row) => ({ capabilityCode: row.capability_code, effect: row.effect })),
    );
  }
}
