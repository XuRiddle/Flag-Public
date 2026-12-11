import type { DeveloperCapability } from './authorization';
import { isGlobalCapability } from './organization-access';
import type { AuthUser } from './types';

export function isSystemDeveloper(user: Pick<AuthUser, 'systemAccessLevel'>) {
  return user.systemAccessLevel === 'DEVELOPER';
}

export function canUseDeveloperCapability(user: AuthUser, capability: DeveloperCapability) {
  return user.role !== 'observer' && (isSystemDeveloper(user) || isGlobalCapability(user, capability));
}

export function canReadTrainingSchedule(user: Pick<AuthUser, 'role' | 'capabilities' | 'systemAccessLevel'>) {
  return user.role !== 'observer' && (isSystemDeveloper(user) || !user.capabilities.includes('attendance.manage'));
}
