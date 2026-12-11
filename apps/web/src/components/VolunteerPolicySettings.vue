<script setup lang="ts">
import { onActivated, ref } from 'vue';
import { api, isObserver } from '../api';
import { colleges } from '../colleges';
import { identityLabels, penaltyLabels, type VolunteerPolicy as Policy } from '../volunteer-policy';
const attendancePenaltyLabels = Object.fromEntries(Object.entries(penaltyLabels).filter(([key]) => !['WEEKDAY_LEAVE', 'WEEKEND_LEAVE'].includes(key)));
const policy = ref<Policy | null>(null);
const semester = ref<{id:string;name:string;status:string}|null>(null);
const version = ref('');
const busy = ref(false);
const loading = ref(false);
const error = ref('');
const notice = ref('');
let savedPolicy = '';
async function load() {
  if (loading.value || busy.value) return;
  loading.value = true;
  error.value = '';
  try {
    const result = await api<{config:Policy;version:string;semester:NonNullable<typeof semester.value>}>('/scoring/config');
    policy.value = result.config; version.value = result.version; semester.value = result.semester;
    savedPolicy = JSON.stringify(result.config);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '制度配置读取失败'; }
  finally { loading.value = false; }
}
function uniformColleges() {
  if (!policy.value) return;
  for (const name of colleges) policy.value.colleges[name] = { fullHours:null,multiplier:1 };
  notice.value = '已将所有书院改为跟随全队配置，保存后生效。';
}
async function save() {
  if (!policy.value || !semester.value || loading.value || busy.value || isObserver.value) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{message:string;version:string}>(`/scoring/config/${semester.value.id}`, {method:'PATCH',body:JSON.stringify({config:policy.value,expectedVersion:version.value})});
    notice.value = result.message; version.value = result.version;
    savedPolicy = JSON.stringify(policy.value);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '制度保存失败'; }
  finally { busy.value = false; }
}
onActivated(() => {
  if (!policy.value || JSON.stringify(policy.value) === savedPolicy) void load();
});
</script>

<template>
  <section id="volunteer-policy" class="panel policy-panel">
    <div class="panel-heading"><div><p class="eyebrow">志愿时长制度</p><h3>全队与书院配置</h3><p v-if="semester" class="muted">{{ semester.name }} · 主席团可修改</p></div><button type="button" class="text-button" :disabled="loading || busy" @click="load">重新读取</button></div>
    <div v-if="error" class="alert error" role="alert">{{ error }}</div><div v-if="notice" class="alert success" role="status">{{ notice }}</div>
    <p v-if="loading && !policy" class="muted" role="status">正在读取志愿时长设置…</p>
    <form v-if="policy" @submit.prevent="save">
      <fieldset :disabled="isObserver || loading || busy || semester?.status === 'CLOSED'" class="policy-fields">
        <div class="policy-grid"><label class="field-label"><span>基础满分</span><input v-model.number="policy.baseScore" type="number" min="1" max="10000" step="0.01" required /></label><label class="field-label"><span>全队满志愿时长（小时）</span><input v-model.number="policy.fullHours" type="number" min="0" max="500" step="0.01" required /></label><label class="field-label"><span>时长保留小数位</span><select v-model.number="policy.decimals"><option :value="0">整数（四舍五入）</option><option :value="1">1 位小数</option><option :value="2">2 位小数</option></select></label><label class="check-label"><input v-model="policy.capAtFullHours" type="checkbox" />发放时长不超过所在书院满时长</label></div>
        <details open><summary>各书院发放规则</summary><p class="muted">满时长留空时跟随全队。书院系数与身份系数相乘；尚未填写书院的队员使用全队满时长、书院系数 1。</p><div class="policy-table-wrap"><table><thead><tr><th>书院</th><th>满志愿时长（小时）</th><th>书院乘算系数</th></tr></thead><tbody><tr v-for="college in colleges" :key="college"><th scope="row">{{ college }}</th><td><input :value="policy.colleges[college].fullHours ?? ''" type="number" min="0" max="500" step="0.01" :placeholder="`跟随全队：${policy.fullHours}`" :aria-label="`${college}满志愿时长`" @input="policy.colleges[college].fullHours = ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value)" /></td><td><input v-model.number="policy.colleges[college].multiplier" type="number" min="0" max="10" step="0.0001" required :aria-label="`${college}乘算系数`" /></td></tr></tbody></table></div><button type="button" class="text-button" @click="uniformColleges">让所有书院跟随全队配置</button></details>
        <details><summary>身份系数与发放方式</summary><div class="policy-grid"><label v-for="(label,key) in identityLabels" :key="key" class="field-label"><span>{{ label }}系数</span><input v-model.number="policy.coefficients[key]" type="number" min="0" max="10" step="0.0001" required /></label></div><label class="check-label"><input v-model="policy.fixedHours.retained" type="checkbox" />留队按固定比例发放，不随得分变化</label><label class="check-label"><input v-model="policy.fixedHours.retired" type="checkbox" />已退队按固定比例发放，不随得分变化</label><p class="muted">预备役对外统一显示身份，系统按入队后的学期使用对应系数。</p></details>
        <details open data-tutorial="task-scoring-settings"><summary>大任务与小任务计分</summary><p class="muted">正常出任务加下方分值；迟到、早退或缺勤不加分，改为扣同样分值。不区分身份或岗位。配置用于之后新发布的任务，已发布任务保留发布时的规则，封账后正式入账。</p><div class="policy-grid"><label class="field-label"><span>大任务正常出任务加分</span><input v-model.number="policy.taskRewards.LARGE" type="number" min="0" max="1000" step="0.01" required /></label><label class="field-label"><span>小任务正常出任务加分</span><input v-model.number="policy.taskRewards.SMALL" type="number" min="0" max="1000" step="0.01" required /></label></div></details>
        <details open>
          <summary>特殊训练出勤加分</summary>
          <label class="field-label">
            <span>每场正常出勤加分（分）</span>
            <input :value="policy.specialTrainingReward ?? ''" type="number" inputmode="decimal" min="0" max="1000" step="0.01"
              placeholder="待设置" @input="policy.specialTrainingReward = ($event.target as HTMLInputElement).value === '' ? null : ($event.target as HTMLInputElement).valueAsNumber" />
          </label>
          <p class="muted">保存正数后，本学期已封账且尚未获得这项奖励的特殊训练正常出勤会立即补记。其他场次在封账时按生效分值入账，每条出勤只奖励一次。</p>
        </details>
        <details open><summary>扣分预设</summary><p class="muted">填写要扣除的正数，0 表示不扣分。以下规则用于训练、旧任务和手工扣分；新发布的大小任务使用上方任务规则。小训练、大训练及特殊训练的请假扣分可在 <RouterLink class="policy-settings-link" :to="{ name: 'settings-training-defaults' }">训练默认信息设置</RouterLink> 中修改。</p><div class="policy-table-wrap"><table><thead><tr><th>事项</th><th>预备役扣分</th><th>其他身份扣分</th></tr></thead><tbody><tr v-for="(label,key) in attendancePenaltyLabels" :key="key"><th scope="row">{{ label }}</th><td><input v-model.number="policy.penalties[key].reserve" type="number" min="0" max="1000" step="0.01" required :aria-label="`${label}预备役扣分`" /></td><td><input v-model.number="policy.penalties[key].other" type="number" min="0" max="1000" step="0.01" required :aria-label="`${label}其他身份扣分`" /></td></tr></tbody></table></div></details>
        <div class="form-note">预计时长＝所在书院满时长 ×（得分 ÷ 基础满分）× 身份系数 × 书院系数，再按上述方式取舍小数并封顶。固定比例发放的身份按其配置计算。</div>
        <div v-if="!isObserver" class="policy-save"><button class="primary-button" :disabled="busy">{{ busy ? '保存中…' : '保存志愿时长配置' }}</button><small>{{ semester?.status === 'CLOSED' ? '此学期已封账，配置已锁定' : '新建学期继承当前制度，可在启用后继续调整。' }}</small></div>
      </fieldset>
    </form>
  </section>
</template>
<style scoped>
.policy-settings-link { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
.policy-panel { padding:26px;margin-bottom:24px; }.policy-panel .panel-heading p { margin:8px 0 0;font-size:13px; }.policy-fields { border:0;padding:0;margin:0;min-width:0; }.policy-grid { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;align-items:center; }.policy-grid .field-label { margin:0; }.policy-panel details { border-top:1px solid var(--line);margin-top:24px;padding-top:20px; }.policy-panel summary { font-size:16px;font-weight:600;cursor:pointer;margin-bottom:16px; }.policy-panel details p { font-size:13px;line-height:1.8; }.policy-table-wrap { overflow-x:auto; }.policy-panel table { width:100%;border-collapse:collapse;min-width:430px; }.policy-panel th,.policy-panel td { text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);font-size:13px; }.policy-panel th { font-weight:600; }.policy-panel input[type=number],.policy-panel select { width:100%;min-height:42px;border:1px solid var(--line);border-radius:6px;padding:8px 10px;background:var(--paper);color:inherit; }.policy-panel input[type=number] { max-width:280px; }.policy-panel .check-label { margin:16px 0; }.policy-panel .form-note { margin-top:22px; }.policy-save { display:flex;align-items:center;flex-wrap:wrap;gap:18px;margin-top:22px; }.policy-save small { color:var(--muted); }@media(max-width:600px){.policy-grid{grid-template-columns:1fr;}.policy-panel{padding:18px;}}
</style>
