<script setup lang="ts">
import ThemeArtwork from './ThemeArtwork.vue';
import { watch } from 'vue';
import DeveloperSettingsPanel from './DeveloperSettingsPanel.vue';
import DeveloperSettingSwitch from './DeveloperSettingSwitch.vue';
import { DEFAULT_LOGIN_APPEARANCE, parseLoginAppearance } from '../login-appearance';
import { useDeveloperSettings } from '../use-developer-settings';

const emit = defineEmits<{ draftChange: [changed: boolean] }>();
const { canManage, settings, draft, busy, needsReload, error, notice, changed, canSave, load, save, discard } = useDeveloperSettings({
  endpoint: '/developer/login-appearance',
  name: '登录页外观',
  defaults: DEFAULT_LOGIN_APPEARANCE,
  parse: parseLoginAppearance,
  savedMessage: '登录页外观已保存。再次打开登录页时生效。',
});
watch(changed, value => emit('draftChange', value));

const crimsonOptions = [
  { value: 'trio-reveal', label: '渐次旗影', detail: '三道旗影依次浮现。' },
  { value: 'ribbon-orbit', label: '流动飘带', detail: '红色与暖金色的飘带轻缓移动。' },
] as const;
</script>

<template>
  <DeveloperSettingsPanel v-if="canManage" id="login-appearance-settings" title="登录页外观"
    description="选择全站登录页图案。用户再次打开登录页时应用。"
    :loaded="!!settings" :busy="busy" :changed="changed" :can-save="canSave" :needs-reload="needsReload"
    :error="error" :notice="notice" @reload="load" @save="save" @discard="discard">
    <section v-if="settings?.miniPosterMotionEnabled !== undefined" class="settings-group">
      <DeveloperSettingSwitch v-model="draft.miniPosterMotionEnabled" label="小程序首屏海报动效"
        description="开启后，赤旗纪实使用下方选中的动效。关闭时，首屏显示静态海报。" :disabled="!!busy" />
    </section>
    <section class="settings-group" aria-labelledby="crimson-appearance-heading">
      <h4 id="crimson-appearance-heading">赤旗纪实</h4>
      <div class="login-style-options" role="radiogroup" aria-labelledby="crimson-appearance-heading">
        <label v-for="item in crimsonOptions" :key="item.value" class="login-style-option">
          <ThemeArtwork class="login-style-preview" :pattern="item.value" :animate="false" />
          <span class="login-style-copy">
            <input v-model="draft.crimsonStyle" type="radio" name="crimson-login-style" :value="item.value" />
            <span><strong>{{ item.label }}</strong><small>{{ item.detail }}</small></span>
          </span>
        </label>
      </div>
    </section>
    <section class="settings-group">
      <h4>晨曦方阵</h4>
      <div class="dawn-style">
        <strong>静态晨光</strong>
        <span>当前可用图案</span>
      </div>
    </section>
  </DeveloperSettingsPanel>
</template>

<style scoped>
.login-style-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.login-style-option { display: grid; align-content: start; min-width: 0; padding: 7px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer; }
.login-style-option:hover { border-color: var(--control-border); }
.login-style-option:has(input:checked) { background: var(--action-tint); border-color: var(--action-accent); }
.login-style-option:has(input:focus-visible) { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 2px; }
.login-style-preview { position: relative; display: block; width: 100%; height: clamp(70px, 12vw, 145px); object-fit: contain; background: var(--surface-raised); border-radius: 6px; }
.login-style-copy { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 8px; padding: 9px 4px 4px; }
.login-style-copy input { width: 17px; height: 17px; margin: 2px 0 0; accent-color: var(--action-accent); }
.login-style-copy strong, .dawn-style strong { display: block; color: var(--ink); font-size: 14px; }
.login-style-copy small, .dawn-style span { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; line-height: 1.55; }
.dawn-style { display: flex; min-height: 46px; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; padding: 9px 12px; border: 1px solid var(--line); border-radius: 9px; }
.dawn-style span { margin: 0; }
</style>
