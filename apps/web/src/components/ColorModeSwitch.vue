<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { IconClock, IconDeviceDesktop, IconMoon, IconSun } from '@tabler/icons-vue';
import { appearance, requestUiColorModeLocation, session, updateAppearancePreference } from '../api';
import { formatSolarAppearance } from '../color-mode';
import type { UiColorMode } from '../types';

defineProps<{ showDetails?: boolean }>();
const modes = [
  { value: 'light', label: '白昼', icon: IconSun },
  { value: 'dark', label: '黑夜', icon: IconMoon },
  { value: 'auto', label: '自动', icon: IconClock },
  { value: 'system', label: '跟随系统', icon: IconDeviceDesktop },
] as const;
const inputName = useId();
const error = ref('');
const selectedIndex = computed(() => modes.findIndex((mode) => mode.value === appearance.colorModePreference));
const disabled = computed(() => appearance.saving || !!session.user?.mustChangePassword);
const detail = computed(() => appearance.solarAppearance ? formatSolarAppearance(appearance.solarAppearance) : '');

async function setMode(mode: UiColorMode) {
  if (disabled.value || appearance.colorModePreference === mode) return;
  error.value = '';
  try {
    await updateAppearancePreference({ uiColorMode: mode });
    if (mode === 'auto') requestUiColorModeLocation();
  }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '日夜模式保存失败'; }
}
</script>

<template>
  <div class="color-mode-control">
    <div class="color-mode-switch" role="radiogroup" aria-label="日夜模式" :class="{ 'is-disabled': disabled }"
      :style="{ '--selected-mode': selectedIndex }"
      :title="disabled ? '请完成改密或等待外观保存' : undefined">
      <span class="color-mode-thumb" aria-hidden="true"></span>
      <label v-for="mode in modes" :key="mode.value" class="color-mode-option"
        :title="disabled ? undefined : mode.value === 'auto' && detail ? `${mode.label}，${detail}` : mode.label">
        <input type="radio" :name="inputName" :value="mode.value" :checked="appearance.colorModePreference === mode.value"
          :aria-label="mode.label" :disabled="disabled" @change="setMode(mode.value)" />
        <span class="color-mode-icon" aria-hidden="true"><component :is="mode.icon" :size="20" :stroke-width="1.7" /></span>
      </label>
    </div>
    <small v-if="showDetails && detail" class="color-mode-details">{{ detail }}</small>
    <span v-if="error" class="color-mode-error" role="alert">{{ error }}</span>
  </div>
</template>
