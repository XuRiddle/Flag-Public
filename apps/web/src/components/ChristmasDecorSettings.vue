<script setup lang="ts">
import { watch } from 'vue';
import { IconChristmasTree, IconLayoutBottombar, IconLayoutNavbar, IconSnowman, IconSparkles } from '@tabler/icons-vue';
import DeveloperSettingSwitch from './DeveloperSettingSwitch.vue';
import DeveloperSettingsPanel from './DeveloperSettingsPanel.vue';
import { CHRISTMAS_DECOR_RANGES, DEFAULT_CHRISTMAS_DECOR, parseChristmasDecor, publishChristmasDecor } from '../christmas-decor';
import { useDeveloperSettings } from '../use-developer-settings';
import { winterSnowmen } from '../winter-snowmen';

const emit = defineEmits<{ draftChange: [changed: boolean] }>();
const { canManage, settings, draft, busy, needsReload, error, notice, changed, canSave, load, save, discard } = useDeveloperSettings({
  endpoint: '/developer/christmas-decor',
  name: '节日装饰',
  defaults: DEFAULT_CHRISTMAS_DECOR,
  parse: parseChristmasDecor,
  publish: publishChristmasDecor,
  savedMessage: '节日装饰已保存。已打开的页面会自动同步。',
});
watch(changed, value => emit('draftChange', value));

const themes = [
  { key: 'dawn-formation', label: '晨曦方阵' },
  { key: 'crimson-documentary', label: '赤旗纪实' },
] as const;
const switches = [
  { key: 'headerEnabled', label: '圣诞页眉', description: '松枝、彩铃与圣诞灯串', icon: IconLayoutNavbar },
  { key: 'footerEnabled', label: '圣诞页脚', description: '雪人、圣诞老人和雪橇', icon: IconLayoutBottombar },
  { key: 'overlayEnabled', label: '圣诞浮屏', description: '轻雪与暖色微光', icon: IconChristmasTree },
  { key: 'lightsEnabled', label: '灯光与微光', description: '用于已开启的圣诞装饰', icon: IconSparkles },
] as const;
const sliders = [
  { key: 'trimScale', label: '页眉页脚装饰大小' },
  { key: 'density', label: '圣诞浮屏密度' },
  { key: 'speed', label: '圣诞浮屏速度' },
] as const;
</script>

<template>
  <DeveloperSettingsPanel v-if="canManage" id="christmas-decor-settings" title="节日装饰"
    description="雪人、圣诞页眉、页脚和浮屏均可单独控制，保存后应用到全站。"
    :loaded="!!settings" :busy="busy" :changed="changed" :can-save="canSave" :needs-reload="needsReload"
    :error="error" :notice="notice" @reload="load" @save="save" @discard="discard">
    <section class="settings-group">
      <h4>冬季点缀</h4>
      <DeveloperSettingSwitch v-model="draft.snowmenEnabled" label="模块雪人" :disabled="settings?.snowmenEnabled === undefined"
        :description="settings?.snowmenEnabled === undefined ? '当前服务版本尚未提供模块雪人。' : '在主页、消息待办和训练与任务排期的部分卡片上沿随机摆放。'">
        <template #icon><IconSnowman :size="20" /></template>
      </DeveloperSettingSwitch>
      <div class="snowman-previews">
        <figure v-for="theme in themes" :key="theme.key" :data-snowman-theme="theme.key">
          <div class="snowman-preview-art">
            <img v-for="src in winterSnowmen[theme.key]" :key="src" :src="src" alt="" decoding="async" />
          </div>
          <figcaption>{{ theme.label }}</figcaption>
        </figure>
      </div>
    </section>

    <section class="settings-group">
      <h4>圣诞装饰</h4>
      <div class="decor-switches">
        <DeveloperSettingSwitch v-for="item in switches" :key="item.key" v-model="draft[item.key]"
          :label="item.label" :description="item.description">
          <template #icon><component :is="item.icon" :size="20" /></template>
        </DeveloperSettingSwitch>
      </div>
      <div class="settings-range-grid decor-ranges">
        <label v-for="item in sliders" :key="item.key" class="settings-range" :for="`christmas-${item.key}`">
          <span>{{ item.label }}</span><output :for="`christmas-${item.key}`">{{ draft[item.key] }}%</output>
          <input :id="`christmas-${item.key}`" v-model.number="draft[item.key]" type="range" :aria-label="item.label"
            :min="CHRISTMAS_DECOR_RANGES[item.key][0]" :max="CHRISTMAS_DECOR_RANGES[item.key][1]" />
        </label>
      </div>
    </section>
  </DeveloperSettingsPanel>
</template>

<style scoped>
.snowman-previews { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
.snowman-previews figure { margin: 0; overflow: hidden; border: 1px solid var(--line); border-radius: 10px; text-align: center; }
.snowman-preview-art { display: flex; justify-content: center; align-items: flex-end; gap: clamp(8px, 2vw, 26px); padding: 9px 8px; background: #f0e4dc; }
[data-snowman-theme='dawn-formation'] .snowman-preview-art { background: #e4edf5; }
html[data-color-mode='dark'] .snowman-preview-art { background: #38252a; }
html[data-color-mode='dark'] [data-snowman-theme='dawn-formation'] .snowman-preview-art { background: #192d42; }
.snowman-preview-art img { display: block; width: min(40%, 92px); height: clamp(52px, 7vw, 86px); object-fit: contain; object-position: center bottom; }
.snowman-previews figcaption { padding: 6px 8px; color: var(--ink); font-size: 12px; line-height: 1.5; }
.decor-switches { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; }
.decor-ranges { margin-top: 14px; }
@media (max-width: 700px) { .decor-switches { grid-template-columns: minmax(0, 1fr); } }
</style>
