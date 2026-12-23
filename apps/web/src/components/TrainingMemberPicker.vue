<script setup lang="ts">
import { computed, ref } from 'vue';
import { displayAccountId } from '../account-display';
import type { TrainingGroupMember } from '../training-group-types';

const props = defineProps<{ members: TrainingGroupMember[]; modelValue: string[]; disabled?: boolean; label?: string; selectedOnly?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [ids: string[]] }>();
const search = ref('');
const squadron = ref('');
const orgUnit = ref('');
const labels: Record<string, string> = { reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '退役' };
const selected = computed(() => new Set(props.modelValue));
const squadrons = computed(() => [...new Set(props.members.map((item) => item.squadronName).filter(Boolean))].sort() as string[]);
const orgUnits = computed(() => [...new Set(props.members.map((item) => item.orgUnit).filter(Boolean))].sort() as string[]);
const visible = computed(() => {
  const query = search.value.trim().toLowerCase();
  return props.members.filter((member) => (!query || `${member.displayName} ${member.username} ${displayAccountId(member.username)}`.toLowerCase().includes(query))
    && (!props.selectedOnly || selected.value.has(member.id))
    && (!squadron.value || member.squadronName === squadron.value)
    && (!orgUnit.value || member.orgUnit === orgUnit.value))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN') || a.id.localeCompare(b.id));
});
function toggle(id: string, checked: boolean) {
  if (props.disabled || props.members.find(member => member.id === id)?.selectionDisabled) return;
  const ids = new Set(props.modelValue);
  if (checked) ids.add(id); else ids.delete(id);
  emit('update:modelValue', [...ids]);
}
function selectVisible(checked: boolean) {
  if (props.disabled) return;
  const ids = new Set(props.modelValue);
  for (const member of visible.value) {
    if (member.selectionDisabled) continue;
    if (checked && member.eligible !== false) ids.add(member.id);
    else if (!checked) ids.delete(member.id);
  }
  emit('update:modelValue', [...ids]);
}
</script>

<template>
  <section class="training-member-picker" :aria-label="label || '选择参训成员'">
    <div class="picker-filters">
      <label class="field-label"><span>搜索队员</span><input v-model="search" type="search" placeholder="姓名、学号或账号" :disabled="disabled" /></label>
      <label class="field-label"><span>中队</span><select v-model="squadron" :disabled="disabled"><option value="">全部中队</option><option v-for="name in squadrons" :key="name">{{ name }}</option></select></label>
      <label class="field-label"><span>组别</span><select v-model="orgUnit" :disabled="disabled"><option value="">全部组别</option><option v-for="name in orgUnits" :key="name">{{ name }}</option></select></label>
    </div>
    <div class="picker-tools"><strong aria-live="polite">已选择 {{ modelValue.length }} 人</strong><span>显示 {{ visible.length }} 人</span><button class="text-button" type="button" :disabled="disabled" @click="selectVisible(true)">选择筛选结果</button><button class="text-button" type="button" :disabled="disabled" @click="selectVisible(false)">移除筛选结果</button></div>
    <div class="picker-list">
      <label v-for="member in visible" :key="member.id" class="picker-member" :class="{ selected: selected.has(member.id), unavailable: member.eligible === false || member.selectionDisabled, conflict: member.selectionConflict && selected.has(member.id) }">
        <input type="checkbox" :checked="selected.has(member.id)" :disabled="disabled || member.selectionDisabled || (member.eligible === false && !selected.has(member.id))" @change="toggle(member.id, ($event.target as HTMLInputElement).checked)" />
        <span><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }} · {{ labels[member.memberType] || member.memberType }} · {{ member.squadronName || member.orgUnit || '未分组' }}</small><small v-if="member.selectionNote" class="selection-note">{{ member.selectionNote }}</small><small v-if="member.eligible === false">当前不可新增；已有小组中的此成员可移除</small></span>
      </label>
      <p v-if="!visible.length" class="muted">没有符合条件的队员。</p>
    </div>
  </section>
</template>

<style scoped>
.picker-filters { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 12px; }
.picker-filters .field-label { margin: 0; min-width: 0; }
.picker-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 14px 0; font-size: 13px; }
.picker-tools span { color: var(--muted); }
.picker-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; max-height: 300px; overflow-y: auto; padding: 2px; }
.picker-member { display: flex; align-items: flex-start; gap: 10px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; cursor: pointer; }
.picker-member.selected { background: var(--paper); border-color: var(--ink); }
.picker-member input { width: 16px; height: 16px; flex: 0 0 auto; margin-top: 3px; accent-color: var(--ink); }
.picker-member span { min-width: 0; }
.picker-member small { display: block; color: var(--muted); line-height: 1.6; overflow-wrap: anywhere; }
.picker-member.unavailable { opacity: .7; }
.picker-member.conflict { border-color: var(--red-700); }.picker-member .selection-note { margin-top: 4px; }.picker-member.conflict .selection-note { color: var(--red-700); }
@media (max-width: 650px) { .picker-filters { grid-template-columns: 1fr 1fr; } .picker-filters .field-label:first-child { grid-column: 1 / -1; } .picker-list { grid-template-columns: 1fr; } }
</style>
