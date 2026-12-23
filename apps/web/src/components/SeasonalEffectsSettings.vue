<script setup lang="ts">
import { watch } from 'vue';
import { IconChevronDown, IconWind } from '@tabler/icons-vue';
import DeveloperSettingSwitch from './DeveloperSettingSwitch.vue';
import DeveloperSettingsPanel from './DeveloperSettingsPanel.vue';
import { DEFAULT_SEASONAL_EFFECTS, parseSeasonalEffects, publishSeasonalEffects } from '../seasonal-effects';
import { useDeveloperSettings } from '../use-developer-settings';
import { springOverlayActive } from '../christmas-decor';

const emit = defineEmits<{ draftChange: [changed: boolean] }>();
const { canManage, settings, draft, busy, needsReload, error, notice, changed, canSave, load, save, discard } = useDeveloperSettings({
  endpoint: '/developer/seasonal-effects',
  name: '季节浮屏',
  defaults: DEFAULT_SEASONAL_EFFECTS,
  parse: parseSeasonalEffects,
  publish: publishSeasonalEffects,
  savedMessage: '季节浮屏已保存。已打开的页面会自动同步。',
});
watch(changed, value => emit('draftChange', value));

const effects = [
  { value: 'snow', label: '飘雪' },
  { value: 'ginkgo', label: '银杏叶' },
  { value: 'maple', label: '枫叶' },
] as const;
const controls = [
  { key: 'density', label: '密度', min: 10, max: 100 },
  { key: 'speed', label: '飘落速度', min: 20, max: 200 },
  { key: 'size', label: '图案大小', min: 50, max: 180 },
  { key: 'opacity', label: '不透明度', min: 10, max: 100 },
  { key: 'wind', label: '风向与风力', min: -100, max: 100 },
] as const;

function controlValue(key: typeof controls[number]['key']) {
  const value = draft.value[key];
  if (key === 'wind') return value === 0 ? '无风' : `${value < 0 ? '向左' : '向右'} ${Math.abs(value)}%`;
  return `${value}%`;
}
</script>

<template>
  <DeveloperSettingsPanel v-if="canManage" id="seasonal-effects-settings" title="季节浮屏"
    description="在登录页和业务页面统一展示一种飘落特效。"
    :loaded="!!settings" :busy="busy" :changed="changed" :can-save="canSave" :needs-reload="needsReload"
    :error="error" :notice="notice" @reload="load" @save="save" @discard="discard">
    <section class="settings-group" aria-labelledby="seasonal-effect-type-heading">
      <DeveloperSettingSwitch v-model="draft.enabled" label="开启季节浮屏"
        :description="springOverlayActive ? '春节浮屏正在显示。关闭春节浮屏后，已开启的季节浮屏会自动恢复。' : '关闭后仍可调整并保存图案和参数。'">
        <template #icon><IconWind :size="20" /></template>
      </DeveloperSettingSwitch>
      <h4 id="seasonal-effect-type-heading">飘落图案</h4>
      <div class="effect-options" role="radiogroup" aria-labelledby="seasonal-effect-type-heading">
        <label v-for="effect in effects" :key="effect.value" class="effect-option">
          <svg v-if="effect.value === 'snow'" class="effect-symbol snow-symbol" viewBox="0 0 64 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M32 7v50M10.35 19.5l43.3 25M10.35 44.5l43.3-25M25 13l7 7 7-7M25 51l7-7 7 7M12 28l9-2-2-9M45 47l-2-9 9-2M12 36l9 2-2 9M45 17l-2 9 9 2" /></g></svg>
          <svg v-else-if="effect.value === 'ginkgo'" class="effect-symbol ginkgo-symbol" viewBox="0 0 64 64" aria-hidden="true"><path fill="currentColor" d="M31 49C19 50 8 41 5 27 15 12 23 11 30 20L32 29 35 19C43 11 51 15 60 27 56 42 44 49 34 49L34 58 31 58Z" /><g fill="none" stroke="#9b702a" stroke-width="1.1" opacity=".75"><path d="M32 49 12 25M32 49 20 19M32 49 27 22M33 49 39 21M33 49 48 21M33 49 56 28M32 49v-17" /></g></svg>
          <svg v-else class="effect-symbol maple-symbol" viewBox="0 0 64 64" aria-hidden="true"><path fill="currentColor" d="m32 4 5 15 8-6-1 15 13-5-4 12 8 4-17 10 1 7-11-3v8h-3v-8l-12 3 1-7L3 39l8-4-4-12 13 5-1-15 8 6Z" /><g fill="none" stroke="#a64730" stroke-width="1.2" opacity=".8"><path d="M32 54V15M32 41 23 24M32 41 43 25M32 48 14 37M32 48 51 37" /></g></svg>
          <span><input v-model="draft.effect" type="radio" name="seasonal-effect-type" :value="effect.value" />{{ effect.label }}</span>
        </label>
      </div>
    </section>

    <section class="settings-group">
      <details class="seasonal-parameters">
        <summary>浮屏参数<IconChevronDown :size="18" aria-hidden="true" /></summary>
        <div class="settings-range-grid seasonal-ranges">
          <label v-for="control in controls" :key="control.key" class="settings-range" :for="`seasonal-${control.key}`">
            <span>{{ control.label }}</span><output :for="`seasonal-${control.key}`">{{ controlValue(control.key) }}</output>
            <input :id="`seasonal-${control.key}`" v-model.number="draft[control.key]" type="range"
              :min="control.min" :max="control.max" :aria-label="control.label" :aria-valuetext="controlValue(control.key)" />
          </label>
        </div>
      </details>
      <p class="settings-group-hint">浮屏遵循设备的「减少动态效果」设置。</p>
    </section>
  </DeveloperSettingsPanel>
</template>

<style scoped>
#seasonal-effect-type-heading { margin-top: 20px; }
.effect-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.effect-option { display: grid; justify-items: center; gap: 5px; min-width: 0; padding: 10px 5px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer; }
.effect-option:hover { border-color: var(--control-border); }
.effect-option:has(input:checked) { background: var(--action-tint); border-color: var(--action-accent); }
.effect-option:has(input:focus-visible) { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 2px; }
.effect-option span { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 4px 6px; color: var(--ink); font-size: 13px; font-weight: 600; }
.effect-option input { width: 16px; height: 16px; margin: 0; accent-color: var(--action-accent); }
.effect-symbol { width: 46px; height: 46px; }
.snow-symbol { color: #709cbb; }.ginkgo-symbol { color: #d4a53f; }.maple-symbol { color: #d27945; }
.seasonal-parameters { border: 1px solid var(--line); border-radius: 10px; }
.seasonal-parameters summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px; padding: 8px 12px; cursor: pointer; font-size: 14px; font-weight: 600; }
.seasonal-parameters summary::-webkit-details-marker { display: none; }
.seasonal-parameters[open] summary svg { transform: rotate(180deg); }
.seasonal-ranges { padding: 4px 12px 12px; }
</style>
