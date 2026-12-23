<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from 'vue';
import { IconCheck, IconChevronDown, IconClock, IconDeviceDesktop, IconMoon, IconSun, IconX } from '@tabler/icons-vue';
import { appearance, requestUiColorModeLocation, session, updateAppearancePreference } from '../api';
import { formatSolarAppearance } from '../color-mode';
import type { UiColorMode } from '../types';

const props = defineProps<{ showDetails?: boolean; compactOnMobile?: boolean }>();
const modes = [
  { value: 'light', label: '白昼', icon: IconSun },
  { value: 'dark', label: '黑夜', icon: IconMoon },
  { value: 'auto', label: '自动', icon: IconClock },
  { value: 'system', label: '跟随系统', icon: IconDeviceDesktop },
] as const;
const inputName = useId();
const sheet = ref<HTMLDialogElement | null>(null);
const compactQuery = props.compactOnMobile ? window.matchMedia('(max-width: 900px), (max-height: 540px) and (pointer: coarse)') : null;
const compact = ref(compactQuery?.matches ?? false);
const error = ref('');
const selectedIndex = computed(() => modes.findIndex((mode) => mode.value === appearance.colorModePreference));
const selectedMode = computed(() => modes[selectedIndex.value]);
const disabled = computed(() => appearance.saving || !!session.user?.mustChangePassword);
const detail = computed(() => appearance.solarAppearance ? formatSolarAppearance(appearance.solarAppearance) : '');

function updateLayout(event: MediaQueryListEvent) {
  sheet.value?.close();
  compact.value = event.matches;
}
compactQuery?.addEventListener('change', updateLayout);
onBeforeUnmount(() => {
  compactQuery?.removeEventListener('change', updateLayout);
  sheet.value?.close();
});

function openSheet() {
  if (disabled.value || !sheet.value) return;
  error.value = '';
  sheet.value.showModal();
  sheet.value.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
}

async function setMode(mode: UiColorMode) {
  if (disabled.value) return;
  if (appearance.colorModePreference === mode) {
    sheet.value?.close();
    return;
  }
  error.value = '';
  try {
    await updateAppearancePreference({ uiColorMode: mode });
    sheet.value?.close();
    if (mode === 'auto') requestUiColorModeLocation();
  }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '日夜模式保存失败'; }
}
</script>

<template>
  <div class="color-mode-control">
    <template v-if="compact">
      <button class="mode-trigger" type="button" aria-haspopup="dialog" :aria-controls="inputName"
        :aria-label="`日夜模式，当前${selectedMode.label}`" :disabled="disabled" @click="openSheet">
        <component :is="selectedMode.icon" :size="20" :stroke-width="1.8" aria-hidden="true" />
        <span>{{ selectedMode.label }}</span>
        <IconChevronDown :size="14" aria-hidden="true" />
      </button>
      <Teleport to="body">
        <dialog ref="sheet" :id="inputName" class="mode-sheet" :aria-labelledby="`${inputName}-title`" :aria-busy="appearance.saving"
          @click.self="sheet?.close()" @close="error = ''">
          <div class="mode-sheet-content">
            <header>
              <h2 :id="`${inputName}-title`">日夜模式</h2>
              <button class="mode-close" type="button" aria-label="关闭日夜模式" @click="sheet?.close()">
                <IconX :size="20" aria-hidden="true" />
              </button>
            </header>
            <button v-for="mode in modes" :key="mode.value" type="button" class="mode-choice"
              :aria-pressed="mode.value === appearance.colorModePreference" :disabled="disabled" @click="setMode(mode.value)">
              <component :is="mode.icon" :size="21" :stroke-width="1.8" aria-hidden="true" />
              <span>{{ mode.label }}<small v-if="mode.value === 'auto'">{{ detail || '按日出、日落切换' }}</small></span>
              <IconCheck v-if="mode.value === appearance.colorModePreference" :size="19" :stroke-width="2.4" aria-hidden="true" />
            </button>
            <p v-if="error" class="mode-sheet-error" role="alert">{{ error }}</p>
          </div>
        </dialog>
      </Teleport>
    </template>
    <div v-else class="color-mode-switch" role="radiogroup" aria-label="日夜模式" :class="{ 'is-disabled': disabled }"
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
    <span v-if="error && !sheet?.open" class="color-mode-error" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.mode-trigger, .mode-choice, .mode-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  border: 0;
  background: transparent;
  color: var(--ink);
}
.mode-trigger {
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}
.mode-trigger svg:first-child { color: var(--accent-text); }
.mode-trigger svg:last-child { color: var(--muted); }
.mode-trigger:disabled, .mode-choice:disabled { opacity: .6; cursor: not-allowed; }
.mode-trigger:active, .mode-choice:active, .mode-close:active { background: var(--surface-raised); }
:global(html:has(.mode-sheet[open])) { overflow: hidden; }
.mode-sheet {
  position: fixed;
  inset: auto 0 0;
  margin: 0 auto;
  width: min(100%, 480px);
  max-width: 100%;
  max-height: calc(100dvh - 16px);
  padding: 0;
  border: 0;
  border-radius: 22px 22px 0 0;
  background: var(--surface);
  color: var(--ink);
  overscroll-behavior: contain;
}
.mode-sheet::backdrop { background: rgb(6 18 33 / .38); }
.mode-sheet-content { padding: 12px 16px calc(16px + env(safe-area-inset-bottom, 0px)); }
.mode-sheet header { display: flex; align-items: center; justify-content: space-between; margin: 0 0 8px 12px; }
.mode-sheet h2 { margin: 0; font-size: 18px; line-height: 1.4; }
.mode-close { width: 44px; border-radius: 50%; color: var(--muted); }
.mode-choice {
  display: flex;
  width: 100%;
  min-height: 54px;
  justify-content: flex-start;
  gap: 14px;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 16px;
  text-align: left;
}
.mode-choice span { flex: 1; line-height: 1.5; }
.mode-choice small { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; font-weight: 400; }
.mode-choice[aria-pressed="true"] { background: var(--action-tint); color: var(--accent-text); font-weight: 600; }
.mode-sheet-error { margin: 8px 12px 0; color: var(--danger-copy, var(--red-700)); font-size: 14px; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: no-preference) {
  .mode-sheet[open] { animation: reveal-modes .18s ease-out; }
  @keyframes reveal-modes { from { transform: translateY(18px); opacity: 0; } }
}
</style>
