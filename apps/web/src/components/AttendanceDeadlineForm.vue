<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { IconCalendarTime, IconFlag, IconRefresh } from '@tabler/icons-vue';

const props = defineProps<{ type: 'TRAINING' | 'TASK' }>();
const task = props.type === 'TASK';
const label = task ? '任务' : '训练';
const id = task ? 'task-deadline' : 'training-deadline';
const endpoint = '/attendance/automation-settings' + (task ? '/tasks' : '');

interface Settings { closeAfterHours: number; sealAfterHours: number; revision: number }
interface SaveResult extends Settings {
  message: string;
  processing: { failed: number; interrupted: boolean };
}
const maxHours = 2_147_483_647;
const settings = ref<Settings | null>(null);
const closeHours = ref<number | ''>('');
const sealHours = ref<number | ''>('');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const changed = computed(() => settings.value
  && (closeHours.value !== settings.value.closeAfterHours || sealHours.value !== settings.value.sealAfterHours));
const totalHours = computed(() => {
  const close = closeHours.value, seal = sealHours.value;
  if (close === '' || seal === '' || !Number.isInteger(close) || !Number.isInteger(seal) || close < 0 || seal < 0) return null;
  return close + seal;
});

function useSettings(result: Settings) {
  settings.value = result;
  closeHours.value = result.closeAfterHours;
  sealHours.value = result.sealAfterHours;
}

function duration(hours: number) {
  if (hours === 0) return '立即';
  if (hours < 24) return `${hours} 小时后`;
  const rest = hours % 24;
  return `${Math.floor(hours / 24)} 天${rest ? ` ${rest} 小时` : ''}后`;
}

async function load() {
  if (loading.value || saving.value) return;
  if (changed.value && !window.confirm(`重新读取会放弃未保存的${label}时限，确定继续吗？`)) return;
  loading.value = true;
  error.value = '';
  notice.value = '';
  try { useSettings(await api<Settings>(endpoint)); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '读取考勤自动处理设置失败'; }
  finally { loading.value = false; }
}

async function save() {
  if (!settings.value || !changed.value || loading.value || saving.value) return;
  error.value = '';
  notice.value = '';
  if (totalHours.value === null) {
    error.value = '两项等待时间都需要填写非负整数小时';
    return;
  }
  if (totalHours.value > maxHours) {
    error.value = '两段等待时间合计过长，请缩短后保存';
    return;
  }
  saving.value = true;
  try {
    const result = await api<SaveResult>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify({ closeAfterHours: closeHours.value, sealAfterHours: sealHours.value, expectedRevision: settings.value.revision }),
    });
    useSettings(result);
    if (result.processing?.failed || result.processing?.interrupted) error.value = result.message;
    else notice.value = result.message;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '保存考勤自动处理设置失败'; }
  finally { saving.value = false; }
}

onMounted(load);
</script>

<template>
  <section class="panel deadline-card" :aria-labelledby="id">
    <div class="panel-heading">
      <h3 :id="id"><component :is="task ? IconFlag : IconCalendarTime" :size="21" aria-hidden="true" />{{ label }}考勤时限</h3>
      <button type="button" class="text-button" :disabled="loading || saving" @click="load">
        <IconRefresh :size="16" aria-hidden="true" />重新读取
      </button>
    </div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <p v-if="loading && !settings" class="muted" role="status">正在读取{{ label }}时限…</p>
    <form v-if="settings" @submit.prevent="save" @input="notice = ''; error = ''">
      <fieldset class="observer-fieldset" :disabled="loading || saving">
        <div class="deadline-fields">
          <label class="field-label">
            <span>自动关闭（小时）</span>
            <input v-model.number="closeHours" type="number" inputmode="numeric" min="0" :max="maxHours" step="1" required
              :aria-describedby="id + '-close'" />
            <small :id="id + '-close'">从{{ label }}日结束起算</small>
          </label>
          <label class="field-label">
            <span>自动封账（小时）</span>
            <input v-model.number="sealHours" type="number" inputmode="numeric" min="0" :max="maxHours" step="1" required
              :aria-describedby="id + '-seal'" />
            <small :id="id + '-seal'">从计划关闭时间起算</small>
          </label>
        </div>
        <div class="form-note">
          <strong aria-live="polite">
            <template v-if="totalHours !== null && totalHours <= maxHours">{{ label }}日结束 <b>{{ duration(totalHours) }}</b> 封账</template>
            <template v-else>请填写有效的等待时间</template>
          </strong>
          <span v-if="task">未登记人员按任务名单补为正常出任务，封账时按本学期规则计分。</span>
          <span v-else>未登记人员默认正常出勤，已批准的请假按训练规则登记。</span>
        </div>
        <button class="primary-button" type="submit" :disabled="!changed">{{ saving ? '正在检查已有场次…' : `保存${label}时限` }}</button>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.deadline-card { min-width: 0; display: flex; flex-direction: column; container-type: inline-size; }
h3, .text-button { display: inline-flex; align-items: center; gap: 8px; }
h3 svg, .form-note b { color: var(--red-700); }
.deadline-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.field-label { margin: 0; }
.form-note { display: grid; gap: 4px; margin: 16px 0; }
.form-note strong { color: var(--ink); }
form, .observer-fieldset { display: flex; flex: 1; flex-direction: column; }
.primary-button { margin-top: auto; align-self: start; }
@container (max-width: 350px) {
  .deadline-fields { grid-template-columns: 1fr; gap: 12px; }
  .primary-button { width: 100%; }
}
</style>
