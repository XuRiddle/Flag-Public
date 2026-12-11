import type { AuthUser, MemberType } from './types';
import type { DutyGroup } from './organization-policy';

export function canConfigureAllSquads(user: Pick<AuthUser,'capabilities'> & Partial<AuthUser>) {
  if (user.globalCapabilities !== undefined) {
    if (user.role === 'observer') return false;
    return user.globalCapabilities.includes('organization.squad.configure.all')
      && !(user.capabilityOverrides ?? []).some(rule=>rule.capabilityCode === 'organization.squad.configure.all' && rule.effect === 'DENY');
  }
  return user.capabilities.includes('organization.squad.configure.all')
    || user.capabilities.includes('organization.structure.manage');
}

export function isTrainingSquadCaptainCandidate(
  memberType: MemberType,
  dutyGroup: DutyGroup | null,
  isActive = true,
): boolean {
  return isActive && memberType === 'formal' && dutyGroup === 'TRAINING';
}

