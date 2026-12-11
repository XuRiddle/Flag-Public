import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CapabilityCode } from './authorization';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';

type AccessActor = Pick<AuthUser, 'id' | 'role' | 'capabilities' | 'globalCapabilities' | 'organizationGrants' | 'capabilityOverrides' | 'systemAccessLevel'>;
const ownerRecovery = (actor: AccessActor, capability: CapabilityCode) => actor.systemAccessLevel === 'DEVELOPER'
  && (capability === 'organization.structure.manage' || capability === 'organization.structure.read');

export function isGlobalCapability(actor: AccessActor, capability: CapabilityCode): boolean {
  if (ownerRecovery(actor, capability)) return true;
  if (actor.role === 'observer') return false;
  const global = actor.globalCapabilities ?? actor.capabilities;
  return global.includes(capability)
    && !(actor.capabilityOverrides ?? []).some(item => item.capabilityCode === capability && item.effect === 'DENY');
}

export function hasScopedOrgGrant(actor: AccessActor, capability: CapabilityCode): boolean {
  return (actor.organizationGrants ?? []).some(item => item.capabilityCode === capability && item.scopeType !== 'GLOBAL')
    || (actor.capabilityOverrides ?? []).some(item => item.capabilityCode === capability && item.scopeType !== 'GLOBAL');
}

export function hasUnrestrictedTermAccess(actor: AccessActor, capability: CapabilityCode, semesterId?: string): boolean {
  if (!isGlobalCapability(actor, capability)) return false;
  if (ownerRecovery(actor, capability)) return true;
  if (actor.capabilityOverrides?.some(rule => rule.capabilityCode === capability && rule.effect === 'ALLOW' && rule.scopeType === 'GLOBAL')) return true;
  const grants = (actor.organizationGrants ?? []).filter(grant => grant.capabilityCode === capability && grant.scopeType === 'GLOBAL');
  if (!grants.length) return true;
  return grants.some(grant => grant.semesterId == null || grant.semesterId === semesterId);
}

export function assertGlobalCapability(actor: AccessActor, capability: CapabilityCode): void {
  if (!isGlobalCapability(actor, capability)) throw new ForbiddenException('此操作需要全队范围权限。');
}

/** One access projection for every member-owned query and mutation. */
@Injectable()
export class OrganizationAccessService {
  constructor(@Inject(DatabaseService) private readonly db: Pick<DatabaseService, 'query'>) {}

  isGlobalCapability(actor: AccessActor, capability: CapabilityCode) { return isGlobalCapability(actor, capability); }
  hasScopedOrgGrant(actor: AccessActor, capability: CapabilityCode) { return hasScopedOrgGrant(actor, capability); }
  assertGlobalCapability(actor: AccessActor, capability: CapabilityCode) { assertGlobalCapability(actor, capability); }

  async managedUserIds(actor: AccessActor, capability: CapabilityCode, semesterId: string,
    runner: Pick<DatabaseService, 'query'> = this.db): Promise<string[] | null> {
    if (actor.role === 'observer' || !actor.capabilities.includes(capability) && !ownerRecovery(actor, capability)) return [];
    if (hasUnrestrictedTermAccess(actor, capability, semesterId)) return null;
    const { rows } = await runner.query<{ user_id: string }>(
      `SELECT DISTINCT membership.user_id FROM semester_memberships membership
       WHERE membership.semester_id=$2 AND organization_position_allows($1,$3,membership.user_id,$2)
       ORDER BY membership.user_id`, [actor.id,semesterId,capability],
    );
    return rows.map(row => row.user_id);
  }

  async managedSquadIds(actor: AccessActor, capability: CapabilityCode, semesterId: string,
    runner: Pick<DatabaseService, 'query'> = this.db): Promise<string[] | null> {
    if (actor.role === 'observer' || !actor.capabilities.includes(capability) && !ownerRecovery(actor, capability)) return [];
    if (hasUnrestrictedTermAccess(actor, capability, semesterId)) return null;
    const { rows } = await runner.query<{ id: string }>(
      `SELECT squad.id FROM training_squads squad WHERE squad.semester_id=$2
       AND organization_squad_allows($1,$3,squad.id,$2) ORDER BY squad.id`, [actor.id,semesterId,capability],
    );
    return rows.map(row => row.id);
  }

  async assertMemberScope(actor: AccessActor, capability: CapabilityCode, targetId: string, semesterId: string,
    runner: Pick<DatabaseService, 'query'> = this.db): Promise<void> {
    if (hasUnrestrictedTermAccess(actor, capability, semesterId)) return;
    if (actor.role === 'observer' || !actor.capabilities.includes(capability)) throw new ForbiddenException('当前职务没有此功能权限。');
    const { rows: [result] } = await runner.query<{ allowed: boolean }>(
      `SELECT organization_position_allows($1,$2,$3,$4) AS allowed`, [actor.id,capability,targetId,semesterId],
    );
    if (!result?.allowed) throw new ForbiddenException('该队员不在当前职务的管理范围内。');
  }

  async assertSessionScope(actor: AccessActor, capability: CapabilityCode, sessionId: string,
    runner: Pick<DatabaseService, 'query'> = this.db): Promise<void> {
    if (hasUnrestrictedTermAccess(actor, capability)) return;
    if (actor.role === 'observer' || !actor.capabilities.includes(capability)) throw new ForbiddenException('当前职务没有此功能权限。');
    // A session-wide mutation must cover its complete frozen/current audience,
    // not only the submitted subset of attendance rows.
    const { rows: [result] } = await runner.query<{ session_exists: boolean; allowed: boolean }>(
      `WITH target AS (SELECT * FROM training_sessions WHERE id=$3), audience AS (
         SELECT participant.user_id FROM training_session_participants participant WHERE participant.session_id=$3
         UNION SELECT attendance.user_id FROM attendance_records attendance WHERE attendance.session_id=$3
         UNION SELECT membership.user_id FROM target session
           JOIN semester_memberships membership ON membership.semester_id=session.semester_id AND membership.is_active
           JOIN users account ON account.id=membership.user_id AND account.is_active
           WHERE NOT ${frozenTrainingRosterSql('session')} AND membership.member_type IN ('reserve_first','reserve_second','formal')
             AND ${trainingAudienceSql('session', 'membership.user_id')}
       ) SELECT EXISTS(SELECT 1 FROM target) AS session_exists, EXISTS(SELECT 1 FROM audience)
         AND NOT EXISTS(SELECT 1 FROM audience CROSS JOIN target
           WHERE NOT organization_position_allows($1,$2,audience.user_id,target.semester_id)) AS allowed`, [actor.id,capability,sessionId],
    );
    if (!result?.session_exists) throw new NotFoundException('训练或任务场次不存在');
    if (!result.allowed) throw new ForbiddenException('该场次包含当前职务管理范围以外的队员。');
  }
}
