<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { IconCalendarCheck, IconChristmasTree, IconCode, IconDeviceDesktop, IconHeartbeat, IconRefresh, IconShieldCheck, IconWind } from '@tabler/icons-vue';
import { api, session } from '../api';
import { formatChineseDateTime } from '../date-display';
import { canViewTrainingSchedule, isSystemDeveloper } from '../view-access';
import LoginAppearanceSettings from '../components/LoginAppearanceSettings.vue';
import SeasonalEffectsSettings from '../components/SeasonalEffectsSettings.vue';
import ChristmasDecorSettings from '../components/ChristmasDecorSettings.vue';

interface Overview {
  status: string;
  serverTime: string;
  service: string;
  migrations: { count: number; latest: string };
  semester: { name: string; status: string } | null;
  upcomingSessions: number;
  capabilityCount: number;
}
const tabs = [
  { id: 'overview', label: '服务概览', icon: IconHeartbeat, component: null },
  { id: 'login-appearance', label: '登录页外观', icon: IconDeviceDesktop, component: LoginAppearanceSettings },
  { id: 'seasonal-effects', label: '季节浮屏', icon: IconWind, component: SeasonalEffectsSettings },
  { id: 'christmas-decor', label: '节日装饰', icon: IconChristmasTree, component: ChristmasDecorSettings },
] as const;
type TabId = typeof tabs[number]['id'];

const route = useRoute();
const router = useRouter();
const activeTab = computed<TabId>(() => tabs.find(tab => tab.id === route.query.tab)?.id ?? 'overview');
const tabList = ref<HTMLElement>();
const visited = reactive(new Set<TabId>());
const dirty = reactive<Partial<Record<TabId, boolean>>>({});
const overview = ref<Overview | null>(null);
const error = ref('');
const loading = ref(false);
let pending: AbortController | undefined;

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

async function loadOverview() {
  if (loading.value) return;
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 10_000);
  pending = request;
  loading.value = true;
  error.value = '';
  try {
    overview.value = await api<Overview>('/developer/overview', { signal: request.signal, cache: 'no-store' });
  } catch (reason) {
    if (pending !== request) return;
    error.value = request.signal.aborted ? '服务信息读取超时，请重试。'
      : reason instanceof Error ? reason.message : '服务信息读取失败，请重试。';
  } finally {
    clearTimeout(timeout);
    if (pending === request) {
      pending = undefined;
      loading.value = false;
    }
  }
}

watch(activeTab, tab => {
  if (visited.has(tab)) return;
  visited.add(tab);
  if (tab === 'overview') void loadOverview();
}, { immediate: true });
onBeforeUnmount(() => {
  pending?.abort();
  pending = undefined;
});
</script>

<template>
  <div class="developer-page">
    <header class="panel developer-hero">
      <div class="developer-hero-title">
        <span class="developer-hero-icon"><IconCode :size="26" aria-hidden="true" /></span>
        <div><h2>开发者设置</h2><p>查看服务状态，管理全站外观与装饰。</p></div>
      </div>
      <div class="developer-account">
        <strong>{{ session.user?.displayName }}</strong>
        <span>{{ isSystemDeveloper(session.user) ? '平台开发者' : '职务授权' }}</span>
      </div>
    </header>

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

    <div v-for="tab in tabs" v-show="tab.id === activeTab" :id="`developer-content-${tab.id}`" :key="tab.id"
      class="developer-content" role="tabpanel" :aria-labelledby="`developer-tab-${tab.id}`" tabindex="0">
      <section v-if="tab.id === 'overview' && visited.has(tab.id)" class="panel developer-overview" aria-labelledby="developer-overview-heading">
        <div class="developer-overview-heading">
          <div><h3 id="developer-overview-heading">服务概览</h3><p v-if="overview">核对于 {{ formatChineseDateTime(overview.serverTime) }}（北京时间）</p></div>
          <button class="secondary-button" type="button" :disabled="loading" @click="loadOverview">
            <IconRefresh :size="17" aria-hidden="true" />{{ loading ? '正在刷新…' : '刷新信息' }}
          </button>
        </div>
        <p v-if="error" class="alert error" role="alert">{{ error }}</p>
        <p v-if="loading && !overview" class="developer-loading" role="status">正在读取服务信息…</p>
        <div v-if="overview" class="developer-overview-grid">
          <article>
            <h4><IconHeartbeat aria-hidden="true" />服务状态</h4>
            <dl><div><dt>API 与数据库</dt><dd>{{ overview.status === 'ok' ? '连接正常' : '状态待核对' }}</dd></div><div><dt>服务</dt><dd>{{ overview.service }}</dd></div></dl>
          </article>
          <article>
            <h4><IconShieldCheck aria-hidden="true" />权限与版本</h4>
            <dl><div><dt>当前队务能力</dt><dd>{{ overview.capabilityCount }} 项</dd></div><div><dt>数据库迁移</dt><dd>{{ overview.migrations.count }} 项 · {{ overview.migrations.latest }}</dd></div></dl>
          </article>
          <article>
            <h4><IconCalendarCheck aria-hidden="true" />当前队务</h4>
            <dl><div><dt>活动学期</dt><dd>{{ overview.semester?.name || '暂无活动学期' }}</dd></div><div><dt>未来训练与任务</dt><dd>{{ overview.upcomingSessions }} 场</dd></div></dl>
            <RouterLink v-if="canViewTrainingSchedule(session.user)" class="secondary-button" to="/training-schedule">查看成员排期</RouterLink>
          </article>
        </div>
      </section>
      <component v-else-if="tab.component && visited.has(tab.id)" :is="tab.component" @draft-change="dirty[tab.id] = $event" />
    </div>
  </div>
</template>

<style scoped>
.developer-page { display: grid; gap: 14px; min-width: 0; }
.developer-hero { display: flex; align-items: center; justify-content: space-between; gap: 14px; min-width: 0; padding: 18px clamp(16px, 2.6vw, 28px); color: var(--ink); }
.developer-hero-title { display: flex; min-width: 0; align-items: center; gap: 14px; }
.developer-hero-icon { display: grid; place-items: center; flex: 0 0 48px; height: 48px; border: 1px solid var(--line); border-radius: 12px; background: var(--action-tint); color: var(--ink); }
.developer-hero h2 { margin: 0; font-size: clamp(20px, 2.6vw, 27px); line-height: 1.3; }
.developer-hero p, .developer-overview-heading p { margin: 5px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
.developer-account { min-width: 0; padding-inline-start: 16px; border-inline-start: 1px solid var(--line); text-align: end; overflow-wrap: anywhere; }
.developer-account strong, .developer-account span { display: block; }
.developer-account strong { font-size: 14px; }
.developer-account span { margin-top: 4px; color: var(--muted); font-size: 12px; }

.developer-tabs { margin: 0; }
.developer-tab-unsaved { flex: 0 0 6px; height: 6px; border-radius: 50%; background: var(--action-accent); }

.developer-content { min-width: 0; }
.developer-content:focus-visible { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 3px; border-radius: 12px; }
.developer-overview { padding: clamp(16px, 2.6vw, 28px); color: var(--ink); }
.developer-overview-heading { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.developer-overview h3 { margin: 0; font-size: clamp(18px, 2vw, 22px); line-height: 1.35; }
.developer-overview-heading .secondary-button { min-height: 44px; }
.developer-loading { padding: 16px 0; color: var(--muted); font-size: 13px; }
.developer-overview-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(214px, 100%), 1fr)); gap: 12px; margin-top: 16px; }
.developer-overview-grid article { min-width: 0; padding: 14px; border: 1px solid var(--line); border-radius: 10px; }
.developer-overview-grid h4 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; }
.developer-overview-grid h4 svg { width: 20px; height: 20px; color: var(--action-accent); }
.developer-overview-grid dl { display: grid; gap: 12px; margin: 14px 0 0; }.developer-overview-grid dt { color: var(--muted); font-size: 12px; }
.developer-overview-grid dd { margin: 4px 0 0; overflow-wrap: anywhere; font-size: 14px; line-height: 1.5; }
.developer-overview-grid .secondary-button { min-height: 44px; margin-top: 12px; }

@media (max-width: 680px) {
  .developer-hero { flex-wrap: wrap; }
  .developer-account { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; padding-inline-start: 0; border: 0; text-align: start; }
}
</style>
