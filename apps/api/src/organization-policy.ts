import type { MemberType, UserRole } from './types';

export const DUTY_GROUPS = ['TRAINING', 'LOGISTICS', 'PUBLICITY', 'PRESIDIUM'] as const;
export type DutyGroup = (typeof DUTY_GROUPS)[number];

export const POSITION_CODES = [
  'SQUAD_CAPTAIN',
  'SABER_BEARER',
  'LOGISTICS_LEAD',
  'LOGISTICS_MEMBER',
  'PUBLICITY_LEAD',
  'PUBLICITY_MEMBER',
  'CAPTAIN',
  'COACH',
  'SECRETARY_GENERAL',
  'POLITICAL_COMMISSAR',
] as const;
// Codes are stable directory keys. The built-in list remains a compatibility
// vocabulary, never the allow-list for a newly configured appointment.
export type PositionCode = string;
export const PRESIDIUM_POSITIONS: readonly PositionCode[] = ['CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR'];

const groupLabels: Record<DutyGroup, string> = {
  TRAINING: '训练组',
  LOGISTICS: '后勤组',
  PUBLICITY: '活动宣教组',
  PRESIDIUM: '主席团',
};

export function dutyGroupFromOrganizationUnit(value: string | null | undefined): DutyGroup | null {
  const normalized = value?.trim();
  if (normalized === '训练组') return 'TRAINING';
  if (normalized === '后勤组') return 'LOGISTICS';
  if (normalized === '主席团') return 'PRESIDIUM';
  if (normalized === '活动宣教组' || normalized === '活动组' || normalized === '宣教组') {
    return 'PUBLICITY';
  }
  return null;
}

export function organizationProfileError(
  role: UserRole,
  memberType: MemberType,
  dutyGroup: DutyGroup | null,
  positionCodes: readonly PositionCode[],
  primaryDepartmentId?: string | null,
): string | null {
  if (role === 'observer') {
    return memberType !== 'retired' || dutyGroup || positionCodes.length
      ? '参观者账号为非在役身份，不能分配组别或职务' : null;
  }
  if (memberType === 'formal' && !dutyGroup && !primaryDepartmentId) return '正式役队员必须选择所属组别或主部门';
  if (memberType === 'retired' && positionCodes.length) return '已退队人员不能任命职务';
  if (primaryDepartmentId) return null;
  if (positionCodes.some((code) => code === 'SQUAD_CAPTAIN' || code === 'SABER_BEARER')
    && (memberType !== 'formal' || dutyGroup !== 'TRAINING')) {
    return '分队长和刀手必须是训练组正式役队员';
  }
  // Dynamic selections have already been checked against their actual active
  // departments. Cross-department appointments must not be coerced into one
  // legacy duty_group or infer a technical admin account from a title.
  if (
    positionCodes.some((code) => code === 'LOGISTICS_LEAD' || code === 'LOGISTICS_MEMBER')
    && (memberType !== 'formal' || dutyGroup !== 'LOGISTICS')
  ) {
    return '后勤组组长和组员必须是后勤组正式役队员';
  }
  if (positionCodes.some((code) => code === 'PUBLICITY_LEAD' || code === 'PUBLICITY_MEMBER')
    && (memberType !== 'formal' || dutyGroup !== 'PUBLICITY')) {
    return '活动宣教组组长和组员必须是活动宣教组正式役队员';
  }
  if ((positionCodes.includes('LOGISTICS_LEAD') && positionCodes.includes('LOGISTICS_MEMBER'))
    || (positionCodes.includes('PUBLICITY_LEAD') && positionCodes.includes('PUBLICITY_MEMBER'))) {
    return '同一组的组长和组员身份不能同时选择';
  }
  // Legacy clients have no dynamic department selection and keep their old
  // account/category validation. New directory-aware callers returned above;
  // their actual privileges are checked from grants before an appointment.
  if (positionCodes.some(code=>PRESIDIUM_POSITIONS.includes(code)) && role!=='admin') {
    return '大队长、教练员、政委和秘书长必须使用系统管理员级账号';
  }
  if (positionCodes.some((code) => PRESIDIUM_POSITIONS.includes(code)) && dutyGroup !== 'PRESIDIUM') {
    return '主席团职务必须先选择主席团组别';
  }
  return null;
}

export function organizationUnitLabel(
  memberType: MemberType,
  dutyGroup: DutyGroup | null,
  previousLabel: string | null,
  departmentName?: string | null,
): string | null {
  if (departmentName) return departmentName;
  if (dutyGroup) return groupLabels[dutyGroup];
  if (memberType === 'reserve_first' || memberType === 'reserve_second') return '预备役';
  if (memberType === 'retired') return '已退队';
  if (memberType === 'retained') {
    return previousLabel && (previousLabel === '主席团' || !Object.values(groupLabels).includes(previousLabel))
      ? previousLabel
      : '留队';
  }
  return previousLabel;
}
