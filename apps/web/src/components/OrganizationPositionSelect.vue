<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useOrganizationDirectory } from '../organization-directory';
import { groupPositions, registrationDepartmentName, registrationPositionLabels } from '../registration';
const props = defineProps<{ modelValue: string[]; disabled?: boolean; memberType?: string; publicRead?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [codes: string[]] }>();
const { directory, error, load } = useOrganizationDirectory();
const positions = computed(() => directory.value
  ? [...directory.value.positions].filter(p => p.isActive || props.modelValue.includes(p.code)).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'))
  : Object.values(groupPositions).flat().map(code => ({ code, name: registrationPositionLabels[code], description: '', departmentId: '', sortOrder: 0, isActive: true })));
const unknown = computed(() => props.modelValue.filter(code => !positions.value.some(p => p.code === code)));
function toggle(code: string, checked: boolean) {
  emit('update:modelValue', checked ? [...new Set([...props.modelValue, code])] : props.modelValue.filter(value => value !== code));
}
onMounted(() => { void load(props.publicRead); });
</script>
<template>
  <div class="organization-position-select"><p class="position-help">可以跨部门兼任多个职务；已有任职不会因切换主部门被自动移除。</p><div class="dynamic-position-grid"><label v-for="position in positions" :key="position.code" :class="{ inactive: !position.isActive }"><input type="checkbox" :checked="modelValue.includes(position.code)" :disabled="disabled || (!modelValue.includes(position.code) && (!position.isActive || memberType === 'retired'))" @change="toggle(position.code, ($event.target as HTMLInputElement).checked)" /><span><strong>{{ position.name }}<small v-if="!position.isActive">已停用</small></strong><small v-if="position.departmentId">{{ registrationDepartmentName(position.departmentId) }}</small><small v-if="position.description">{{ position.description }}</small></span></label><label v-for="code in unknown" :key="code"><input type="checkbox" checked :disabled="disabled" @change="toggle(code, ($event.target as HTMLInputElement).checked)" /><span><strong>{{ registrationPositionLabels[code] }}</strong><small>原有任职，当前保留</small></span></label></div><p v-if="directory && !positions.length" class="position-help">当前暂无可选职务，可以仅设置部门归属。</p><p v-if="error" class="position-help">{{ error }} <button type="button" :disabled="disabled" @click="load(publicRead, true)">重新读取目录</button></p></div>
</template>
<style scoped>
.position-help { color:var(--muted);font-size:12px;line-height:1.7;margin:0 0 13px; }.position-help button { color:var(--action-accent);background:transparent;border:0;padding:0;font:inherit;text-decoration:underline;cursor:pointer; }.dynamic-position-grid { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px; }.dynamic-position-grid label { display:flex;align-items:flex-start;gap:9px;padding:10px;border:1px solid var(--line);border-radius:7px;min-width:0;cursor:pointer; }.dynamic-position-grid input { width:18px;height:18px;flex:0 0 auto;margin:2px 0 0;accent-color:var(--action-accent); }.dynamic-position-grid span { display:grid;gap:4px;min-width:0; }.dynamic-position-grid strong { color:var(--ink);font-size:13px;font-weight:600; }.dynamic-position-grid small { color:var(--muted);font-size:11px;line-height:1.6; }.dynamic-position-grid strong small { margin-left:6px; }.dynamic-position-grid .inactive { color:var(--muted); }
@media(max-width:650px) { .dynamic-position-grid { grid-template-columns:1fr; }.dynamic-position-grid label { min-height:44px; } }
</style>
