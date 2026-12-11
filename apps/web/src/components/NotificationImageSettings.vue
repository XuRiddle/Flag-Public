<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, isObserver } from '../api';
import type { NotificationImageSettings } from '../notifications';

const settings = ref<NotificationImageSettings | null>(null);
const maxImageMiB = ref<number | ''>('');
const maxTotalMiB = ref<number | ''>('');
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const changed = computed(() => settings.value
  && (maxImageMiB.value !== settings.value.maxImageMiB || maxTotalMiB.value !== settings.value.maxTotalMiB));

function applySettings(result: NotificationImageSettings) {
  settings.value = result;
  maxImageMiB.value = result.maxImageMiB;
  maxTotalMiB.value = result.maxTotalMiB;
}

async function load() {
  loading.value = true;
  error.value = '';
  notice.value = '';
  try {
    applySettings(await api<NotificationImageSettings>('/notifications/image-settings'));
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '读取邮件图片限制失败。';
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!settings.value || loading.value || saving.value || isObserver.value || !changed.value) return;
  error.value = '';
  notice.value = '';
  const single = maxImageMiB.value;
  const total = maxTotalMiB.value;
  const maximum = settings.value.maxConfigurableMiB;
  if (typeof single !== 'number' || typeof total !== 'number'
    || !Number.isInteger(single) || !Number.isInteger(total) || single < 1 || total < 1 || single > maximum || total > maximum) {
    error.value = `请输入 1 至 ${maximum} 之间的整数。`;
    return;
  }
  if (single > total) {
    error.value = '单张图片上限不能超过每封邮件的图片总上限。';
    return;
  }

  saving.value = true;
  try {
    const result = await api<NotificationImageSettings & { message: string }>('/notifications/image-settings', {
      method: 'PATCH',
      body: JSON.stringify({ maxImageMiB: single, maxTotalMiB: total, expectedRevision: settings.value.revision }),
    });
    applySettings(result);
    notice.value = result.message;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '保存邮件图片限制失败。';
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section id="mail-image-settings" class="panel mail-image-settings" aria-labelledby="mail-image-settings-title">
    <div class="panel-heading">
      <div>
        <h3 id="mail-image-settings-title">邮件图片限制</h3>
        <p class="muted">设置适用于全站新提交的邮件。</p>
      </div>
      <button class="text-button" type="button" :disabled="loading || saving" @click="load">重新读取</button>
    </div>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <p v-if="loading && !settings" class="muted" role="status">正在读取邮件图片限制…</p>
    <form v-if="settings" @submit.prevent="save">
      <fieldset class="observer-fieldset" :disabled="isObserver || loading || saving">
        <div class="form-columns">
          <label class="field-label">
            <span>单张图片上限（MiB）</span>
            <input v-model.number="maxImageMiB" type="number" inputmode="numeric" min="1" :max="settings.maxConfigurableMiB"
              step="1" required aria-describedby="mail-image-settings-hint" />
          </label>
          <label class="field-label">
            <span>每封邮件的图片总上限（MiB）</span>
            <input v-model.number="maxTotalMiB" type="number" inputmode="numeric" min="1" :max="settings.maxConfigurableMiB"
              step="1" required aria-describedby="mail-image-settings-hint" />
          </label>
        </div>
        <p id="mail-image-settings-hint" class="muted">
          可填写 1 至 {{ settings.maxConfigurableMiB }} 的整数，单张上限须小于或等于每封总上限。发件和收件邮箱还可能限制整封邮件的大小。
        </p>
        <button v-if="!isObserver" class="primary-button" type="submit" :disabled="!changed">
          {{ saving ? '保存中…' : '保存邮件图片限制' }}
        </button>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.mail-image-settings { margin-bottom: 24px; scroll-margin-top: 24px; }
.panel-heading p { margin: 8px 0 0; font-size: 13px; }
#mail-image-settings-hint { margin: 0 0 16px; font-size: 13px; line-height: 1.7; }
</style>
