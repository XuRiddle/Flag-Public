import { computed, shallowRef } from 'vue';
import { api } from './api';
import { configureRegistrationDirectoryResolver, type RegistrationDirectory } from './registration';

const snapshot = shallowRef<RegistrationDirectory | null>(null);
const failure = shallowRef('');
let pending: Promise<RegistrationDirectory | null> | undefined;
let pendingPublic = false;
let privateLoaded = false;
configureRegistrationDirectoryResolver(() => snapshot.value);

export function installOrganizationDirectory(value: unknown, publicRead = false): RegistrationDirectory | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (!Number.isSafeInteger(row.revision) || !Array.isArray(row.departments) || !Array.isArray(row.positions)) return null;
  const next: RegistrationDirectory = {
    revision: Number(row.revision),
    departments: row.departments.filter(d => d && typeof d.id === 'string' && typeof d.name === 'string').map(d => ({ id: d.id, parentId: d.parentId ?? null, code: d.code ?? '', name: d.name, sortOrder: Number(d.sortOrder) || 0, legacyDutyGroup: d.legacyDutyGroup ?? null, isActive: d.isActive !== false })),
    positions: row.positions.filter(p => p && typeof p.code === 'string' && typeof p.name === 'string').map(p => ({ code: p.code, departmentId: p.departmentId, name: p.name, description: p.description ?? '', sortOrder: Number(p.sortOrder) || 0, isActive: p.isActive !== false })),
  };
  // Private reads retain archived labels; a later public read must not erase them.
  if (snapshot.value && next.revision < snapshot.value.revision) return snapshot.value;
  if (publicRead && snapshot.value) {
    for (const department of snapshot.value.departments) if (!next.departments.some(d => d.id === department.id)) next.departments.push({ ...department, isActive: false });
    for (const position of snapshot.value.positions) if (!next.positions.some(p => p.code === position.code)) next.positions.push({ ...position, isActive: false });
  }
  snapshot.value = next; failure.value = '';
  return next;
}

export async function loadOrganizationDirectory(publicRead = false, force = false): Promise<RegistrationDirectory | null> {
  if (!force && snapshot.value && (publicRead || privateLoaded)) return snapshot.value;
  if (pending) { const upgrade = !publicRead && pendingPublic; await pending; if (upgrade && !privateLoaded) return loadOrganizationDirectory(false, force); return snapshot.value; }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10_000);
  pendingPublic = publicRead;
  pending = (async () => {
    try {
      const value = await api<unknown>(publicRead ? '/public/organization-catalog' : '/organization/catalog', { signal: controller.signal, cache: 'no-store' });
      const next = installOrganizationDirectory(value, publicRead);
      if (!next) throw new Error('部门与职务目录暂时无法核对。');
      if (!publicRead) privateLoaded = true;
      return next;
    } catch (reason) { failure.value = controller.signal.aborted ? '部门与职务读取超时，可重新读取。' : reason instanceof Error ? reason.message : '部门与职务读取失败。'; return snapshot.value; }
    finally { clearTimeout(timer); pending = undefined; }
  })();
  return pending;
}

export const organizationDirectory = computed(() => snapshot.value);
export const organizationDirectoryError = computed(() => failure.value);
export function useOrganizationDirectory() {
  return { directory: organizationDirectory, error: organizationDirectoryError, load: loadOrganizationDirectory };
}
