export interface AppointmentDepartment { id: string; parentId: string | null; isActive: boolean; legacyDutyGroup?: string | null }
export interface AppointmentGrant { capabilityCode: string; scopeType: string; departmentId?: string | null }

export function departmentContains(departments: readonly AppointmentDepartment[], ancestorId: string, id: string): boolean {
  const byId = new Map(departments.map(item => [item.id, item]));
  const visited = new Set<string>();
  let current: string | null = id;
  while (current && !visited.has(current)) {
    if (current === ancestorId) return true;
    visited.add(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return false;
}

export function departmentIsUsable(departments: readonly AppointmentDepartment[], id: string): boolean {
  const byId = new Map(departments.map(item => [item.id, item]));
  const visited = new Set<string>();
  let current: string | null = id;
  while (current) {
    if (visited.has(current) || visited.size >= 12) return false;
    const item = byId.get(current);
    if (!item?.isActive) return false;
    visited.add(current);
    current = item.parentId;
  }
  return visited.size > 0;
}

/** A department manager cannot delegate a larger or future-expanding subtree. */
export function departmentGrantCanBeDelegated(
  actorGrants: readonly AppointmentGrant[], desired: AppointmentGrant, departmentId: string,
  departments: readonly AppointmentDepartment[],
): boolean {
  return actorGrants.some(grant => {
    if (grant.capabilityCode !== desired.capabilityCode) return false;
    if (grant.scopeType === 'GLOBAL') return true;
    if (!grant.departmentId) return false;
    if (desired.scopeType === 'DEPARTMENT') return grant.scopeType === 'DEPARTMENT'
      ? grant.departmentId === departmentId
      : grant.scopeType === 'SUBTREE' && departmentContains(departments, grant.departmentId, departmentId);
    return desired.scopeType === 'SUBTREE' && grant.scopeType === 'SUBTREE'
      && departmentContains(departments, grant.departmentId, departmentId);
  });
}
