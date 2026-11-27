<script setup lang="ts">
import { computed, ref } from 'vue';
import { IconMoon, IconSun } from '@tabler/icons-vue';
import { appearance, session, updateAppearancePreference } from '../api';
import type { UiColorMode } from '../types';

const error = ref('');
const dark = computed(() => appearance.colorMode === 'dark');
const disabled = computed(() => appearance.saving || !!session.user?.mustChangePassword);
async function setMode(mode: UiColorMode) {
  if (disabled.value || appearance.colorMode === mode) return;
  error.value = '';
  try { await updateAppearancePreference({ uiColorMode: mode }); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '日夜模式保存失败'; }
}
</script>

<template>
  <div class="color-mode-control">
    <button class="color-mode-switch" type="button" role="switch" aria-label="暗夜模式" :aria-checked="dark" :disabled="disabled"
      :title="disabled ? '请完成改密或等待外观保存' : `切换至${dark ? '白昼' : '暗夜'}模式`"
      @click="setMode(dark ? 'light' : 'dark')" @keydown.left.prevent="setMode('light')" @keydown.right.prevent="setMode('dark')">
      <span class="color-mode-track" aria-hidden="true"><span class="color-mode-thumb"><IconMoon v-if="dark" :size="18" /><IconSun v-else :size="18" /></span></span>
    </button>
    <span v-if="error" class="color-mode-error" role="alert">{{ error }}</span>
  </div>
</template>
