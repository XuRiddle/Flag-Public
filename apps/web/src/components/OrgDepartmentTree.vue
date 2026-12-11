<script setup lang="ts">
import { computed, ref } from 'vue';
import { departmentPath, flattenDepartments, type OrganizationCatalog } from '../organization-schema';
const props = defineProps<{ catalog: OrganizationCatalog; selectedId: string | null; showInactive?: boolean }>();
const emit = defineEmits<{ select: [id: string | null] }>();
const collapsed = ref(new Set<string>());
const search = ref('');
const rows = computed(() => flattenDepartments(props.catalog).filter(({ department }) => {
  if (!props.showInactive && !department.isActive && department.id !== props.selectedId) return false;
  if (search.value.trim()) return departmentPath(props.catalog, department.id).includes(search.value.trim());
  let parent = department.parentId;
  const seen = new Set<string>();
  while (parent && !seen.has(parent)) {
    if (collapsed.value.has(parent)) return false;
    seen.add(parent); parent = props.catalog.departments.find(d => d.id === parent)?.parentId ?? null;
  }
  return true;
}));
function toggle(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  collapsed.value = next;
}
</script>
<template>
  <nav class="org-department-tree" aria-label="部门层级">
    <label class="tree-search"><span class="visually-hidden">搜索部门</span><input v-model="search" type="search" placeholder="搜索部门" /></label>
    <button type="button" class="tree-all" :class="{ selected: selectedId === null }" @click="emit('select', null)">全部部门</button>
    <ul v-if="rows.length"><li v-for="{ department, depth } in rows" :key="department.id" class="tree-row" :style="{ paddingInlineStart: `${Math.min(depth, 8) * 14}px` }">
      <button v-if="catalog.departments.some(d => d.parentId === department.id && (showInactive || d.isActive))" type="button" class="tree-fold" :aria-label="`${collapsed.has(department.id) ? '展开' : '收起'}${department.name}`" :aria-expanded="!collapsed.has(department.id)" @click="toggle(department.id)">{{ collapsed.has(department.id) ? '▸' : '▾' }}</button><span v-else class="tree-fold-space"></span>
      <button type="button" class="tree-select" :class="{ selected: selectedId === department.id, inactive: !department.isActive }" :title="departmentPath(catalog, department.id)" @click="emit('select', department.id)"><span>{{ department.name }}<small v-if="!department.isActive">已停用</small></span><em>{{ department.activeMemberCount ?? 0 }}</em></button>
    </li></ul>
    <p v-else class="muted">{{ search ? '没有匹配的部门' : '暂无部门' }}</p>
  </nav>
</template>
<style scoped>
.tree-search { display:block; margin-bottom:12px; }.tree-search input { width:100%; min-width:0; }
.tree-all,.tree-select { border:0; background:transparent; color:var(--ink); text-align:left; cursor:pointer; border-radius:7px; }
.tree-all { width:100%; padding:11px 12px; font-weight:600; }.tree-all.selected,.tree-select.selected { background:var(--action-tint); color:var(--action-accent); }
ul { list-style:none; margin:7px 0 0; padding:0; }.tree-row { display:flex; align-items:center; min-width:0; margin:3px 0; }
.tree-fold,.tree-fold-space { width:28px; min-width:28px; height:36px; }.tree-fold { border:0; background:transparent; color:var(--muted); cursor:pointer; font-size:17px; }
.tree-select { flex:1; display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; padding:9px 10px; font-size:13px; }
.tree-select > span { min-width:0; overflow-wrap:anywhere; }.tree-select small { display:inline-block; margin-left:6px; color:var(--muted); font-size:10px; }.tree-select em { color:var(--muted); font-style:normal; font-size:11px; }.tree-select.inactive { color:var(--muted); }
.visually-hidden { position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%); }
@media(max-width:700px) { .tree-fold,.tree-fold-space { height:44px; }.tree-select,.tree-all { min-height:44px; } }
</style>
