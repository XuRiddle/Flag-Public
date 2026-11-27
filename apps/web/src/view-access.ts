import type { User } from './types';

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

export function canViewParticipationStatistics(user: Pick<User, 'role' | 'capabilities' | 'systemAccessLevel'> | null) {
  return Boolean(user && user.role !== 'observer' && (canViewScores(user) || isSystemDeveloper(user)));
}

export function canViewTrainingSchedule(user: Pick<User, 'role' | 'capabilities' | 'systemAccessLevel'> | null) {
  return Boolean(user && user.role !== 'observer' && (isSystemDeveloper(user) || !user.capabilities?.includes('attendance.manage')));
}

// Keep navigation and direct route entry consistent for visitor accounts.
export const visitorPaths = new Set(['/', '/attendance', '/members', '/organization', '/squads', '/visiting-assets', '/visiting-history', '/account', '/change-password', '/manual', '/changelog']);
