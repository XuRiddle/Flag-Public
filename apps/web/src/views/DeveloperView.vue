<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { IconConfetti, IconDeviceDesktop, IconHeartbeat, IconWind } from '@tabler/icons-vue';
import { session } from '../api';
import ServiceOverview from '../components/ServiceOverview.vue';
import { isSystemDeveloper } from '../view-access';
import LoginAppearanceSettings from '../components/LoginAppearanceSettings.vue';
import SeasonalEffectsSettings from '../components/SeasonalEffectsSettings.vue';
import ChristmasDecorSettings from '../components/ChristmasDecorSettings.vue';

const tabs = [
  { id: 'overview', label: '服务概览', icon: IconHeartbeat, component: null },
  { id: 'login-appearance', label: '登录页外观', icon: IconDeviceDesktop, component: LoginAppearanceSettings },
  { id: 'seasonal-effects', label: '季节浮屏', icon: IconWind, component: SeasonalEffectsSettings },
  { id: 'christmas-decor', label: '节日装饰', icon: IconConfetti, component: ChristmasDecorSettings },
] as const;
type TabId = typeof tabs[number]['id'];

const route = useRoute();
const router = useRouter();
const activeTab = computed<TabId>(() => tabs.find(tab => tab.id === route.query.tab)?.id ?? 'overview');
const tabList = ref<HTMLElement>();
const visited = reactive(new Set<TabId>());
const dirty = reactive<Partial<Record<TabId, boolean>>>({});

function selectTab(tab: TabId) {
  if (activeTab.value === tab) return;
  void router.replace({ query: { ...route.query, tab: tab === 'overview' ? undefined : tab } });
}

function navigateTabs(event: KeyboardEvent, tab: TabId) {
  const index = tabs.findIndex(entry => entry.id === tab);
  const last = tabs.length - 1;
  let next = index;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown': next = (index + 1) % tabs.length; break;
    case 'ArrowLeft':
    case 'ArrowUp': next = (index + last) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = last; break;
    default: return;
  }
  event.preventDefault();
  const target = tabs[next].id;
  selectTab(target);
  tabList.value?.querySelector<HTMLButtonElement>(`#developer-tab-${target}`)?.focus();
}

watch(activeTab, tab => {
  visited.add(tab);
}, { immediate: true });
</script>

<template>
  <PageHeading eyebrow="平台管理" title="开发者中心" />
  <div class="developer-page">
    <div class="page-tools">
      <div ref="tabList" class="section-tabs developer-tabs" role="tablist" aria-label="开发者设置">
        <button v-for="tab in tabs" :id="`developer-tab-${tab.id}`" :key="tab.id" role="tab" type="button"
          :aria-selected="tab.id === activeTab" :aria-controls="`developer-content-${tab.id}`"
          :aria-label="dirty[tab.id] ? `${tab.label}，有未保存的修改` : undefined"
          :tabindex="tab.id === activeTab ? 0 : -1" @click="selectTab(tab.id)" @keydown="navigateTabs($event, tab.id)">
          <component :is="tab.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />
          <span>{{ tab.label }}</span>
          <span v-if="dirty[tab.id]" class="developer-tab-unsaved" title="有未保存的修改" aria-hidden="true"></span>
        </button>
      </div>
      <span class="muted">{{ session.user?.displayName }} · {{ isSystemDeveloper(session.user) ? '平台开发者' : '职务授权' }}</span>
    </div>

    <div v-for="tab in tabs" v-show="tab.id === activeTab" :id="`developer-content-${tab.id}`" :key="tab.id"
      class="developer-content" role="tabpanel" :aria-labelledby="`developer-tab-${tab.id}`" tabindex="0">
      <ServiceOverview v-if="tab.id === 'overview' && activeTab === 'overview'" />
      <component v-else-if="tab.component && visited.has(tab.id)" :is="tab.component" @draft-change="dirty[tab.id] = $event" />
    </div>
  </div>
</template>

<style scoped>
.developer-page { display: grid; gap: 14px; min-width: 0; }

.developer-page .page-tools, .developer-tabs { margin: 0; }
.developer-tab-unsaved { flex: 0 0 6px; height: 6px; border-radius: 50%; background: var(--action-accent); }

.developer-content { min-width: 0; }
.developer-content:focus-visible { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 3px; border-radius: 12px; }
@media (max-width: 680px) {
  .developer-page .page-tools > span { display: none; }
}
</style>
