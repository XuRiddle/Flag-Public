<script setup lang="ts">
import { computed } from 'vue';
import type { MemberType } from '../types';
const type = defineModel<MemberType>({ required:true });
defineProps<{ allowRetired?:boolean; disabledTypes?: readonly MemberType[] }>();
const visible = computed({ get:()=>type.value.startsWith('reserve') ? 'reserve_first' : type.value,
  set:(value:MemberType)=>{ if (!(value==='reserve_first' && type.value.startsWith('reserve'))) type.value=value; } });
</script>
<template>
  <select v-model="visible">
    <option value="reserve_first" :disabled="disabledTypes?.includes('reserve_first')">预备役{{ disabledTypes?.includes('reserve_first') ? '（未开放）' : '' }}</option><option value="formal" :disabled="disabledTypes?.includes('formal')">正式役{{ disabledTypes?.includes('formal') ? '（未开放）' : '' }}</option><option value="retained" :disabled="disabledTypes?.includes('retained')">留队{{ disabledTypes?.includes('retained') ? '（未开放）' : '' }}</option>
    <option v-if="allowRetired || type==='retired'" value="retired">已退队</option>
  </select>
</template>
