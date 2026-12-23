import type { Request } from 'express';
import type { CapabilityCode, EffectiveCapabilityOverride, OrganizationCapabilityGrant, OrganizationPositionIdentity, OrganizationDepartmentIdentity } from './authorization';

export type UserRole = 'member' | 'leader' | 'admin' | 'observer';
export type UiTheme = 'crimson-documentary' | 'dawn-formation' | 'minimal';
export type UiColorMode = 'light' | 'dark' | 'auto' | 'system';
export type UiFontSize = 'small' | 'smaller' | 'default' | 'larger' | 'large';
export type MemberType =
  | 'reserve_first'
  | 'reserve_second'
  | 'formal'
  | 'retained'
  | 'retired';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  accountRole?: UserRole;
  globalCapabilities?: CapabilityCode[];
  organizationGrants?: OrganizationCapabilityGrant[];
  capabilityOverrides?: EffectiveCapabilityOverride[];
  organizationPositions?: OrganizationPositionIdentity[];
  organizationDepartments?: OrganizationDepartmentIdentity[];
  memberType: MemberType;
  orgUnit: string | null;
  capabilities: CapabilityCode[];
  systemAccessLevel?: 'TEAM' | 'DEVELOPER';
  mustChangePassword?: boolean;
  uiTheme?: UiTheme;
  uiColorMode?: UiColorMode;
  uiFontSize?: UiFontSize;
}

export interface AuthenticatedRequest extends Request {
  user: AuthUser;
}
