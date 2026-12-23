import { api } from './api';
import type { MemberType, UserRole } from './types';

export type OrganizationScope = 'GLOBAL' | 'DEPARTMENT' | 'SUBTREE' | 'SELF' | 'ASSIGNED_SQUADS';
export interface OrganizationGrant { capabilityCode: string; scopeType: OrganizationScope }
export interface OrganizationDepartment {
  id: string; parentId: string | null; code: string; name: string; description: string;
  sortOrder: number; isActive: boolean; isBuiltin: boolean; legacyDutyGroup: string | null;
  activeMemberCount: number; activePositionCount: number; childCount: number;
  openMembershipCount?: number;
}
export interface OrganizationPosition {
  code: string; departmentId: string; name: string; description: string;
  sortOrder: number; isActive: boolean; isBuiltin: boolean; grants: OrganizationGrant[];
  activeMemberCount: number;
  openAppointmentCount?: number;
}
export interface OrganizationCapabilityOption {
  code: string; name: string; description: string; group?: string;
  scopeTypes: OrganizationScope[]; grantable?: boolean;
}
export interface OrganizationCatalog {
  revision: number; departments: OrganizationDepartment[]; positions: OrganizationPosition[];
  capabilityOptions: OrganizationCapabilityOption[];
  createdDepartmentId?: string; createdPositionCode?: string;
  maxDepartmentDepth?: number;
}
export interface OrganizationAppointmentMember {
  id: string; displayName: string; username: string; memberType: MemberType; role: UserRole;
  updatedAt: string; primaryDepartmentId: string | null; departmentIds: string[]; positionCodes: string[];
  appointments?: Array<{ id?: string; positionCode?: string; code?: string; departmentId?: string; name?: string }>;
}
export interface OrganizationAppointments {
  semester: { id: string; name: string; status: string } | null;
  members: OrganizationAppointmentMember[]; canManage: boolean;
}

export const organizationScopeLabels: Record<OrganizationScope, string> = {
  GLOBAL: '全队', DEPARTMENT: '本部门', SUBTREE: '本部门及下级部门', SELF: '本人', ASSIGNED_SQUADS: '所负责的分队',
};

export function parseOrganizationCatalog(value: unknown): OrganizationCatalog | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (!Number.isSafeInteger(row.revision) || Number(row.revision) < 1
    || !Array.isArray(row.departments) || !Array.isArray(row.positions) || !Array.isArray(row.capabilityOptions)) return undefined;
  if (!row.departments.every(d => d && typeof d.id === 'string' && typeof d.name === 'string'
    && (d.parentId === null || typeof d.parentId === 'string') && typeof d.isActive === 'boolean')) return undefined;
  if (!row.positions.every(p => p && typeof p.code === 'string' && typeof p.departmentId === 'string'
    && typeof p.name === 'string' && typeof p.isActive === 'boolean' && Array.isArray(p.grants))) return undefined;
  if (!row.capabilityOptions.every(c => c && typeof c.code === 'string' && typeof c.name === 'string' && Array.isArray(c.scopeTypes))) return undefined;
  return value as OrganizationCatalog;
}

export function departmentPath(catalog: Pick<OrganizationCatalog, 'departments'> | null, id: string | null | undefined): string {
  if (!id) return '未分配部门';
  const map = new Map(catalog?.departments.map(d => [d.id, d]));
  const names: string[] = [], seen = new Set<string>();
  let current: string | null = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const item = map.get(current);
    if (!item) break;
    names.unshift(item.name);
    current = item.parentId;
  }
  return names.join(' / ') || '原有部门';
}

export function departmentDescendants(catalog: Pick<OrganizationCatalog, 'departments'>, id: string): Set<string> {
  const result = new Set([id]);
  let added = true;
  while (added) {
    added = false;
    for (const d of catalog.departments) if (d.parentId && result.has(d.parentId) && !result.has(d.id)) { result.add(d.id); added = true; }
  }
  return result;
}

export function flattenDepartments(catalog: Pick<OrganizationCatalog, 'departments'> | null): Array<{ department: OrganizationDepartment; depth: number }> {
  const rows: Array<{ department: OrganizationDepartment; depth: number }> = [];
  const ordered = [...(catalog?.departments ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'));
  const ids = new Set(ordered.map(d => d.id)), seen = new Set<string>();
  const visit = (item: OrganizationDepartment, depth: number) => {
    if (seen.has(item.id)) return;
    seen.add(item.id); rows.push({ department: item, depth });
    for (const child of ordered.filter(d => d.parentId === item.id)) visit(child, depth + 1);
  };
  for (const root of ordered.filter(d => !d.parentId || !ids.has(d.parentId))) visit(root, 0);
  // A malformed old hierarchy must not make the page recurse forever or hide rows.
  for (const item of ordered) if (!seen.has(item.id)) visit(item, 0);
  return rows;
}

export function positionDisplayName(catalog: Pick<OrganizationCatalog, 'positions'> | null, code: string): string {
  return catalog?.positions.find(p => p.code === code)?.name ?? '原有职务';
}

export class OrganizationRequestError extends Error {
  constructor(message: string, public readonly requiresReload = false) { super(message); }
}
export function organizationConflict(reason: unknown): boolean {
  return reason instanceof OrganizationRequestError && reason.requiresReload
    || Boolean(reason && typeof reason === 'object' && 'status' in reason && reason.status === 409);
}
export function organizationErrorMessage(reason: unknown, fallback: string): string {
  if (organizationConflict(reason) && !(reason instanceof OrganizationRequestError)) return '配置已由其他人更新。当前草稿已保留，请重新读取、核对后再保存。';
  return reason instanceof Error ? reason.message : fallback;
}

/** One request group per editor; dispose cancels all work when the page closes. */
export function createOrganizationRequests() {
  const active = new Set<AbortController>();
  let disposed = false;
  async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    if (disposed) throw new Error('页面已关闭。');
    const controller = new AbortController(); active.add(controller);
    const write = Boolean(options.method && options.method !== 'GET');
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try { return await api<T>(path, { ...options, signal: controller.signal, cache: 'no-store' }); }
    catch (reason) {
      if (controller.signal.aborted && !disposed) throw new OrganizationRequestError(write
        ? '保存请求超时，结果待核对。草稿已保留，请重新读取后再操作。' : '读取超时，请重新读取。', write);
      throw reason;
    } finally { clearTimeout(timeout); active.delete(controller); }
  }
  async function catalog(path = '/organization/catalog', options: RequestInit = {}): Promise<OrganizationCatalog> {
    const value = parseOrganizationCatalog(await request<unknown>(path, options));
    if (!value) throw new OrganizationRequestError(options.method ? '保存结果暂时无法核对，草稿已保留，请重新读取。' : '组织目录暂时无法核对，请重新读取。', Boolean(options.method));
    return value;
  }
  return { request, catalog, dispose() { disposed = true; for (const controller of active) controller.abort(); active.clear(); } };
}
