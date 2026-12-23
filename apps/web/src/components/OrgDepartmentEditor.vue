<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { createOrganizationRequests, departmentDescendants, departmentPath, flattenDepartments, organizationConflict, organizationErrorMessage, type OrganizationCatalog, type OrganizationDepartment } from '../organization-schema';
const props = defineProps<{ catalog: OrganizationCatalog; department: OrganizationDepartment | null; parentId?: string | null }>();
const emit = defineEmits<{ close: []; saved: [catalog: OrganizationCatalog]; updated: [catalog: OrganizationCatalog] }>();
const requests = createOrganizationRequests();
const working = ref(props.catalog), revision = ref(props.catalog.revision);
const form = reactive({ name: props.department?.name ?? '', parentId: props.department?.parentId ?? props.parentId ?? '', description: props.department?.description ?? '', sortOrder: props.department?.sortOrder ?? 0, isActive: props.department?.isActive ?? true });
const busy = ref(false), conflicted = ref(false), error = ref(''), notice = ref('');
let disposed = false;
const current = computed(() => working.value.departments.find(d => d.id === props.department?.id) ?? props.department);
const parentOptions = computed(() => {
  const excluded = props.department ? departmentDescendants(working.value, props.department.id) : new Set<string>();
  return flattenDepartments(working.value).filter(({ department }) => !excluded.has(department.id) && (department.isActive || department.id === form.parentId));
});
const openMembershipCount = computed(() => current.value?.openMembershipCount ?? current.value?.activeMemberCount ?? 0);
const deactivateBlocked = computed(() => Boolean(openMembershipCount.value || current.value?.activePositionCount || current.value?.childCount));
async function reload() {
  busy.value = true; error.value = ''; notice.value = '';
  try { const next = await requests.catalog(); if (disposed) return; working.value = next; revision.value = next.revision; emit('updated', next); conflicted.value = false; notice.value = '已读取最新目录，草稿仍保留，请核对后保存。'; }
  catch (reason) { if (!disposed) error.value = organizationErrorMessage(reason, '读取目录失败。'); }
  finally { if (!disposed) busy.value = false; }
}
async function save() {
  if (busy.value || conflicted.value) return;
  if (!form.name.trim()) { error.value = '请填写部门名称。'; return; }
  if (form.parentId && !working.value.departments.some(d => d.id === form.parentId && d.isActive)) { error.value = '请选择启用中的上级部门。'; return; }
  if (current.value?.isActive && !form.isActive && deactivateBlocked.value) { error.value = '请先转移当前成员、下级部门及启用中的职务，再停用此部门。'; return; }
  busy.value = true; error.value = ''; notice.value = '';
  const body = { expectedRevision: revision.value, name: form.name.trim(), parentId: form.parentId || null, description: form.description.trim(), sortOrder: Number(form.sortOrder), ...(props.department ? { isActive: form.isActive } : {}) };
  try { const next = await requests.catalog(`/developer/organization-schema/departments${props.department ? `/${props.department.id}` : ''}`, { method: props.department ? 'PATCH' : 'POST', body: JSON.stringify(body) }); if (!disposed) emit('saved', next); }
  catch (reason) { if (!disposed) { conflicted.value = organizationConflict(reason); error.value = organizationErrorMessage(reason, '保存部门失败。'); } }
  finally { if (!disposed) busy.value = false; }
}
onBeforeUnmount(() => { disposed = true; requests.dispose(); });
</script>
<template>
  <div class="modal-backdrop" @click.self="!busy && emit('close')"><form class="modal-card org-editor" role="dialog" aria-modal="true" aria-labelledby="org-department-title" @submit.prevent="save">
    <div class="modal-heading"><div><h3 id="org-department-title">{{ department ? '编辑部门' : '新增部门' }}</h3></div><button type="button" aria-label="关闭部门设置" :disabled="busy" @click="emit('close')">×</button></div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <fieldset :disabled="busy"><label class="field-label"><span>部门名称</span><input v-model="form.name" maxlength="80" required autofocus /></label>
      <label class="field-label"><span>上级部门</span><select v-model="form.parentId"><option value="">顶层部门</option><option v-for="{ department: item } in parentOptions" :key="item.id" :value="item.id" :disabled="!item.isActive">{{ departmentPath(working, item.id) }}{{ item.isActive ? '' : '（已停用）' }}</option></select></label>
      <label class="field-label"><span>部门说明</span><textarea v-model="form.description" maxlength="500" rows="3"></textarea></label><label class="field-label"><span>排列顺序</span><input v-model.number="form.sortOrder" type="number" min="0" max="10000" required /><small class="muted">数字较小的部门排在前面。</small></label>
      <label v-if="department" class="checkbox-label"><input v-model="form.isActive" type="checkbox" :disabled="current?.isActive && deactivateBlocked" />启用此部门</label>
      <p v-if="department && deactivateBlocked" class="form-note">当前在役 {{ current?.activeMemberCount ?? 0 }} 人。停用前需处理 {{ openMembershipCount }} 条未结束的成员归属、{{ current?.childCount ?? 0 }} 个下级部门和 {{ current?.activePositionCount ?? 0 }} 个启用职务。</p>
      <p v-else-if="department" class="muted">停用后不再接受新归属，历史部门与任职记录保留。</p>
    </fieldset>
    <div class="modal-actions"><button v-if="conflicted" type="button" class="secondary-button" :disabled="busy" @click="reload">重新读取，保留草稿</button><button type="button" class="secondary-button" :disabled="busy" @click="emit('close')">取消</button><button type="submit" class="primary-button" :disabled="busy || conflicted">{{ busy ? '处理中…' : '保存部门' }}</button></div>
  </form></div>
</template>
<style scoped>
fieldset { border:0; margin:0; padding:0; min-width:0; }.org-editor { width:min(560px,100%); }.checkbox-label { display:flex; align-items:center; gap:9px; margin:18px 0; min-height:40px; }.checkbox-label input { width:18px; height:18px; }.org-editor .muted { font-size:12px; line-height:1.7; }.field-label textarea { width:100%; resize:vertical; }
</style>
