<script setup lang="ts">
import { computed } from 'vue';
import TrainingMemberPicker from './TrainingMemberPicker.vue';
import type { PublicationRosterData } from '../publication-roster';
const props = defineProps<{ roster: PublicationRosterData; modelValue: string[]; disabled?: boolean; dirty?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [ids: string[]] }>();
const members = computed(() => props.roster.members.map(member => ({ ...member,
  selectionDisabled: !member.selectable, selectionNote: member.reason, selectionConflict: member.conflict })));
</script>
<template>
  <section class="publication-roster" aria-label="本场参训名单预览">
    <div class="roster-heading"><div><h4>本场参训名单</h4><p>默认勾选发布对象中的可参训成员，也可单独增选或移除队员。</p></div><span class="status-pill">{{ roster.priorityLabel }}</span></div>
    <p class="priority-rule">同一集合时间：任务 ＞ 备赛小组训练 ＞ 普通训练。更高优先级已占用的人员自动排除；同级冲突须取消勾选或调整时间。</p>
    <div class="roster-counts" aria-live="polite"><span>本场参训 <strong>{{ modelValue.length }}</strong> 人</span><span>自动排除 <strong>{{ roster.excludedCount }}</strong> 人</span><span>转入 <strong>{{ roster.transferCount }}</strong> 人 · 迁移请假 <strong>{{ roster.transferLeaveCount }}</strong> 条</span></div>
    <p v-if="dirty" class="form-note roster-warning" role="status">名单已修改。点击“重新核对名单与排期”更新排除、转移和请假信息，再确认发布。</p>
    <p v-else-if="roster.messages.length" class="alert error" role="alert">{{ roster.messages.join('；') }}</p>
    <TrainingMemberPicker :members="members" :model-value="modelValue" :disabled="disabled" @update:model-value="emit('update:modelValue',$event)" />
    <p v-if="roster.transferLeaveCount" class="form-note">有效请假随本人转入，已批准状态及原审批记录保留；待审批请假按新场次继续流转。转入训练采用新场次请假规则，转入任务按该任务的异常分值计分，原场次不再重复计分。</p>
  </section>
</template>
<style scoped>
.publication-roster { border-top:1px solid var(--line); padding-top:20px; margin-top:20px; min-width:0; }.roster-heading { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }.roster-heading h4 { margin:0 0 6px; font-size:16px; }.roster-heading p,.priority-rule { color:var(--muted); font-size:13px; line-height:1.8; margin:0; }.priority-rule { margin:14px 0; }.roster-counts { display:flex; flex-wrap:wrap; gap:10px 22px; padding:12px 14px; margin:14px 0; background:var(--paper); border:1px solid var(--line); border-radius:8px; font-size:13px; }.roster-counts strong { color:var(--ink); }.roster-warning { color:var(--ink); border-left:3px solid var(--ink); padding-left:12px; }.roster-heading .status-pill { flex-shrink:0; }
@media(max-width:680px) { .roster-counts { gap:8px 16px; }.roster-heading { flex-wrap:wrap; } }
</style>
