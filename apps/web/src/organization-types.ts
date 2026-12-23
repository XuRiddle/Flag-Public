import type { MemberType, UserRole } from './types';
import type { RegistrationDutyGroup as DutyGroup, RegistrationPosition as PositionCode } from './registration';
export type { OrganizationCatalog, OrganizationDepartment, OrganizationPosition, OrganizationGrant,
  OrganizationCapabilityOption, OrganizationScope, OrganizationAppointmentMember, OrganizationAppointments } from './organization-schema';
export interface Squadron {
  id: string;
  code: string;
  name: string;
  notes: string | null;
  entryYear: number;
  status: 'ACTIVE' | 'ARCHIVED';
  activeMemberCount: number;
  createdAt: string;
}
export interface PositionOption {
  code: PositionCode;
  name: string;
  description: string;
}
export interface OrganizationMember {
  id: string;
  username: string;
  displayName: string;
  updatedAt?: string;
  role: UserRole;
  memberType: MemberType;
  dutyGroup: DutyGroup | null;
  primaryDepartmentId?: string | null;
  departmentIds?: string[];
  gradeLabel: string | null;
  orgUnit: string | null;
  squadronId: string | null;
  squadronCode: string | null;
  squadronName: string | null;
  positionCodes: PositionCode[];
  currentPositionCodes?: string[];
}
export interface OrganizationData {
  semester: { id: string; name: string; status: string } | null;
  dutyGroups: Array<{ code: DutyGroup; name: string }>;
  positionOptions: PositionOption[];
  squadrons: Squadron[];
  members: OrganizationMember[];
}
export interface OrganizationSquad {
  id: string; name: string; status: 'ACTIVE' | 'ARCHIVED'; traineeSquadronId: string;
  memberCount: number; captains: Array<{ id: string; displayName: string }>;
}
export function organizationSummary(data: OrganizationData | null) {
  const members = data?.members ?? [];
  return {
    activeSquadronCount: data?.squadrons.filter((item) => item.status === 'ACTIVE').length ?? 0,
    memberCount: members.length, appointedCount: members.filter((item) => (item.currentPositionCodes ?? item.positionCodes).length).length,
    unassignedSquadronCount: members.filter((item) => !item.squadronId).length,
    unassignedGroupCount: members.filter((item) => !item.primaryDepartmentId && !item.dutyGroup).length,
  };
}
export function membersForSquadron(data: OrganizationData | null, id: string) {
  return data?.members.filter((member) => member.squadronId === id) ?? [];
}
export function organizationSemesterMutable(data: OrganizationData | null) {
  return Boolean(data?.semester && ['ACTIVE', 'REVIEW'].includes(data.semester.status));
}
