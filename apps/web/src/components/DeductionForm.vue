<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import ScoreInput from './ScoreInput.vue';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../api';
const props = defineProps<{ initialUserId?: string }>();
const emit = defineEmits<{ close: []; saved: [userId:string,message:string] }>();
interface Target {
  id: string; displayName: string; username: string; college: string | null;
  presets: Record<string, number>; signedPresets?: Record<string, number>;
}
const targets = ref<Target[]>([]);
const reasons = ref<{value:string;label:string}[]>([]);
const semester = ref<{startsOn:string;endsOn:string}|null>(null);
const policyVersion = ref('');
const busy = ref(false);
const loading = ref(true);
const error = ref('');
function submissionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((n) => n.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
const form = reactive({ userId:'',reason:'TRAINING_LATE',occurredOn:new Date().toLocaleDateString('sv-SE'),description:'',points:null as number|null,submissionId:submissionId() });
const target = computed(() => targets.value.find((t) => t.id === form.userId));
const preset = computed(() => target.value?.signedPresets?.[form.reason] ?? -(target.value?.presets[form.reason] ?? 0));
const canSubmit = computed(() => !busy.value && !!target.value && (form.reason === 'OTHER'
  ? form.points !== null && form.points < 0 && form.points >= -1000
  : preset.value !== 0));
async function load() {
  try {
    const result = await api<{targets:Target[];reasons:typeof reasons.value;semester:NonNullable<typeof semester.value>;policyVersion:string}>('/scoring/deduction-options');
    targets.value = result.targets; reasons.value = result.reasons; semester.value = result.semester;
    policyVersion.value = result.policyVersion;
    form.userId = targets.value.some((t) => t.id === props.initialUserId) ? props.initialUserId! : targets.value[0]?.id ?? '';
    form.occurredOn = form.occurredOn < result.semester.startsOn ? result.semester.startsOn : form.occurredOn > result.semester.endsOn ? result.semester.endsOn : form.occurredOn;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '计分选项读取失败'; }
  finally { loading.value = false; }
}
async function submit() {
  if (!canSubmit.value) return;
  busy.value = true; error.value = '';
  try {
    const body = {
      userId: form.userId, reason: form.reason, occurredOn: form.occurredOn, description: form.description,
      submissionId: form.submissionId, expectedVersion: policyVersion.value,
      // The existing discretionary deduction API accepts a positive magnitude only.
      ...(form.reason === 'OTHER' ? { points: -form.points! } : {}),
    };
    const result = await api<{message:string}>('/scoring/deductions',{method:'POST',body:JSON.stringify(body)});
    emit('saved',form.userId,result.message);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '计分登记失败'; }
  finally { busy.value = false; }
}
onMounted(load);
</script>
<template>
  <div class="modal-backdrop" @click.self="!busy && emit('close')">
    <form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="deduction-title" @submit.prevent="submit">
      <div class="modal-heading">
        <h3 id="deduction-title">登记预设计分</h3>
        <button type="button" aria-label="关闭登记预设计分" :disabled="busy" @click="emit('close')">×</button>
      </div>
      <div v-if="error" class="alert error" role="alert">{{ error }}</div>
      <p v-if="loading" role="status">正在读取计分名单…</p>
      <template v-else-if="targets.length">
        <label class="field-label">
          <span>队员</span>
          <select v-model="form.userId" required :disabled="busy">
            <option v-for="member in targets" :key="member.id" :value="member.id">
              {{ member.displayName }} · {{ member.username }}{{ member.college ? ' · ' + member.college : '' }}
            </option>
          </select>
        </label>
        <div class="form-columns">
          <label class="field-label">
            <span>计分事项</span>
            <select v-model="form.reason" :disabled="busy">
              <option v-for="reason in reasons" :key="reason.value" :value="reason.value">{{ reason.label }}</option>
            </select>
          </label>
          <label class="field-label">
            <span>发生日期</span>
            <ChineseDateInput v-model="form.occurredOn" type="date" :min="semester?.startsOn" :max="semester?.endsOn" required :disabled="busy" />
          </label>
        </div>
        <div v-if="form.reason === 'OTHER'" class="field-label">
          <span>分值（其他事项仅可填负数）</span>
          <ScoreInput v-model="form.points" :min="-1000" :max="0" label="其他事项分值" :disabled="busy" />
        </div>
        <p v-else class="form-note" role="status">
          <template v-if="preset">本次计分 <strong :class="preset > 0 ? 'positive' : 'negative'">{{ preset > 0 ? '+' : '' }}{{ preset }} 分</strong></template>
          <template v-else>此项为 0 分，无需登记。</template>
        </p>
        <label class="field-label">
          <span>{{ form.reason === 'OTHER' ? '具体扣分理由（必填）' : '补充说明（选填）' }}</span>
          <textarea v-model="form.description" rows="3" maxlength="200" :required="form.reason === 'OTHER'" :disabled="busy"></textarea>
        </label>
        <p class="muted deduction-note">同日同一事项已有记录时，请核对原记录。登记错误须由主席团撤销。</p>
        <div class="modal-actions">
          <button type="button" class="secondary-button" :disabled="busy" @click="emit('close')">取消</button>
          <button type="submit" class="primary-button" :disabled="!canSubmit">
            {{ busy ? '登记中…' : '确认计分' }}
          </button>
        </div>
      </template>
      <p v-else-if="!error">当前管理范围内暂无可计分的队员。</p>
    </form>
  </div>
</template>

<style scoped>
.deduction-note { font-size: 13px; line-height: 1.6; }
</style>
