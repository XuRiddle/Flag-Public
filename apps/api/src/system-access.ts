import type { AuthUser } from './types';

export function isSystemDeveloper(user: Pick<AuthUser, 'systemAccessLevel'>) {
  return user.systemAccessLevel === 'DEVELOPER';
}

export function canReadTrainingSchedule(user: Pick<AuthUser, 'role' | 'capabilities' | 'systemAccessLevel'>) {
  return user.role !== 'observer' && (isSystemDeveloper(user) || !user.capabilities.includes('attendance.manage'));
}
