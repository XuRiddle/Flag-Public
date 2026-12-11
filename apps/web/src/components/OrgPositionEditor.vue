<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { createOrganizationRequests, departmentPath, flattenDepartments, organizationConflict, organizationErrorMessage, organizationScopeLabels, type OrganizationCatalog, type OrganizationCapabilityOption, type OrganizationPosition, type OrganizationScope } from '../organization-schema';
const props = defineProps<{ catalog: OrganizationCatalog; position: OrganizationPosition | null; departmentId: string | null }>();
const emit = defineEmits<{ close: []; saved: [catalog: OrganizationCatalog]; updated: [catalog: OrganizationCatalog] }>();
const requests = createOrganizationRequests(), working = ref(props.catalog), revision = ref(props.catalog.revision);
const form = reactive({ name: props.position?.name ?? '', departmentId: props.position?.departmentId ?? props.departmentId ?? '', description: props.position?.description ?? '', sortOrder: props.position?.sortOrder ?? 0, isActive: props.position?.isActive ?? true, endAppointments: false });
const selected = ref<Record<string, OrganizationScope>>(Object.fromEntries(props.position?.grants.map(g => [g.capabilityCode, g.scopeType]) ?? []));
const search = ref(''), busy = ref(false), conflicted = ref(false), error = ref(''), notice = ref('');
let disposed = false;
const current = computed(() => working.value.positions.find(p => p.code === props.position?.code) ?? props.position);
const departmentOptions = computed(() => flattenDepartments(working.value).filter(({ department }) => department.isActive || department.id === form.departmentId));
const selectedCount = computed(() => Object.keys(selected.value).length);
const groups = computed(() => {
  const names: Record<string, string> = { organization: '组织与成员', member: '组织与成员', attendance: '训练与考勤', training: '训练与考勤', leave: '请假与审批', asset: '物资管理', score: '志愿与计分', report: '统计与导出', semester: '学期与换届', notification: '通知与催办' };
  const result = new Map<string, OrganizationCapabilityOption[]>();
  const term = search.value.trim();
  for (const cap of working.value.capabilityOptions) {
    if (term && !`${cap.name} ${cap.description}`.includes(term)) continue;
    const name = cap.group && /[\u3400-\u9fff]/.test(cap.group) ? cap.group : names[cap.code.split('.')[0] ?? ''] ?? '其他功能';
    result.set(name, [...(result.get(name) ?? []), cap]);
  }
  return [...result].map(([name, options]) => ({ name, options }));
});
function toggle(cap: OrganizationCapabilityOption, checked: boolean) {
  const next = { ...selected.value };
  if (checked) next[cap.code] = ['SELF', 'DEPARTMENT', 'ASSIGNED_SQUADS', 'SUBTREE', 'GLOBAL'].find(scope => cap.scopeTypes.includes(scope as OrganizationScope)) as OrganizationScope;
  else delete next[cap.code];
  selected.value = next;
}
async function reload() {
  busy.value = true; error.value = ''; notice.value = '';
  try { const next = await requests.catalog(); if (disposed) return; working.value = next; revision.value = next.revision; emit('updated', next); conflicted.value = false; notice.value = '已读取最新目录，草稿仍保留，请核对权限与范围后保存。'; }
  catch (reason) { if (!disposed) error.value = organizationErrorMessage(reason, '读取目录失败。'); }
  finally { if (!disposed) busy.value = false; }
}
async function save() {
  if (busy.value || conflicted.value) return;
  error.value = ''; notice.value = '';
  if (!form.name.trim() || !form.departmentId) { error.value = '请填写职务名称并选择所属部门。'; return; }
  if (!working.value.departments.some(d => d.id === form.departmentId && d.isActive) && form.isActive) { error.value = '启用职务需要选择启用中的部门。'; return; }
  const grants = Object.entries(selected.value).map(([capabilityCode, scopeType]) => ({ capabilityCode, scopeType })).sort((a, b) => a.capabilityCode.localeCompare(b.capabilityCode));
  if (grants.some(g => !working.value.capabilityOptions.some(cap => cap.code === g.capabilityCode && cap.scopeTypes.includes(g.scopeType)))) { error.value = '部分权限或管理范围已变化，请重新读取并核对。'; return; }
  if (!form.isActive && (current.value?.activeMemberCount ?? 0) > 0 && !form.endAppointments) { error.value = '停用前，请明确选择同时结束当前任职；历史记录会保留。'; return; }
  busy.value = true;
  const body = { expectedRevision: revision.value, name: form.name.trim(), departmentId: form.departmentId, description: form.description.trim(), sortOrder: Number(form.sortOrder), grants,
    ...(props.position ? { isActive: form.isActive, ...(!form.isActive && form.endAppointments ? { endAppointments: true } : {}) } : {}) };
  try { const next = await requests.catalog(`/developer/organization-schema/positions${props.position ? `/${encodeURIComponent(props.position.code)}` : ''}`, { method: props.position ? 'PATCH' : 'POST', body: JSON.stringify(body) }); if (!disposed) emit('saved', next); }
  catch (reason) { if (!disposed) { conflicted.value = organizationConflict(reason); error.value = organizationErrorMessage(reason, '保存职务失败。'); } }
  finally { if (!disposed) busy.value = false; }
}
onBeforeUnmount(() => { disposed = true; requests.dispose(); });
</script>
<template>
  <div class="modal-backdrop" @click.self="!busy && emit('close')"><form class="modal-card wide org-position-editor" role="dialog" aria-modal="true" aria-labelledby="org-position-title" @submit.prevent="save">
    <div class="modal-heading"><div><p class="eyebrow">职务设置</p><h3 id="org-position-title">{{ position ? '编辑职务与权限' : '新增职务' }}</h3></div><button type="button" aria-label="关闭职务设置" :disabled="busy" @click="emit('close')">×</button></div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <fieldset :disabled="busy">
      <div class="form-columns"><label class="field-label"><span>职务名称</span><input v-model="form.name" maxlength="80" required autofocus /></label><label class="field-label"><span>所属部门</span><select v-model="form.departmentId" required :disabled="Boolean(position && current?.activeMemberCount)"><option value="" disabled>请选择部门</option><option v-for="{ department } in departmentOptions" :key="department.id" :value="department.id" :disabled="!department.isActive">{{ departmentPath(working, department.id) }}{{ department.isActive ? '' : '（已停用）' }}</option></select></label></div>
      <p v-if="position && current?.activeMemberCount" class="muted">当前有 {{ current.activeMemberCount }} 人任职。修改名称和权限会应用到这些成员；移动职务前请先调整现有任职。</p>
      <label class="field-label"><span>职务说明</span><textarea v-model="form.description" rows="2" maxlength="500"></textarea></label>
      <label class="field-label sort-field"><span>排列顺序</span><input v-model.number="form.sortOrder" type="number" min="0" max="10000" required /></label>
      <div class="permissions-heading"><div><h4>功能权限与管理范围</h4><p>勾选该职务可使用的功能，再逐项选择管理范围。未勾选的功能不会由此职务授予。</p></div><strong>已选 {{ selectedCount }} 项</strong></div>
      <label class="permission-search"><span class="visually-hidden">搜索功能权限</span><input v-model="search" type="search" placeholder="搜索功能名称" /></label>
      <p v-if="!working.capabilityOptions.length" class="form-note">当前没有可配置的功能，请重新读取目录。</p>
      <div class="permission-groups"><section v-for="group in groups" :key="group.name" class="permission-group"><h5>{{ group.name }}</h5><div class="permission-list"><div v-for="cap in group.options" :key="cap.code" class="permission-row" :class="{ chosen: Boolean(selected[cap.code]) }"><label class="permission-toggle"><input type="checkbox" :checked="Boolean(selected[cap.code])" :disabled="cap.grantable === false || !cap.scopeTypes.length" @change="toggle(cap, ($event.target as HTMLInputElement).checked)" /><span><strong>{{ cap.name }}</strong><small>{{ cap.description }}</small></span></label><label v-if="selected[cap.code]" class="scope-choice"><span class="visually-hidden">{{ cap.name }}的管理范围</span><select v-model="selected[cap.code]" :aria-label="`${cap.name}的管理范围`"><option v-for="scope in cap.scopeTypes" :key="scope" :value="scope">{{ organizationScopeLabels[scope] }}</option></select></label></div></div></section></div>
      <p v-if="search && !groups.length" class="muted">没有匹配的功能，已选权限仍会保留。</p>
      <section v-if="position" class="position-status"><label class="checkbox-label"><input v-model="form.isActive" type="checkbox" />启用此职务</label><template v-if="!form.isActive && current?.activeMemberCount"><p>停用后不再授予此职务的权限，当前 {{ current.activeMemberCount }} 人的该项任职需要结束。</p><label class="checkbox-label"><input v-model="form.endAppointments" type="checkbox" />同时结束这些任职，保留历史记录</label></template><p v-else class="muted">停用的职务不再提供给新任命，原有名称和历史记录保留。</p></section>
    </fieldset>
    <div class="modal-actions"><button v-if="conflicted" type="button" class="secondary-button" :disabled="busy" @click="reload">重新读取，保留草稿</button><button type="button" class="secondary-button" :disabled="busy" @click="emit('close')">取消</button><button type="submit" class="primary-button" :disabled="busy || conflicted">{{ busy ? '处理中…' : '保存职务与权限' }}</button></div>
  </form></div>
</template>
<style scoped>
fieldset { border:0; margin:0; padding:0; min-width:0; }.org-position-editor { width:min(940px,100%); }.org-position-editor .muted,.position-status p { color:var(--muted); font-size:12px; line-height:1.7; }.sort-field { max-width:200px; }.field-label textarea { width:100%; resize:vertical; }
.permissions-heading { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; margin:24px 0 13px; }.permissions-heading h4 { margin:0; font-size:15px; }.permissions-heading p { margin:6px 0 0; color:var(--muted); font-size:12px; line-height:1.7; }.permissions-heading > strong { white-space:nowrap; font-size:12px; color:var(--action-accent); }.permission-search { display:block; margin-bottom:14px; }.permission-search input { width:100%; }
.permission-groups { display:grid; gap:17px; }.permission-group { border:1px solid var(--line); border-radius:8px; overflow:hidden; }.permission-group h5 { margin:0; padding:12px 15px; background:var(--surface-raised); color:var(--ink); font-size:13px; }.permission-row { display:flex; justify-content:space-between; align-items:center; gap:14px; padding:12px 15px; border-top:1px solid var(--line); }.permission-row.chosen { background:var(--action-tint); }.permission-toggle { display:flex; align-items:flex-start; gap:10px; min-width:0; cursor:pointer; }.permission-toggle input,.checkbox-label input { width:18px; height:18px; flex:0 0 auto; margin:2px 0 0; accent-color:var(--action-accent); }.permission-toggle span { display:grid; gap:4px; min-width:0; }.permission-toggle strong { color:var(--ink); font-size:13px; font-weight:600; }.permission-toggle small { color:var(--muted); font-size:11px; line-height:1.6; }.scope-choice { flex:0 0 180px; }.scope-choice select { width:100%; font-size:12px; }.position-status { margin-top:22px; padding-top:16px; border-top:1px solid var(--line); }.checkbox-label { display:flex; gap:10px; align-items:center; min-height:40px; font-size:13px; }.visually-hidden { position:absolute; width:1px;height:1px;overflow:hidden;clip-path:inset(50%); }
@media(max-width:700px) { .permission-row { flex-wrap:wrap; }.scope-choice { flex:1 1 100%; margin-left:28px; }.checkbox-label { min-height:44px; }.permissions-heading { flex-wrap:wrap; } }
</style>
