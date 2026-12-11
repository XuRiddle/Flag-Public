import type { User } from './types';

export const squadAttendanceRecords = 'attendance.records.manage.squad';
export const attendanceWorkspaceCapabilities = ['attendance.read.managed', 'attendance.manage', squadAttendanceRecords];

export function scoreWorkspaceScope(user: Pick<User, 'role' | 'capabilities'> | null) {
  if (!user || user.role === 'observer') return null;
  if (user.role === 'admin' || user.capabilities?.includes('score.workspace.read')) return 'managed';
  return user.capabilities?.includes('score.workspace.read.squad') ? 'squad' : null;
}

export function canViewScores(user: Pick<User, 'role' | 'capabilities'> | null) {
  return scoreWorkspaceScope(user) !== null;
}

export function isSystemDeveloper(user: Pick<User, 'systemAccessLevel'> | null) {
  return user?.systemAccessLevel === 'DEVELOPER';
}

export type DeveloperCapability = 'developer.settings.manage' | 'audit.logs.read';

export function canUseDeveloperCapability(user: User | null, capability: DeveloperCapability) {
  if (!user || user.role === 'observer') return false;
  return isSystemDeveloper(user) || Boolean((user.globalCapabilities ?? user.capabilities)?.includes(capability)
    && !user.capabilityOverrides?.some(item => item.capabilityCode === capability && item.effect === 'DENY'));
}

export function canViewParticipationStatistics(user: Pick<User, 'role' | 'capabilities' | 'systemAccessLevel'> | null) {
  return Boolean(user && user.role !== 'observer' && (canViewScores(user) || isSystemDeveloper(user)));
}

export type ScoringWorkspaceTab = 'attendance' | 'details' | 'participation' | 'task-assignment';

export function accessibleScoringTabs(user: Pick<User, 'role' | 'memberType' | 'capabilities' | 'systemAccessLevel'> | null): ScoringWorkspaceTab[] {
  if (!user || user.role === 'observer') return [];
  const tabs: ScoringWorkspaceTab[] = ['attendance'];
  if (user.memberType === 'reserve_first' || user.memberType === 'reserve_second') return tabs;
  if (canViewScores(user)) tabs.push('details');
  if (canViewParticipationStatistics(user)) tabs.push('participation', 'task-assignment');
  return tabs;
}

export function canViewTrainingSchedule(user: Pick<User, 'role' | 'capabilities' | 'systemAccessLevel'> | null) {
  return Boolean(user && user.role !== 'observer' && (isSystemDeveloper(user) || !user.capabilities?.includes('attendance.manage')));
}

// Keep navigation and direct route entry consistent for visitor accounts.
export const visitorPaths = new Set(['/', '/attendance', '/members', '/organization', '/squads', '/visiting-assets', '/visiting-history', '/account', '/change-password', '/manual', '/changelog']);
