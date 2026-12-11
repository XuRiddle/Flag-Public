import type { User } from './types';
import { visitorPaths } from './view-access';

export const teamManagementPath = '/team-management';

export const teamManagementPages = [
  { name: 'squadrons', path: '/squadrons', label: '中队管理', anyCapabilities: ['organization.squadron.manage'] },
  { name: 'squads', path: '/squads', label: '分队管理', anyCapabilities: ['organization.squad.read.managed', 'organization.squad.join'] },
  { name: 'training-groups', path: '/training-groups', label: '备赛小组', anyCapabilities: ['attendance.read.managed'] },
] as const;

export function accessibleTeamManagementPages(user: Pick<User, 'role' | 'capabilities'> | null) {
  if (!user) return [];
  return teamManagementPages.filter((page) => (user.role !== 'observer' || visitorPaths.has(page.path))
    && page.anyCapabilities.some((capability) => user.capabilities?.includes(capability)));
}
