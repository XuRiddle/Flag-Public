import { organizationProfileError, POSITION_CODES, PRESIDIUM_POSITIONS, type DutyGroup, type PositionCode } from './organization-policy';
import { isTrainingSquadCaptainCandidate } from './squad-policy';
import type { MemberType, UserRole } from './types';

export const REGISTRATION_MEMBER_TYPES = ['reserve_first', 'reserve_second', 'formal', 'retained'] as const;
export const REGISTRATION_POSITIONS = POSITION_CODES;
export type RegistrationPosition = string;

export const REGISTRATION_CATEGORIES = ['PRESIDIUM', 'FORMAL', 'RESERVE'] as const;
export type RegistrationCategory = (typeof REGISTRATION_CATEGORIES)[number];
export const registrationCategoryLabels: Record<RegistrationCategory, string> = {
  PRESIDIUM: '主席团级别', FORMAL: '正式役', RESERVE: '预备役',
};

export function registrationCategory(profile: {
  memberType: MemberType;
  dutyGroup?: DutyGroup | null;
  positionCodes: readonly RegistrationPosition[];
  primaryDepartmentId?: string | null;
}): RegistrationCategory {
  // 主席团按组别和职务单独控制，不能通过更改在队身份绕过开关。
  if (profile.dutyGroup === 'PRESIDIUM' || profile.positionCodes.some((code) => PRESIDIUM_POSITIONS.includes(code))) return 'PRESIDIUM';
  return profile.memberType === 'reserve_first' || profile.memberType === 'reserve_second' ? 'RESERVE' : 'FORMAL';
}

export function registrationProfileError(profile: {
  memberType: MemberType;
  dutyGroup?: DutyGroup | null;
  positionCodes: readonly RegistrationPosition[];
  primaryDepartmentId?: string | null;
}, approvedRole?: UserRole) {
  const positions: readonly PositionCode[] = profile.positionCodes;
  // 申报阶段仅验证职务组合；推导的角色不会保存或授权给申请人。
  const validationRole = approvedRole ?? (positions.some((code) => PRESIDIUM_POSITIONS.includes(code)) ? 'admin' : 'member');
  const error = organizationProfileError(validationRole, profile.memberType, profile.dutyGroup ?? null, positions, profile.primaryDepartmentId);
  if (error) return error;
  if (!profile.primaryDepartmentId && profile.positionCodes.includes('SQUAD_CAPTAIN')
    && !isTrainingSquadCaptainCandidate(profile.memberType, profile.dutyGroup ?? null)) {
    return '分队长必须是训练组正式役队员';
  }
  return null;
}

export function registrationRevisionError(status: string, actual: number, expected: number) {
  if (status === 'APPROVED') return '申请已通过，请使用正式账号登录；不能再次处理此申请';
  if (actual !== expected) return '申请已被修改或处理，请刷新后重新核对';
  return null;
}
