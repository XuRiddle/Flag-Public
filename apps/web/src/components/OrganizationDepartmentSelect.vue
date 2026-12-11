<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useOrganizationDirectory } from '../organization-directory';
import { registrationDepartmentGroup, registrationDepartmentName, registrationGroupLabels, type RegistrationDutyGroup } from '../registration';
const props = defineProps<{ modelValue?: string | null; legacyGroup?: RegistrationDutyGroup | null; required?: boolean; disabled?: boolean; publicRead?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [id: string | null]; 'group-change': [group: RegistrationDutyGroup | null] }>();
const { directory, error, load } = useOrganizationDirectory();
const options = computed(() => [...(directory.value?.departments ?? [])].filter(d => d.isActive || d.id === props.modelValue).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN')));
const unknown = computed(() => Boolean(props.modelValue && directory.value && !directory.value.departments.some(d => d.id === props.modelValue)));
function change(event: Event) {
  const id = (event.target as HTMLSelectElement).value || null;
  emit('update:modelValue', id); emit('group-change', registrationDepartmentGroup(id));
}
watch([directory, () => props.legacyGroup], () => {
  if (props.modelValue === undefined && props.legacyGroup) {
    const current = directory.value?.departments.find(d => d.isActive && d.legacyDutyGroup === props.legacyGroup);
    if (current) emit('update:modelValue', current.id);
  }
}, { immediate: true });
onMounted(() => { void load(props.publicRead); });
</script>
<template>
  <select v-if="directory" :value="modelValue ?? ''" :required="required" :disabled="disabled" @change="change"><option value="" :disabled="required">{{ required ? '请选择部门' : '暂未分配部门' }}</option><option v-if="unknown" :value="modelValue ?? ''">原有部门（当前保留）</option><option v-for="department in options" :key="department.id" :value="department.id" :disabled="!department.isActive">{{ registrationDepartmentName(department.id) }}{{ department.isActive ? '' : '（已停用）' }}</option></select>
  <select v-else :value="legacyGroup ?? ''" :required="required" :disabled="disabled" @change="emit('group-change', (($event.target as HTMLSelectElement).value || null) as RegistrationDutyGroup | null)"><option value="" :disabled="required">{{ required ? '请选择部门' : '暂未分配部门' }}</option><option v-for="(name, code) in registrationGroupLabels" :key="code" :value="code">{{ name }}</option></select>
  <small v-if="error" class="directory-retry">{{ error }} <button type="button" :disabled="disabled" @click="load(publicRead, true)">重新读取</button></small>
</template>
<style scoped>
select { width:100%; min-width:0; }.directory-retry { display:block; color:var(--muted);font-size:11px;line-height:1.7;margin-top:6px; }.directory-retry button { color:var(--action-accent);border:0;background:transparent;cursor:pointer;padding:0;font:inherit;text-decoration:underline; }
</style>
