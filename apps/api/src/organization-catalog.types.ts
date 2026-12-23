export const ORGANIZATION_GRANT_SCOPE_TYPES = ['GLOBAL', 'DEPARTMENT', 'SUBTREE', 'SELF', 'ASSIGNED_SQUADS'] as const;
export type OrganizationGrantScope = typeof ORGANIZATION_GRANT_SCOPE_TYPES[number];
export type LegacyDutyGroup = 'TRAINING' | 'LOGISTICS' | 'PUBLICITY' | 'PRESIDIUM';

export interface OrganizationPositionGrant {
  capabilityCode: string;
  scopeType: OrganizationGrantScope;
}
export interface OrganizationDepartment {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  isBuiltin: boolean;
  legacyDutyGroup: LegacyDutyGroup | null;
  activeMemberCount: number;
  openMembershipCount?: number;
  activePositionCount: number;
  childCount: number;
}
export interface OrganizationCatalogPosition {
  code: string;
  departmentId: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  isBuiltin: boolean;
  grants: OrganizationPositionGrant[];
  activeMemberCount: number;
  openAppointmentCount: number;
}
export interface OrganizationCapabilityOption {
  code: string;
  name: string;
  description: string;
  group: string;
  scopeTypes: OrganizationGrantScope[];
}
export interface OrganizationCatalog {
  revision: number;
  departments: OrganizationDepartment[];
  positions: OrganizationCatalogPosition[];
  capabilityOptions: OrganizationCapabilityOption[];
  maxDepartmentDepth: number;
  createdDepartmentId?: string;
  createdPositionCode?: string;
}
export interface PublicOrganizationCatalog {
  revision: number;
  departments: Array<Pick<OrganizationDepartment, 'id' | 'parentId' | 'code' | 'name' | 'sortOrder' | 'legacyDutyGroup'>>;
  positions: Array<Pick<OrganizationCatalogPosition, 'code' | 'departmentId' | 'name' | 'description' | 'sortOrder'>>;
}
