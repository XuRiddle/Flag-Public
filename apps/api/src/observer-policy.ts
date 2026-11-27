import type { CapabilityCode } from './authorization';
import type { AuthUser } from './types';

// 参观权限固定为只读集合，不能通过旧职务或个人 ALLOW 覆盖扩展为写权限。
export const OBSERVER_CAPABILITIES: readonly CapabilityCode[] = [
  'auth.password.change', 'dashboard.read', 'attendance.read.managed', 'member.read.managed',
  'semester.read', 'organization.squad.read.managed',
  'organization.structure.read',
];

export function canReadTeam(user: Pick<AuthUser, 'role'>) {
  return user.role === 'admin';
}

export function observerRequestAllowed(method: string, selfService: boolean, publicRead = false) {
  return selfService || (publicRead && ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()));
}
