import type { Request } from 'express';
import type { CapabilityCode } from './authorization';

export type UserRole = 'member' | 'leader' | 'admin' | 'observer';
export type UiTheme = 'crimson-documentary' | 'dawn-formation' | 'minimal';
export type UiColorMode = 'light' | 'dark';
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
  memberType: MemberType;
  orgUnit: string | null;
  capabilities: CapabilityCode[];
  systemAccessLevel?: 'TEAM' | 'DEVELOPER';
  mustChangePassword?: boolean;
  uiTheme?: UiTheme;
  uiColorMode?: UiColorMode;
}

export interface AuthenticatedRequest extends Request {
  user: AuthUser;
}
