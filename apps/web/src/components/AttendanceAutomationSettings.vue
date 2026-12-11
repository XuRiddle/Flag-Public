<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';

interface Settings { closeAfterHours: number; sealAfterHours: number; revision: number }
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

function useSettings(result: Settings) {
  settings.value = result;
  closeHours.value = result.closeAfterHours;
  sealHours.value = result.sealAfterHours;
}

function duration(hours: number | '') {
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 24) return '';
  const remainder = hours % 24;
  return `${Math.floor(hours / 24)} 天${remainder ? ` ${remainder} 小时` : ''}`;
}

async function load() {
  if (loading.value || saving.value) return;
  loading.value = true;
  error.value = '';
  notice.value = '';
  try { useSettings(await api<Settings>('/attendance/automation-settings')); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '读取考勤自动处理设置失败'; }
  finally { loading.value = false; }
}

async function save() {
  if (!settings.value || !changed.value || loading.value || saving.value) return;
  error.value = '';
  notice.value = '';
  const values = [closeHours.value, sealHours.value];
  if (values.some((value) => typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > maxHours)) {
    error.value = '两项等待时间都需要填写非负整数小时';
    return;
  }
  saving.value = true;
  try {
    const result = await api<Settings & { message: string }>('/attendance/automation-settings', {
      method: 'PATCH',
      body: JSON.stringify({ closeAfterHours: closeHours.value, sealAfterHours: sealHours.value, expectedRevision: settings.value.revision }),
    });
    useSettings(result);
    notice.value = result.message;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '保存考勤自动处理设置失败'; }
  finally { saving.value = false; }
}

onMounted(load);
</script>

<template>
  <section class="panel attendance-automation-settings" aria-labelledby="attendance-automation-title">
    <div class="panel-heading">
      <div><h3 id="attendance-automation-title">考勤自动处理</h3><p class="muted">设置训练场次自动关闭和自动封账前的等待时间。</p></div>
      <button type="button" class="text-button" :disabled="loading || saving" @click="load">重新读取</button>
    </div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <p v-if="loading && !settings" class="muted" role="status">正在读取考勤自动处理设置…</p>
    <form v-if="settings" @submit.prevent="save">
      <fieldset class="observer-fieldset" :disabled="loading || saving">
        <div class="form-columns">
          <label class="field-label">
            <span>自动关闭等待时间（小时）</span>
            <input v-model.number="closeHours" type="number" inputmode="numeric" min="0" :max="maxHours" step="1" required
              aria-describedby="auto-close-hint" />
            <small id="auto-close-hint">从训练日期当天 24:00 算起。<template v-if="duration(closeHours)">当前填写 {{ duration(closeHours) }}。</template></small>
          </label>
          <label class="field-label">
            <span>自动封账等待时间（小时）</span>
            <input v-model.number="sealHours" type="number" inputmode="numeric" min="0" :max="maxHours" step="1" required
              aria-describedby="auto-seal-hint" />
            <small id="auto-seal-hint">从场次实际关闭时算起。<template v-if="duration(sealHours)">当前填写 {{ duration(sealHours) }}。</template></small>
          </label>
        </div>
        <p class="form-note">填写 0 表示无需额外等待。自动封账须等训练日结束，并处理完待审批请假或销假。缩短等待时间后，已到期场次会在下一次检查时处理。</p>
        <button class="primary-button" type="submit" :disabled="!changed">{{ saving ? '保存中…' : '保存自动处理时间' }}</button>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.attendance-automation-settings { margin-bottom: 24px; }
.panel-heading p { margin: 8px 0 0; font-size: 13px; }
.field-label small { color: var(--muted); font-weight: 400; line-height: 1.6; }
</style>
