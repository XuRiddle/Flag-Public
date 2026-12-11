import { measurementsForm, type MeasurementsForm } from './personal-info';
export type RegistrationMemberType = 'reserve_first' | 'reserve_second' | 'formal' | 'retained';
export type RegistrationDutyGroup = 'TRAINING' | 'LOGISTICS' | 'PUBLICITY' | 'PRESIDIUM';
export const registrationCategories = ['PRESIDIUM', 'FORMAL', 'RESERVE'] as const;
export type RegistrationCategory = (typeof registrationCategories)[number];
export const registrationCategoryLabels: Record<RegistrationCategory, string> = {
  PRESIDIUM: '主席团级别', FORMAL: '正式役', RESERVE: '预备役',
};
export type RegistrationPosition = string;
export interface RegistrationDirectory {
  revision: number;
  departments: Array<{ id: string; parentId: string | null; code: string; name: string; sortOrder: number; legacyDutyGroup: RegistrationDutyGroup | null; isActive: boolean }>;
  positions: Array<{ code: string; departmentId: string; name: string; description: string; sortOrder: number; isActive: boolean }>;
}
let directoryResolver: () => RegistrationDirectory | null = () => null;
export function configureRegistrationDirectoryResolver(resolver: () => RegistrationDirectory | null) { directoryResolver = resolver; }
export function currentRegistrationDirectory() { return directoryResolver(); }
export function registrationDepartmentGroup(id: string | null | undefined): RegistrationDutyGroup | null {
  const directory = directoryResolver(), seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current); const department = directory?.departments.find(item => item.id === current);
    if (!department) return null;
    if (department.legacyDutyGroup) return department.legacyDutyGroup;
    current = department.parentId;
  }
  return null;
}
export function registrationDepartmentName(id: string | null | undefined, fallback: RegistrationDutyGroup | null = null): string {
  const directory = directoryResolver(), names: string[] = [], seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) { seen.add(current); const item = directory?.departments.find(d => d.id === current); if (!item) break; names.unshift(item.name); current = item.parentId; }
  return names.join(' / ') || (fallback ? registrationGroupLabels[fallback] : '未分配部门');
}
export const presidiumPositions: RegistrationPosition[] = ['CAPTAIN','COACH','POLITICAL_COMMISSAR','SECRETARY_GENERAL'];
export const groupPositions: Record<RegistrationDutyGroup,RegistrationPosition[]> = {
  TRAINING:['SQUAD_CAPTAIN','SABER_BEARER'],LOGISTICS:['LOGISTICS_LEAD','LOGISTICS_MEMBER'],PUBLICITY:['PUBLICITY_LEAD','PUBLICITY_MEMBER'],PRESIDIUM:presidiumPositions,
};

export interface RegistrationProfile extends MeasurementsForm {
  phone: string;
  email: string;
  displayName: string;
  college: string;
  memberType: RegistrationMemberType;
  dutyGroup: RegistrationDutyGroup | null;
  primaryDepartmentId?: string | null;
  gradeLabel: string;
  positionCodes: RegistrationPosition[];
  organizationNote: string;
  notes: string;
}

export interface ApprovedRegistrationProfile extends RegistrationProfile {
  role: 'member' | 'admin';
  squadronId?: string | null;
  squadId?: string | null;
  captainSquadIds: string[];
  squadronName?: string | null;
  squadName?: string | null;
  captainSquadNames?: string[];
}

export interface RegistrationApplication extends RegistrationProfile {
  id: string;
  studentNo: string;
  semesterId: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  revision: number;
  reviewNote: string | null;
  reviewedAt: string | null;
  approvedUserId: string | null;
  approvedProfile: ApprovedRegistrationProfile | null;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RegistrationOptions {
  isOpen: boolean;
  allowedCategories: RegistrationCategory[];
  accepting: boolean;
  message: string;
  semester: { id: string; name: string } | null;
}

export interface RegistrationContext extends RegistrationOptions {
  squadrons: Array<{ id: string; name: string }>;
  squads: Array<{ id: string; name: string; squadronId: string }>;
}

export const registrationMemberLabels: Record<RegistrationMemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队',
};
const legacyGroupLabels: Record<RegistrationDutyGroup, string> = {
  TRAINING: '训练组', LOGISTICS: '后勤组', PUBLICITY: '活动宣教组', PRESIDIUM: '主席团',
};
export const registrationGroupLabels = new Proxy(legacyGroupLabels, { get(target, key) {
  if (typeof key !== 'string') return Reflect.get(target, key);
  return directoryResolver()?.departments.find(d => d.legacyDutyGroup === key)?.name ?? Reflect.get(target, key);
} });
const legacyPositionLabels: Record<RegistrationPosition, string> = {
  SQUAD_CAPTAIN: '分队长', SABER_BEARER: '刀手', LOGISTICS_LEAD: '后勤组组长', LOGISTICS_MEMBER: '后勤组组员', PUBLICITY_LEAD: '活动宣教组组长', PUBLICITY_MEMBER: '活动宣教组组员', CAPTAIN: '大队长', COACH: '教练员',
  SECRETARY_GENERAL:'秘书长', POLITICAL_COMMISSAR:'政委',
};
export const registrationPositionLabels = new Proxy(legacyPositionLabels, { get(target, key) {
  if (typeof key !== 'string') return Reflect.get(target, key);
  return directoryResolver()?.positions.find(p => p.code === key)?.name ?? Reflect.get(target, key) ?? (key === 'TEAM_ADMIN' ? '队务管理员' : '原有职务');
} });
export const registrationStatusLabels = { PENDING: '待审核', APPROVED: '已通过', REJECTED: '待修改' };

export function registrationProfile(source?: Partial<RegistrationProfile> | null): RegistrationProfile {
  return {
    ...measurementsForm(source), phone: source?.phone ?? '', email: source?.email ?? '',
    college: source?.college ?? '', displayName: source?.displayName ?? '', memberType: source?.memberType ?? 'reserve_first',
    dutyGroup: source?.dutyGroup ?? (source?.positionCodes?.some((code)=>presidiumPositions.includes(code)) ? 'PRESIDIUM' : null), gradeLabel: source?.gradeLabel ?? '',
    positionCodes: [...(source?.positionCodes ?? [])], organizationNote: source?.organizationNote ?? '', notes: source?.notes ?? '',
    ...(source?.primaryDepartmentId !== undefined ? { primaryDepartmentId: source.primaryDepartmentId } : {}),
  };
}

export function registrationCategory(profile: { memberType: string; dutyGroup?: RegistrationDutyGroup | null; positionCodes?: readonly RegistrationPosition[] }): RegistrationCategory {
  if (profile.dutyGroup === 'PRESIDIUM' || profile.positionCodes?.some((code) => presidiumPositions.includes(code))) return 'PRESIDIUM';
  return profile.memberType.startsWith('reserve') ? 'RESERVE' : 'FORMAL';
}

export function registrationMemberTypeDisabled(memberType: RegistrationMemberType, dutyGroup: RegistrationDutyGroup | null, allowedCategories: readonly RegistrationCategory[]) {
  // 主席团的在队身份可为正式役或留队等，其注册资格由主席团分类控制。
  if (allowedCategories.includes('PRESIDIUM') && (!dutyGroup || dutyGroup === 'PRESIDIUM')) return false;
  return !allowedCategories.includes(registrationCategory({ memberType }));
}

export function registrationGroupDisabled(dutyGroup: RegistrationDutyGroup, memberType: RegistrationMemberType, allowedCategories: readonly RegistrationCategory[]) {
  return !allowedCategories.includes(registrationCategory({ memberType, dutyGroup }));
}

export function registrationPositionDisabled(code: RegistrationPosition, profile: {memberType:string;dutyGroup:RegistrationDutyGroup|null;positionCodes?:RegistrationPosition[];primaryDepartmentId?:string|null}, allowedCategories?: readonly RegistrationCategory[]) {
  if (allowedCategories && !allowedCategories.includes(registrationCategory(profile))) return true;
  const directory = directoryResolver();
  if (directory) {
    const current = profile.positionCodes?.includes(code);
    const position = directory.positions.find(p => p.code === code);
    return !current && (profile.memberType === 'retired' || !position?.isActive);
  }
  if (!profile.dutyGroup || !groupPositions[profile.dutyGroup].includes(code) || profile.memberType==='retired') return true;
  if (code === 'SQUAD_CAPTAIN') return profile.memberType !== 'formal' || profile.dutyGroup !== 'TRAINING';
  if (code === 'SABER_BEARER') return profile.memberType !== 'formal' || profile.dutyGroup !== 'TRAINING';
  const counterpart: Partial<Record<RegistrationPosition, RegistrationPosition>> = { LOGISTICS_LEAD:'LOGISTICS_MEMBER', LOGISTICS_MEMBER:'LOGISTICS_LEAD', PUBLICITY_LEAD:'PUBLICITY_MEMBER', PUBLICITY_MEMBER:'PUBLICITY_LEAD' };
  if (counterpart[code] && profile.positionCodes?.includes(counterpart[code]!)) return true;
  if (code === 'PUBLICITY_LEAD' || code === 'PUBLICITY_MEMBER') return profile.memberType !== 'formal' || profile.dutyGroup !== 'PUBLICITY';
  if (code === 'LOGISTICS_LEAD' || code === 'LOGISTICS_MEMBER') return profile.memberType !== 'formal' || profile.dutyGroup !== 'LOGISTICS';
  return false;
}
