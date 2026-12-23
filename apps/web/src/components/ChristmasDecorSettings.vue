<script setup lang="ts">
import { computed, watch } from 'vue';
import { IconChristmasTree, IconFlower, IconLayoutBottombar, IconLayoutNavbar, IconPaw, IconSnowman, IconSparkles } from '@tabler/icons-vue';
import DeveloperSettingSwitch from './DeveloperSettingSwitch.vue';
import DeveloperSettingsPanel from './DeveloperSettingsPanel.vue';
import { CHRISTMAS_DECOR_RANGES, DEFAULT_DECOR_PROFILES, parseDecorProfiles, publishDecorProfiles } from '../christmas-decor';
import { useDeveloperSettings } from '../use-developer-settings';
import { winterSnowmen } from '../winter-snowmen';
import { festivalArt, springMascots } from '../festival-art';

const emit = defineEmits<{ draftChange: [changed: boolean] }>();
const { canManage, settings, draft, busy, needsReload, error, notice, changed, canSave, load, save, discard } = useDeveloperSettings({
  endpoint: '/developer/christmas-decor/profiles',
  name: '节日装饰',
  defaults: DEFAULT_DECOR_PROFILES,
  parse: parseDecorProfiles,
  publish: publishDecorProfiles,
  savedMessage: '两个节日的设置均已保存，所选主题已全站生效。',
});
watch(changed, value => emit('draftChange', value));

const themes = [
  { key: 'dawn-formation', label: '晨曦方阵' },
  { key: 'crimson-documentary', label: '赤旗纪实' },
] as const;
const spring = computed(() => draft.value.festival === 'spring-festival');
const profile = computed(() => draft.value.profiles[draft.value.festival]);
const switches = computed(() => [
  { key: 'headerEnabled', label: spring.value ? '春节页眉' : '圣诞页眉',
    description: spring.value ? '红灯笼、梅枝与中国结' : '松枝、彩铃与圣诞灯串', icon: IconLayoutNavbar },
  { key: 'footerEnabled', label: spring.value ? '春节页脚' : '圣诞页脚',
    description: spring.value ? '双狮拜年、祥云与金元宝' : '雪人、圣诞老人和雪橇', icon: IconLayoutBottombar },
  { key: 'overlayEnabled', label: spring.value ? '春节浮屏' : '圣诞浮屏',
    description: spring.value ? '梅花与花瓣飘落，播放时暂停季节浮屏' : '轻雪与暖色微光', icon: spring.value ? IconFlower : IconChristmasTree },
  { key: 'lightsEnabled', label: '灯光与微光',
    description: spring.value ? '灯笼柔光、页脚金光与浮屏光点' : '用于已开启的圣诞装饰', icon: IconSparkles },
] as const);
const sliders = [
  { key: 'trimScale', label: '页眉页脚装饰大小' },
  { key: 'density', label: '浮屏密度' },
  { key: 'speed', label: '浮屏速度' },
] as const;
</script>

<template>
  <DeveloperSettingsPanel v-if="canManage" id="christmas-decor-settings" title="节日装饰"
    description="两个节日的开关和参数各自独立，切换时保留修改。保存时同时更新两套设置，全站只显示选中的主题。"
    :loaded="!!settings" :busy="busy" :changed="changed" :can-save="canSave" :needs-reload="needsReload"
    :error="error" :notice="notice" @reload="load" @save="save" @discard="discard">
    <section class="settings-group">
      <h4 id="decor-festival-label">节日主题</h4>
      <div class="festival-options" role="radiogroup" aria-labelledby="decor-festival-label">
        <label v-for="(art, key) in festivalArt" :key="key" class="festival-option">
          <img :src="art.header" alt="" decoding="async" />
          <span><input v-model="draft.festival" type="radio" name="decor-festival" :value="key" />{{ art.label }}</span>
          <img :src="art.footer" alt="" decoding="async" />
        </label>
      </div>
    </section>

    <section class="settings-group">
      <h4>{{ spring ? '春节装饰' : '圣诞装饰' }}</h4>
      <div class="decor-switches">
        <DeveloperSettingSwitch v-for="item in switches" :key="item.key" v-model="profile[item.key]"
          :label="item.label" :description="item.description">
          <template #icon><component :is="item.icon" :size="20" /></template>
        </DeveloperSettingSwitch>
      </div>
      <div class="settings-range-grid decor-ranges">
        <label v-for="item in sliders" :key="item.key" class="settings-range" :for="`christmas-${item.key}`">
          <span>{{ item.label }}</span><output :for="`christmas-${item.key}`">{{ profile[item.key] }}%</output>
          <input :id="`christmas-${item.key}`" v-model.number="profile[item.key]" type="range" :aria-label="item.label"
            :min="CHRISTMAS_DECOR_RANGES[item.key][0]" :max="CHRISTMAS_DECOR_RANGES[item.key][1]" />
        </label>
      </div>
    </section>

    <section class="settings-group">
      <h4>卡片点缀</h4>
      <DeveloperSettingSwitch v-model="profile.snowmenEnabled" :label="spring ? '新春吉祥物' : '模块雪人'"
        description="在主页、消息待办和训练与任务排期的卡片上沿随机摆放。极简主题下隐藏。">
        <template #icon><component :is="spring ? IconPaw : IconSnowman" :size="20" /></template>
      </DeveloperSettingSwitch>
      <div class="snowman-previews">
        <template v-if="spring">
          <figure v-for="(src, index) in springMascots" :key="src">
            <div class="snowman-preview-art"><img :src="src" alt="" decoding="async" /></div>
            <figcaption>{{ index === 0 ? '提灯兔' : '醒狮熊猫' }}</figcaption>
          </figure>
        </template>
        <template v-else>
          <figure v-for="theme in themes" :key="theme.key" :data-snowman-theme="theme.key">
            <div class="snowman-preview-art">
              <img v-for="src in winterSnowmen[theme.key]" :key="src" :src="src" alt="" decoding="async" />
            </div>
            <figcaption>{{ theme.label }}</figcaption>
          </figure>
        </template>
      </div>
    </section>
  </DeveloperSettingsPanel>
</template>

<style scoped>
.festival-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.festival-option {
  display: grid;
  grid-template-rows: clamp(25px, 5vw, 52px) auto clamp(30px, 6vw, 62px);
  justify-items: center;
  align-items: center;
  padding: 10px 6px;
  border: 1px solid var(--line);
  border-radius: 10px;
  cursor: pointer;
}
.festival-option:has(:checked) { background: var(--action-tint); border-color: var(--action-accent); }
.festival-option:has(:focus-visible) { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 2px; }
.festival-option img { display: block; width: 100%; min-width: 0; height: 100%; object-fit: contain; }
.festival-option span { display: flex; gap: 6px; align-items: center; padding: 6px 0; font-size: 14px; font-weight: 600; }
.festival-option input { margin: 0; accent-color: var(--action-accent); }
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
