<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../api';
const props = defineProps<{ initialUserId?: string }>();
const emit = defineEmits<{ close: []; saved: [userId:string,message:string] }>();
interface Target { id:string;displayName:string;username:string;college:string|null;presets:Record<string,number> }
const targets = ref<Target[]>([]);
const reasons = ref<{value:string;label:string}[]>([]);
const semester = ref<{startsOn:string;endsOn:string}|null>(null);
const busy = ref(false);
const loading = ref(true);
const error = ref('');
function submissionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((n) => n.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
const form = reactive({ userId:'',reason:'TRAINING_LATE',occurredOn:new Date().toLocaleDateString('sv-SE'),description:'',points:'' as number|string,submissionId:submissionId() });
const target = computed(() => targets.value.find((t) => t.id === form.userId));
const preset = computed(() => target.value?.presets[form.reason] ?? 0);
async function load() {
  try {
    const result = await api<{targets:Target[];reasons:typeof reasons.value;semester:NonNullable<typeof semester.value>}>('/scoring/deduction-options');
    targets.value = result.targets; reasons.value = result.reasons; semester.value = result.semester;
    form.userId = targets.value.some((t) => t.id === props.initialUserId) ? props.initialUserId! : targets.value[0]?.id ?? '';
    form.occurredOn = form.occurredOn < result.semester.startsOn ? result.semester.startsOn : form.occurredOn > result.semester.endsOn ? result.semester.endsOn : form.occurredOn;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '扣分选项读取失败'; }
  finally { loading.value = false; }
}
async function submit() {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    const body = {userId:form.userId,reason:form.reason,occurredOn:form.occurredOn,description:form.description,submissionId:form.submissionId,...(form.reason==='OTHER' ? {points:form.points} : {})};
    const result = await api<{message:string}>('/scoring/deductions',{method:'POST',body:JSON.stringify(body)});
    emit('saved',form.userId,result.message);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '扣分登记失败'; }
  finally { busy.value = false; }
}
onMounted(load);
</script>
<template>
  <div class="modal-backdrop" @click.self="!busy && emit('close')"><form class="modal-card" @submit.prevent="submit"><div class="modal-heading"><div><p class="eyebrow">管理范围内登记</p><h3>登记扣分</h3></div><button type="button" :disabled="busy" @click="emit('close')">×</button></div><div v-if="error" class="alert error" role="alert">{{ error }}</div><p v-if="loading">正在读取可扣分名单…</p><template v-else-if="targets.length"><label class="field-label"><span>队员</span><select v-model="form.userId" required :disabled="busy"><option v-for="member in targets" :key="member.id" :value="member.id">{{ member.displayName }} · {{ member.username }}{{ member.college ? ' · '+member.college : '' }}</option></select></label><div class="form-columns"><label class="field-label"><span>扣分原因</span><select v-model="form.reason" :disabled="busy"><option v-for="reason in reasons" :key="reason.value" :value="reason.value">{{ reason.label }}</option></select></label><label class="field-label"><span>发生日期</span><ChineseDateInput v-model="form.occurredOn" type="date" :min="semester?.startsOn" :max="semester?.endsOn" required :disabled="busy" /></label></div><label v-if="form.reason==='OTHER'" class="field-label"><span>扣除分值（正数）</span><input v-model.number="form.points" type="number" min="0.01" max="1000" step="0.01" required :disabled="busy" /></label><p v-else class="form-note">按当前制度扣除 <strong>{{ preset }} 分</strong>。{{ preset===0 ? '此项不扣分，无需登记。' : '预设分值由主席团配置。' }}</p><label class="field-label"><span>{{ form.reason==='OTHER' ? '具体扣分理由（必填）' : '补充说明（选填）' }}</span><textarea v-model="form.description" rows="3" maxlength="200" :required="form.reason==='OTHER'" :disabled="busy"></textarea></label><p class="muted deduction-note">已在考勤或请假中扣分的同日事项，请更正原记录。确有不同事项时，使用“其他”并写明原因。登记后由主席团核对流水，错误记录由主席团撤销。</p><div class="modal-actions"><button type="button" class="secondary-button" :disabled="busy" @click="emit('close')">取消</button><button class="primary-button" :disabled="busy || (form.reason!=='OTHER' && preset===0)">{{ busy ? '登记中…' : '确认扣分' }}</button></div></template><p v-else-if="!error">当前没有可扣分的下级队员。职务和分队调整后，名单会随权限更新。</p></form></div>
</template>
<style scoped>.deduction-note{font-size:13px;line-height:1.8;}</style>
