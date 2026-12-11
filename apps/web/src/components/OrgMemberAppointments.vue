<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { refreshSession } from '../api';
import { memberLabels } from '../member-profile';
import { createOrganizationRequests, departmentDescendants, departmentPath, flattenDepartments, organizationConflict, organizationErrorMessage, organizationScopeLabels, positionDisplayName, type OrganizationAppointmentMember, type OrganizationAppointments, type OrganizationCatalog } from '../organization-schema';
const props = defineProps<{ catalog: OrganizationCatalog }>();
const emit = defineEmits<{ changed: []; catalogUpdated: [catalog: OrganizationCatalog] }>();
const requests = createOrganizationRequests(), working = ref(props.catalog);
const data = ref<OrganizationAppointments | null>(null), loading = ref(false), saving = ref(false), error = ref(''), notice = ref('');
const search = ref(''), departmentFilter = ref(''), includeChildren = ref(true);
const editing = ref<OrganizationAppointmentMember | null>(null), conflicted = ref(false), editorError = ref(''), editorNotice = ref('');
const expectedSchemaRevision = ref(props.catalog.revision), expectedUpdatedAt = ref('');
const form = reactive({ primaryDepartmentId: '', departmentIds: [] as string[], positionCodes: [] as string[] });
let disposed = false;
const canManage = computed(() => Boolean(data.value?.canManage && data.value.semester && ['ACTIVE', 'REVIEW'].includes(data.value.semester.status)));
const flatDepartments = computed(() => flattenDepartments(working.value));
const filtered = computed(() => {
  const term = search.value.trim().toLocaleLowerCase();
  const allowed = departmentFilter.value ? includeChildren.value ? departmentDescendants(working.value, departmentFilter.value) : new Set([departmentFilter.value]) : null;
  return (data.value?.members ?? []).filter(member => {
    const ids = new Set([...(member.departmentIds ?? []), ...(member.primaryDepartmentId ? [member.primaryDepartmentId] : [])]);
    for (const code of member.positionCodes) { const departmentId = working.value.positions.find(p => p.code === code)?.departmentId; if (departmentId) ids.add(departmentId); }
    if (allowed && ![...ids].some(id => allowed.has(id))) return false;
    return !term || `${member.displayName} ${member.username} ${[...ids].map(id => departmentPath(working.value, id)).join(' ')} ${member.positionCodes.map(code => positionDisplayName(working.value, code)).join(' ')}`.toLocaleLowerCase().includes(term);
  });
});
const assignmentDepartments = computed(() => flatDepartments.value.filter(({ department }) => department.isActive || form.departmentIds.includes(department.id) || form.primaryDepartmentId === department.id));
const positionGroups = computed(() => flatDepartments.value.map(({ department }) => ({ department,
  positions: working.value.positions.filter(p => p.departmentId === department.id && (p.isActive || form.positionCodes.includes(p.code))),
})).filter(group => group.positions.length));
const unknownPositions = computed(() => form.positionCodes.filter(code => !working.value.positions.some(p => p.code === code)));
function memberDepartments(member: OrganizationAppointmentMember) {
  return [...new Set([...(member.departmentIds ?? []), ...(member.primaryDepartmentId ? [member.primaryDepartmentId] : [])])].map(id => departmentPath(working.value, id)).join('、') || '未分配部门';
}
function departmentHasPosition(id: string) { return form.positionCodes.some(code => working.value.positions.some(p => p.code === code && p.departmentId === id)); }
function primaryChanged() { if (form.primaryDepartmentId && !form.departmentIds.includes(form.primaryDepartmentId)) form.departmentIds.push(form.primaryDepartmentId); }
function toggleDepartment(id: string, checked: boolean) {
  if (checked) { if (!form.departmentIds.includes(id)) form.departmentIds.push(id); }
  else if (id !== form.primaryDepartmentId && !departmentHasPosition(id)) form.departmentIds = form.departmentIds.filter(value => value !== id);
}
function togglePosition(code: string, checked: boolean) {
  if (checked) {
    if (!form.positionCodes.includes(code)) form.positionCodes.push(code);
    const id = working.value.positions.find(p => p.code === code)?.departmentId;
    if (id && !form.departmentIds.includes(id)) form.departmentIds.push(id);
  } else form.positionCodes = form.positionCodes.filter(value => value !== code);
}
function positionScopeSummary(code: string) {
  const position = working.value.positions.find(p => p.code === code);
  return position?.grants.map(g => `${working.value.capabilityOptions.find(cap => cap.code === g.capabilityCode)?.name ?? '原有功能'}（${organizationScopeLabels[g.scopeType]}）`).join('、') || '此职务未单独授予功能权限';
}
async function load() {
  if (loading.value) return;
  loading.value = true; error.value = '';
  try { const next = await requests.request<OrganizationAppointments>('/organization/appointments'); if (!disposed) data.value = next; }
  catch (reason) { if (!disposed) error.value = organizationErrorMessage(reason, '读取成员任职失败。'); }
  finally { if (!disposed) loading.value = false; }
}
function open(member: OrganizationAppointmentMember) {
  if (saving.value) return;
  editing.value = member; expectedUpdatedAt.value = member.updatedAt; expectedSchemaRevision.value = working.value.revision;
  form.primaryDepartmentId = member.primaryDepartmentId ?? '';
  form.departmentIds = [...new Set([...(member.departmentIds ?? []), ...(member.primaryDepartmentId ? [member.primaryDepartmentId] : [])])];
  form.positionCodes = [...member.positionCodes]; conflicted.value = false; editorError.value = ''; editorNotice.value = '';
  for (const code of form.positionCodes) {
    const departmentId = working.value.positions.find(p => p.code === code)?.departmentId;
    if (departmentId && !form.departmentIds.includes(departmentId)) form.departmentIds.push(departmentId);
  }
}
async function reloadEditor() {
  if (!editing.value || saving.value) return;
  saving.value = true; editorError.value = ''; editorNotice.value = '';
  try {
    const [catalog, appointments] = await Promise.all([requests.catalog(), requests.request<OrganizationAppointments>('/organization/appointments')]);
    if (disposed) return;
    const latest = appointments.members.find(member => member.id === editing.value?.id);
    if (!latest) throw new Error('该成员已不在当前可管理名单中，请关闭后重新读取。');
    working.value = catalog; data.value = appointments; editing.value = latest;
    expectedSchemaRevision.value = catalog.revision; expectedUpdatedAt.value = latest.updatedAt;
    emit('catalogUpdated', catalog); conflicted.value = false; editorNotice.value = '已读取最新任职和目录。草稿仍保留，请对照当前任职核对后保存。';
  } catch (reason) { if (!disposed) editorError.value = organizationErrorMessage(reason, '重新读取失败。'); }
  finally { if (!disposed) saving.value = false; }
}
async function save() {
  if (!editing.value || !canManage.value || saving.value || conflicted.value) return;
  editorError.value = ''; editorNotice.value = '';
  if (!expectedUpdatedAt.value) { editorError.value = '成员版本信息暂不可用，请重新读取。'; conflicted.value = true; return; }
  const departmentIds = [...new Set([...form.departmentIds, ...(form.primaryDepartmentId ? [form.primaryDepartmentId] : [])])];
  saving.value = true;
  try {
    const response = await requests.request<{ message?: string }>(`/organization/members/${editing.value.id}/appointments`, { method: 'PATCH', body: JSON.stringify({ primaryDepartmentId: form.primaryDepartmentId || null, departmentIds, positionCodes: [...form.positionCodes], expectedUpdatedAt: expectedUpdatedAt.value, expectedSchemaRevision: expectedSchemaRevision.value }) });
    if (disposed) return;
    editing.value = null; notice.value = response.message ?? '成员归属与兼任职务已保存。';
    try { await refreshSession(); } catch { notice.value += ' 请刷新页面以同步当前权限。'; }
    await load(); emit('changed');
  } catch (reason) { if (!disposed) { conflicted.value = organizationConflict(reason); editorError.value = organizationErrorMessage(reason, '保存成员任职失败。'); } }
  finally { if (!disposed) saving.value = false; }
}
watch(() => props.catalog, next => { if (!editing.value) working.value = next; });
onMounted(load);
onBeforeUnmount(() => { disposed = true; requests.dispose(); });
</script>
<template>
  <section class="org-appointments" aria-labelledby="org-appointments-title">
    <div class="panel-heading"><div><h3 id="org-appointments-title">成员归属与兼任职务</h3><p>为成员设置主部门、兼任部门与多个职务；同一人可以跨部门兼任。</p></div><button type="button" class="secondary-button" :disabled="loading || saving" @click="load">{{ loading ? '读取中…' : '重新读取名单' }}</button></div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <p v-if="loading && !data" class="muted" role="status">正在读取当前学期任职…</p>
    <template v-if="data"><p class="muted appointment-semester">{{ data.semester?.name ?? '未启用学期' }} · 当前可见 {{ data.members.length }} 人<template v-if="!canManage"> · 当前仅供查看</template></p>
      <div class="appointment-filters"><label class="field-label"><span>搜索成员</span><input v-model="search" type="search" placeholder="姓名、账号、部门或职务" /></label><label class="field-label"><span>按部门查看</span><select v-model="departmentFilter"><option value="">全部可见部门</option><option v-for="{ department } in flatDepartments" :key="department.id" :value="department.id">{{ departmentPath(working, department.id) }}</option></select></label><label class="checkbox-label"><input v-model="includeChildren" type="checkbox" />包含下级部门</label></div>
      <p v-if="!filtered.length" class="form-note">{{ data.semester ? '没有匹配的成员。' : '启用学期后，可维护当前成员的任职。' }}</p>
      <div v-else class="appointment-members"><article v-for="member in filtered" :key="member.id" class="appointment-member"><div class="member-heading"><div><strong>{{ member.displayName }}</strong><small>{{ member.username }} · {{ memberLabels[member.memberType] }}</small></div><button type="button" class="secondary-button compact" @click="open(member)">{{ canManage ? '设置任职' : '查看任职' }}</button></div><p>{{ memberDepartments(member) }}</p><div class="position-tags"><span v-for="code in member.positionCodes" :key="code">{{ positionDisplayName(working, code) }}</span><small v-if="!member.positionCodes.length">暂无兼任职务</small></div></article></div>
    </template>
  </section>
  <div v-if="editing" class="modal-backdrop" @click.self="!saving && (editing = null)"><form class="modal-card wide org-appointment-editor" role="dialog" aria-modal="true" aria-labelledby="org-appointment-title" @submit.prevent="save">
    <div class="modal-heading"><div><p class="eyebrow">成员任职</p><h3 id="org-appointment-title">{{ editing.displayName }}的部门与职务</h3><p class="modal-subtitle">当前任职：{{ editing.positionCodes.map(code => positionDisplayName(working, code)).join('、') || '暂无职务' }}</p></div><button type="button" aria-label="关闭成员任职设置" :disabled="saving" @click="editing = null">×</button></div>
    <p v-if="editorError" class="alert error" role="alert">{{ editorError }}</p><p v-if="editorNotice" class="alert success" role="status">{{ editorNotice }}</p>
    <fieldset :disabled="saving || !canManage"><label class="field-label"><span>主部门</span><select v-model="form.primaryDepartmentId" @change="primaryChanged"><option value="">暂未分配</option><option v-for="{ department } in assignmentDepartments" :key="department.id" :value="department.id" :disabled="!department.isActive">{{ departmentPath(working, department.id) }}{{ department.isActive ? '' : '（已停用）' }}</option></select></label>
      <section class="assignment-section"><h4>部门归属</h4><p class="muted">主部门与已选职务所在的部门会保留；取消这些职务后，可移除相应兼任归属。</p><div class="department-checks"><label v-for="{ department } in assignmentDepartments" :key="department.id" class="checkbox-label"><input type="checkbox" :checked="form.departmentIds.includes(department.id)" :disabled="department.id === form.primaryDepartmentId || departmentHasPosition(department.id) || !department.isActive" @change="toggleDepartment(department.id, ($event.target as HTMLInputElement).checked)" /><span>{{ departmentPath(working, department.id) }}<small v-if="department.id === form.primaryDepartmentId">主部门</small></span></label></div></section>
      <section class="assignment-section"><h4>兼任职务</h4><p class="muted">可以在不同部门选择多个职务。原有任职仅在你取消勾选后结束，历史记录会保留。</p><div class="assignment-position-groups"><section v-for="group in positionGroups" :key="group.department.id"><h5>{{ departmentPath(working, group.department.id) }}</h5><label v-for="position in group.positions" :key="position.code" class="position-check"><input type="checkbox" :checked="form.positionCodes.includes(position.code)" :disabled="!position.isActive && !form.positionCodes.includes(position.code)" @change="togglePosition(position.code, ($event.target as HTMLInputElement).checked)" /><span><strong>{{ position.name }}<small v-if="!position.isActive">已停用</small></strong><small>{{ position.description || '按此职务的权限与管理范围执行' }}</small></span></label></section></div><div v-if="unknownPositions.length" class="form-note"><p>以下原有任职暂未出现在目录中，当前选择会保留。</p><label v-for="code in unknownPositions" :key="code" class="checkbox-label"><input type="checkbox" checked @change="togglePosition(code, ($event.target as HTMLInputElement).checked)" />原有职务</label></div></section>
      <details v-if="form.positionCodes.length" class="appointment-preview"><summary>查看所选职务的功能与范围（{{ form.positionCodes.length }}项任职）</summary><ul><li v-for="code in form.positionCodes" :key="code"><strong>{{ positionDisplayName(working, code) }}</strong><p>{{ positionScopeSummary(code) }}</p></li></ul></details>
    </fieldset>
    <div class="modal-actions"><button v-if="conflicted" type="button" class="secondary-button" :disabled="saving" @click="reloadEditor">重新读取，保留草稿</button><button type="button" class="secondary-button" :disabled="saving" @click="editing = null">{{ canManage ? '取消' : '关闭' }}</button><button v-if="canManage" class="primary-button" type="submit" :disabled="saving || conflicted">{{ saving ? '保存中…' : '保存成员任职' }}</button></div>
  </form></div>
</template>
<style scoped>
.org-appointments .panel-heading p,.org-appointments .muted { color:var(--muted); font-size:12px; line-height:1.7; }.appointment-semester { margin-bottom:14px; }.appointment-filters { display:grid; grid-template-columns:minmax(160px,1fr) minmax(160px,1fr) auto; gap:16px; align-items:end; margin-bottom:18px; }.appointment-filters .field-label { margin:0; }.checkbox-label { display:flex; align-items:center; gap:9px; min-height:40px; font-size:12px; }.checkbox-label input,.position-check input { width:18px;height:18px;flex:0 0 auto;accent-color:var(--action-accent); }.checkbox-label span { min-width:0; overflow-wrap:anywhere; }.checkbox-label small { margin-left:6px; color:var(--action-accent); }
.appointment-members { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; }.appointment-member { min-width:0; padding:17px; border:1px solid var(--line); border-radius:8px; }.member-heading { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; }.member-heading strong { display:block; font-size:14px; }.member-heading small { display:block; margin-top:5px; color:var(--muted); font-size:11px; }.appointment-member > p { color:var(--muted); font-size:12px; line-height:1.7; overflow-wrap:anywhere; }.position-tags { display:flex; flex-wrap:wrap; gap:6px; }.position-tags span { padding:4px 8px; border-radius:5px; background:var(--action-tint); color:var(--action-accent); font-size:11px; }.position-tags > small { color:var(--muted);font-size:12px; }
.org-appointment-editor { width:min(900px,100%); }.org-appointment-editor fieldset { border:0;margin:0;padding:0;min-width:0; }.assignment-section { margin-top:23px; }.assignment-section h4 { margin:0 0 8px;font-size:15px; }.assignment-section .muted { font-size:12px;line-height:1.7; }.department-checks { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 20px; }.assignment-position-groups { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px; }.assignment-position-groups > section { border:1px solid var(--line);border-radius:7px;padding:14px;min-width:0; }.assignment-position-groups h5 { margin:0 0 12px;font-size:12px;color:var(--muted);line-height:1.7; }.position-check { display:flex;align-items:flex-start;gap:10px;min-height:40px;margin:10px 0;cursor:pointer; }.position-check span { display:grid;gap:4px;min-width:0; }.position-check strong { font-size:13px;font-weight:600; }.position-check small { color:var(--muted);font-size:11px;line-height:1.6; }.position-check strong small { margin-left:6px; }.appointment-preview { margin-top:20px;border-top:1px solid var(--line);padding-top:15px;font-size:12px; }.appointment-preview summary { cursor:pointer;color:var(--action-accent); }.appointment-preview ul { list-style:none;padding:0; }.appointment-preview li { margin:15px 0; }.appointment-preview p { color:var(--muted);font-size:12px;line-height:1.8; }
@media(max-width:760px) { .appointment-filters,.appointment-members,.department-checks,.assignment-position-groups { grid-template-columns:1fr; }.checkbox-label,.position-check { min-height:44px; } }
</style>
