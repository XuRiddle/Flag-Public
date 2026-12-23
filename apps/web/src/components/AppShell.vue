<script setup lang="ts">
import { attendanceWorkspaceCapabilities, canUseDeveloperCapability, canViewTrainingSchedule, isSystemDeveloper, visitorPaths, type DeveloperCapability } from '../view-access';
import { accessibleTeamManagementPages, teamManagementPath } from '../team-management-navigation';
import { isObserver } from '../api';
import type { Component } from 'vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SiteFooter from './SiteFooter.vue';
import ChristmasTrim from './ChristmasTrim.vue';
import { christmasDecor } from '../christmas-decor';
import {
  IconArchive,
  IconArrowsExchange,
  IconAward,
  IconBook2,
  IconCalendar,
  IconCalendarCheck,
  IconCalendarX,
  IconArrowBack,
  IconHandMove,
  IconChecklist,
  IconChevronLeft,
  IconCode,
  IconFileSpreadsheet,
  IconFlag,
  IconHierarchy3,
  IconHistory,
  IconInbox,
  IconLayoutDashboard,
  IconLogout,
  IconMail,
  IconNotes,
  IconPalette,
  IconSettings,
  IconUsers,
  IconUsersGroup,
} from '@tabler/icons-vue';
import { api, appState, hasCapability, logout, session } from '../api';
import TutorialOverlay from './TutorialOverlay.vue';
import ColorModeSwitch from './ColorModeSwitch.vue';

const route = useRoute();
const router = useRouter();
const showLocalEnvironment = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_ACCOUNTS === 'true';
const inboxUnreadCount = ref(0);
const tutorialOverlay = ref<InstanceType<typeof TutorialOverlay> | null>(null);
const sidebar = ref<HTMLElement | null>(null);
const brandButton = ref<HTMLButtonElement | null>(null);
const mobileMenuButton = ref<HTMLButtonElement | null>(null);
const sidebarPreferenceKey = 'flag-guard-sidebar-collapsed';
const mobileSidebarQuery = '(max-width: 900px), (max-height: 540px) and (pointer: coarse)';
function readSidebarPreference() {
  try { return localStorage.getItem(sidebarPreferenceKey) === 'true'; } catch { return false; }
}
const sidebarCollapsed = ref(readSidebarPreference());
const mobileLayout = ref(false);
const mobileSidebarOpen = ref(false);
const tutorialNavigation = ref(false);
const drawerOpen = computed(() => mobileLayout.value && mobileSidebarOpen.value);
const sidebarCompact = computed(() => !mobileLayout.value && sidebarCollapsed.value && !tutorialNavigation.value);
const sidebarToggleLabel = computed(() => mobileLayout.value ? '关闭功能导航' : sidebarCompact.value ? '展开侧边栏' : '折叠侧边栏');
let sidebarMedia: MediaQueryList | undefined;
let portraitMedia: MediaQueryList | undefined;
let focusRevision = 0, disposed = false;
let inboxTimer: number | undefined;

interface NavItem {
  to: string;
  label: string;
  icon: Component;
  roles?: string[];
  developerCapability?: DeveloperCapability;
  anyCapabilities?: string[];
  capabilities?: string[];
}

const navGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: '工作',
    items: [
      { to: '/', label: '主页', icon: IconLayoutDashboard },
      { to: '/batch', label: '批量工作台', icon: IconChecklist, anyCapabilities: ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal', 'asset.uniform.review', 'asset.loan.return.manage', 'member.manage'] },
      { to: '/inbox', label: '消息待办', icon: IconInbox },
      { to: '/notifications', label: '通知与催办', icon: IconMail },
    ],
  },
  {
    label: '训练',
    items: [
      { to: '/leaves', label: '训练请假', icon: IconCalendarX },
      { to: '/training-schedule', label: '训练与任务排期', icon: IconCalendarCheck },
      { to: '/calendar', label: '日程中心', icon: IconCalendarCheck, capabilities: ['attendance.manage', 'attendance.read.managed'] },
      { to: '/training-attendance', label: '训练考勤', icon: IconCalendarCheck, anyCapabilities: attendanceWorkspaceCapabilities },
      { to: '/task-attendance', label: '任务考勤', icon: IconChecklist, anyCapabilities: attendanceWorkspaceCapabilities },
      { to: '/attendance', label: '训练安排', icon: IconCalendarCheck, roles: ['observer'] },
      { to: '/scoring', label: '志愿计分', icon: IconAward },
    ],
  },
  {
    label: '物资',
    items: [
      { to: '/assets', label: '物资汇总', icon: IconArchive },
      { to: '/asset-borrow', label: '物资借用', icon: IconHandMove },
      { to: '/asset-return', label: '物资归还', icon: IconArrowBack },
      { to: '/visiting-assets', label: '物资概况', icon: IconArchive, roles: ['observer'] },
    ],
  },
  {
    label: '组织',
    items: [
      { to: '/members', label: '队员管理', icon: IconUsers, anyCapabilities: ['member.read.managed', 'member.manage'] },
      { to: teamManagementPath, label: '队伍管理', icon: IconUsersGroup },
      { to: '/organization', label: '架构设置', icon: IconHierarchy3, anyCapabilities: ['organization.structure.read', 'organization.structure.manage'] },
    ],
  },
  {
    label: '系统',
    items: [
      { to: '/reports', label: '统计导出', icon: IconFileSpreadsheet, anyCapabilities: ['report.export', 'business.snapshot.export'] },
      { to: '/transition', label: '换届向导', icon: IconArrowsExchange, roles: ['admin'] },
      { to: '/registrations', label: '注册审核', icon: IconChecklist, anyCapabilities: ['member.manage'] },
      { to: '/settings', label: '系统设置', icon: IconSettings, roles: ['admin', 'observer'] },
      { to: '/account', label: '个人设置', icon: IconPalette },
      { to: '/manual', label: '用户手册', icon: IconBook2 },
      { to: '/changelog', label: '更新日志', icon: IconNotes },
      { to: '/visiting-history', label: '学期回顾', icon: IconHistory, roles: ['observer'] },
    ],
  },
  {
    label: '开发者',
    items: [
      { to: '/developer', label: '开发者中心', icon: IconCode, developerCapability: 'developer.settings.manage' },
      { to: '/audit', label: '操作日志', icon: IconHistory, developerCapability: 'audit.logs.read' },
    ],
  },
];

const visibleNavGroups = computed(() =>
  navGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (item.to === '/training-schedule') return canViewTrainingSchedule(session.user);
      if (item.to === teamManagementPath) return accessibleTeamManagementPages(session.user).length > 0;
      if (item.developerCapability) return canUseDeveloperCapability(session.user, item.developerCapability);
      if (isObserver.value) return visitorPaths.has(item.to);
      if (!item.roles && !item.anyCapabilities && !item.capabilities) return true;
      return Boolean(item.roles?.includes(session.user?.role ?? 'member'))
        || Boolean(item.anyCapabilities?.some((capability) => hasCapability(capability)))
        || Boolean(item.capabilities?.every((capability) => hasCapability(capability)));
    }),
  })).filter((group) => group.items.length),
);
const visibleNavItems = computed(() => visibleNavGroups.value.flatMap((group) => group.items));

function navLabel(item: NavItem) {
  if (isObserver.value) return ({ '/attendance':'训练安排', '/members':'队员名录' } as Record<string,string>)[item.to] ?? item.label;
  return item.label;
}

function navTutorialKey(item: NavItem) {
  return `nav-${item.to === '/' ? 'dashboard' : item.to.slice(1)}`;
}

function startTutorial() {
  void tutorialOverlay.value?.startManual();
}

function showTutorialNavigation(open: boolean) {
  tutorialNavigation.value = open;
  if (mobileLayout.value) mobileSidebarOpen.value = open;
}

const navigationPath = computed(() => route.meta?.systemSettings ? '/settings' : route.meta?.teamManagement ? teamManagementPath : route.path);
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'long', day: 'numeric', weekday: 'long', timeZone: 'Asia/Shanghai',
});
function headerDate() {
  const parts = dateFormat.formatToParts(new Date());
  return {
    date: parts.filter(part => part.type !== 'weekday').map(part => part.value).join('').trim(),
    weekday: parts.find(part => part.type === 'weekday')?.value,
  };
}
const today = ref(headerDate());
const roleLabel = computed(() => {
  const user = session.user;
  const capabilities = user?.capabilities ?? [];
  if (isSystemDeveloper(user)) return '平台开发者';
  if (user?.organizationPositions) {
    const names = [...new Set(user.organizationPositions.map(position => position.name))];
    if (names.length) return names.join('、');
    if (isObserver.value) return '参观者';
    if (user.memberType.startsWith('reserve')) return '预备役队员';
    if (user.memberType === 'retired') return '退役队员';
    if (user.memberType === 'retained') return '留队队员';
    return '正式役队员';
  }
  if (user?.role === 'admin') return '主席团';
  if (isObserver.value) return '参观者';
  if (capabilities.includes('asset.uniform.dispatch')) return '后勤组组长';
  if (capabilities.includes('asset.uniform.review')) return '后勤组队员';
  if (capabilities.includes('leave.review.formal')) return '刀手';
  if (capabilities.includes('organization.squad.manage')) return '分队长';
  if (capabilities.includes('asset.non_uniform.issue')) return '活动宣教组队员';
  if (user?.memberType.startsWith('reserve')) return '预备役队员';
  return '正式役队员';
});

function signOut() {
  logout();
  void router.push('/login');
}

async function sidebarLayoutReady() {
  await nextTick();
  // The browser applies inert/visibility changes before it can accept the new focus target.
  await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
}

async function toggleSidebar() {
  if (!mobileLayout.value) { sidebarCollapsed.value = !sidebarCollapsed.value; return; }
  if (mobileSidebarOpen.value) { closeMobileSidebar(); return; }
  mobileSidebarOpen.value = true;
  const revision = ++focusRevision;
  await sidebarLayoutReady();
  if (!disposed && revision === focusRevision && drawerOpen.value) brandButton.value?.focus({ preventScroll: true });
}

async function closeMobileSidebar() {
  if (!mobileSidebarOpen.value) return;
  mobileSidebarOpen.value = false;
  const revision = ++focusRevision;
  await sidebarLayoutReady();
  if (!disposed && revision === focusRevision && mobileLayout.value && !drawerOpen.value) mobileMenuButton.value?.focus({ preventScroll: true });
}

function updateSidebarLayout() {
  const wasMobile = mobileLayout.value;
  mobileLayout.value = sidebarMedia?.matches ?? false;
  mobileSidebarOpen.value = false;
  focusRevision++;
  // A focused control must remain reachable after changing orientation or window width.
  const moveToMobile = mobileLayout.value && !wasMobile && sidebar.value?.contains(document.activeElement);
  const moveToDesktop = !mobileLayout.value && wasMobile && document.activeElement === mobileMenuButton.value;
  if (moveToMobile || moveToDesktop) void sidebarLayoutReady().then(() => {
    if (!disposed && !drawerOpen.value && (moveToMobile ? mobileLayout.value : !mobileLayout.value)) (moveToMobile ? mobileMenuButton.value : brandButton.value)?.focus({ preventScroll: true });
  });
}

function sidebarKeydown(event: KeyboardEvent) {
  if (!drawerOpen.value || tutorialNavigation.value) return;
  if (event.key === 'Escape') { event.preventDefault(); void closeMobileSidebar(); return; }
  if (event.key !== 'Tab') return;
  const controls = [...(sidebar.value?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]') ?? [])]
    .filter(element => element.getClientRects().length > 0);
  const first = controls[0], last = controls[controls.length - 1];
  const outside = !sidebar.value?.contains(document.activeElement);
  if (event.shiftKey && (document.activeElement === first || outside)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || outside)) { event.preventDefault(); first?.focus(); }
}

async function refreshInboxSummary() {
  if (isObserver.value) { inboxUnreadCount.value = 0; return; }
  try {
    const summary = await api<{ unread: number }>('/inbox/summary');
    inboxUnreadCount.value = summary.unread;
  } catch {
    inboxUnreadCount.value = 0;
  }
}

function acceptInboxUpdate(event: Event) {
  const detail = (event as CustomEvent<{ unread?: number }>).detail;
  if (typeof detail?.unread === 'number') inboxUnreadCount.value = detail.unread;
}

onMounted(async () => {
  sidebarMedia = window.matchMedia(mobileSidebarQuery);
  updateSidebarLayout();
  sidebarMedia.addEventListener('change', updateSidebarLayout);
  portraitMedia = window.matchMedia('(orientation: portrait)');
  portraitMedia.addEventListener('change', updateSidebarLayout);
  document.addEventListener('keydown', sidebarKeydown);
  try {
    const currentSemester = await api<{ name: string } | null>('/semesters/current');
    appState.currentSemesterName = currentSemester?.name ?? '';
  } catch {
    appState.currentSemesterName = '';
  }
  await refreshInboxSummary();
  inboxTimer = window.setInterval(() => {
    today.value = headerDate();
    void refreshInboxSummary();
  }, 60_000);
  window.addEventListener('flag-inbox-updated', acceptInboxUpdate);
});

watch(sidebarCollapsed, (value) => {
  try { localStorage.setItem(sidebarPreferenceKey, String(value)); } catch { /* Navigation still works when browser storage is unavailable. */ }
});
watch(drawerOpen, (open) => document.documentElement.classList.toggle('sidebar-drawer-open', open), { flush: 'sync' });

watch(() => route.fullPath, () => {
  void closeMobileSidebar();
  void refreshInboxSummary();
  void tutorialOverlay.value?.checkForUpdates();
});
onBeforeUnmount(() => {
  disposed = true;
  focusRevision++;
  sidebarMedia?.removeEventListener('change', updateSidebarLayout);
  portraitMedia?.removeEventListener('change', updateSidebarLayout);
  document.removeEventListener('keydown', sidebarKeydown);
  document.documentElement.classList.remove('sidebar-drawer-open');
  window.clearInterval(inboxTimer);
  window.removeEventListener('flag-inbox-updated', acceptInboxUpdate);
});
</script>

<template>
  <div class="app-frame" :class="{ 'calendar-route': route.path === '/calendar', 'sidebar-collapsed': sidebarCompact, 'drawer-open': drawerOpen }">
    <div v-if="drawerOpen" class="sidebar-backdrop" aria-hidden="true" @click="closeMobileSidebar()"></div>
    <aside id="primary-sidebar" ref="sidebar" class="sidebar" :inert="mobileLayout && !drawerOpen" :aria-hidden="mobileLayout && !drawerOpen ? true : undefined"
      :role="drawerOpen && !tutorialNavigation ? 'dialog' : undefined" :aria-modal="drawerOpen && !tutorialNavigation ? true : undefined" aria-label="功能导航">
      <button ref="brandButton" type="button" class="brand" :aria-label="sidebarToggleLabel" :title="sidebarToggleLabel" aria-controls="primary-sidebar" :aria-expanded="mobileLayout ? drawerOpen : !sidebarCompact" @click="toggleSidebar">
        <IconFlag class="brand-mark" aria-hidden="true" />
        <span class="brand-copy">
          <strong>队务平台</strong>
          <small>国旗护卫队</small>
        </span>
        <IconChevronLeft class="sidebar-collapse-hint" :size="15" aria-hidden="true" />
      </button>

      <nav class="side-nav" aria-label="主要导航">
        <section v-for="group in visibleNavGroups" :key="group.label" class="nav-group">
          <div class="nav-group-heading"><span>{{ group.label }}</span><i></i></div>
          <RouterLink v-for="item in group.items" :key="item.to" :to="item.to" class="nav-item" :data-tutorial="navTutorialKey(item)" :title="sidebarCompact ? navLabel(item) : undefined"
            :class="{ 'router-link-exact-active': item.to === navigationPath }"
            v-bind="item.to === navigationPath && route.path !== item.to ? { 'aria-current': 'location' } : {}"
            :aria-label="navLabel(item) + (item.to === '/inbox' && inboxUnreadCount ? `，${inboxUnreadCount} 条未读消息` : '')" @click="closeMobileSidebar()">
            <component :is="item.icon" class="nav-icon" :size="19" :stroke-width="1.7" aria-hidden="true" />
            <span class="nav-copy">{{ navLabel(item) }}</span>
            <b v-if="item.to === '/inbox' && inboxUnreadCount" class="nav-unread-badge">{{ inboxUnreadCount > 99 ? '99+' : inboxUnreadCount }}</b>
          </RouterLink>
        </section>
      </nav>

      <div class="sidebar-footer">
        <div class="identity-card">
          <span class="avatar">{{ session.user?.displayName.slice(-2) }}</span>
          <span>
            <strong>{{ session.user?.displayName }}</strong>
            <small>{{ roleLabel }}<template v-if="!isObserver && session.user?.orgUnit && session.user.orgUnit !== roleLabel"> · {{ session.user.orgUnit }}</template></small>
          </span>
        </div>
        <div class="account-actions"><button class="text-button" type="button" aria-label="退出登录" :title="sidebarCompact ? '退出登录' : undefined" @click="signOut"><IconLogout :size="18" aria-hidden="true" /><span class="signout-copy">退出登录</span></button></div>
      </div>
    </aside>

    <div class="main-panel" :inert="drawerOpen" :aria-hidden="drawerOpen ? true : undefined">
      <header class="topbar" :class="{ 'topbar-christmas': christmasDecor.headerEnabled }">
        <div class="topbar-heading">
          <button ref="mobileMenuButton" type="button" class="mobile-sidebar-trigger" aria-label="打开功能导航" title="点按旗帜图标打开功能导航" aria-controls="primary-sidebar" :aria-expanded="drawerOpen" @click="toggleSidebar"><IconFlag aria-hidden="true" /></button>
          <span class="platform-name">国旗护卫队管理平台</span>
          <span class="topbar-date">
            <IconCalendar :size="17" aria-hidden="true" />
            <span class="topbar-day">{{ today.date }}</span>
            <span class="topbar-weekday">{{ today.weekday }}</span>
          </span>
        </div>
        <ChristmasTrim v-if="christmasDecor.headerEnabled" edge="header" :scale="christmasDecor.trimScale" :lights="christmasDecor.lightsEnabled" />
        <div class="topbar-actions">
          <ColorModeSwitch compact-on-mobile />
          <span v-if="showLocalEnvironment" class="environment-badge" title="本地测试环境"><i></i><span>本地<span class="environment-extra">测试环境</span></span></span>
          <span class="date-label">{{ appState.currentSemesterName || '未设置当前学期' }}</span>
        </div>
      </header>
      <main class="page-content">
        <p v-if="isObserver" class="observer-notice" role="status">参观者账号 · 只读浏览</p>
        <RouterView v-on="route.name === 'manual' ? { startTutorial } : {}" />
      </main>
      <SiteFooter />
    </div>

    <TutorialOverlay ref="tutorialOverlay" @navigation-target="showTutorialNavigation" />
  </div>
</template>

<style scoped>
.app-frame { --sidebar-width: 224px; }
.app-frame > .sidebar { display:flex;width:var(--sidebar-width);height:100dvh;padding:20px 16px 18px; }
.app-frame > .main-panel { display:flex;flex-direction:column;margin-left:var(--sidebar-width);padding-bottom:0;min-width:0; }
.main-panel > .page-content { flex:1;width:100%; }
.drawer-open > .main-panel { isolation:isolate; }
.sidebar .brand { display:flex;align-items:center;justify-content:flex-start;gap:11px;flex-shrink:0;width:calc(100% - 8px);margin:0 4px 17px;padding:0 1px 15px;color:inherit;background:transparent;border:0;border-bottom:1px solid color-mix(in srgb,var(--sidebar-copy,#c8d6df) 20%,transparent);text-align:left; }
.brand-copy { display:block;min-width:0; }.sidebar-collapse-hint { flex-shrink:0;margin-left:auto;opacity:.7; }
.brand .brand-mark { flex-shrink:0;object-fit:contain;padding:0;background:transparent;box-shadow:none; }
.brand:focus-visible,.nav-item:focus-visible,.sidebar-footer button:focus-visible { outline:2px solid currentColor;outline-offset:2px; }
.sidebar .side-nav { flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--sidebar-copy,#c8d6df) 30%,transparent) transparent;overscroll-behavior:contain; }
.sidebar .nav-group-heading { display:flex;flex-shrink:0; }.sidebar .nav-copy { display:block; }.sidebar .nav-unread-badge { display:grid;place-items:center; }
.sidebar .nav-item { position:relative;justify-content:flex-start;gap:12px;min-height:40px;padding:0 12px;font-size:var(--control-font-size); }
.sidebar .nav-group-heading { font-size:11px; height:26px; }
.sidebar .identity-card small { font-size:11px; line-height:1.5; }
.sidebar .brand small { font-size:11px; }
.sidebar .identity-card strong { font-size:14px; }
.platform-name { font-family:var(--display-font); font-size:17px; font-weight:600; letter-spacing:.04em; white-space:nowrap; }
.topbar-date { display:inline-flex; align-items:center; gap:7px; white-space:nowrap; color:var(--muted); font-size:var(--text-action); }
.topbar-date svg { color:var(--accent-text); }
.topbar-weekday::before { content: '·'; margin-right: 7px; }
@media (min-width:1181px) {
  .topbar-date { border-left:1px solid var(--line); padding-left:16px; }
}
@media (max-width:1180px) {
  .platform-name { display:none; }
}
@media (max-width:1050px) {
  .app-frame .topbar-actions .date-label { display:none; }
}
.app-frame .topbar { padding-inline:var(--page-inset); min-height:68px; height:auto; }
.app-frame .date-label { font-size:13px; color:var(--muted); }
.app-frame .environment-badge { font-size:11px; }
.app-frame .topbar-actions { gap:16px; }
.sidebar .nav-copy { min-width:0;white-space:nowrap; }.sidebar .nav-unread-badge { margin-left:auto; }
.sidebar .sidebar-footer { display:block;flex-shrink:0;margin-top:12px; }
.sidebar .account-actions .text-button { width:100%;min-height:34px;justify-content:flex-start;gap:9px;padding:0 9px;border:1px solid color-mix(in srgb,var(--sidebar-copy,#c8d6df) 24%,transparent);border-radius:6px;background:color-mix(in srgb,var(--sidebar-copy,#c8d6df) 5%,transparent); }
.sidebar .account-actions .text-button:hover { background:color-mix(in srgb,var(--sidebar-copy,#c8d6df) 12%,transparent); }
.sidebar .signout-copy { display:block; }
.sidebar-collapsed { --sidebar-width:80px; }
.sidebar-collapsed > .sidebar { padding-inline:12px; }
.sidebar-collapsed .brand { width:100%;justify-content:center;margin-inline:0;gap:0; }
.sidebar-collapsed .brand-copy,.sidebar-collapsed .sidebar-collapse-hint,.sidebar-collapsed .nav-copy,
.sidebar-collapsed .nav-group-heading i,.sidebar-collapsed .identity-card,.sidebar-collapsed .signout-copy { display:none; }
.sidebar-collapsed .nav-group-heading { height:25px;justify-content:center;padding:0;letter-spacing:.12em;font-size:10px; }
.sidebar-collapsed .nav-item { justify-content:center;min-height:38px;padding:0; }
.sidebar-collapsed .nav-unread-badge { position:absolute;top:0;right:0;min-width:15px;height:15px;margin:0;padding:0 2px;font-size:8px; }
.sidebar-collapsed .sidebar-footer { padding-inline:0; }
.sidebar-collapsed .account-actions .text-button { justify-content:center;padding:0; }
.topbar-heading { display:flex;align-items:center;gap:16px;min-width:0; }
.topbar-christmas { gap:clamp(12px,2vw,36px); }
.topbar-christmas > .christmas-trim { flex:1 1 0;min-width:0; }
.topbar-christmas > .topbar-actions { flex-shrink:0; }
.mobile-sidebar-trigger { display:none; }
.sidebar-backdrop { position:fixed;inset:0;z-index:80;background:rgba(6,20,36,.28);-webkit-backdrop-filter:blur(10px) saturate(.85);backdrop-filter:blur(10px) saturate(.85);touch-action:none; }
:global(html.sidebar-drawer-open),:global(html.sidebar-drawer-open body) { overflow:hidden; }
@media(prefers-reduced-motion:no-preference) {
  .app-frame > .sidebar { transition:width .2s ease,transform .2s ease,visibility .2s; }
  .app-frame > .main-panel { transition:margin-left .2s ease; }
}
@media (max-width:900px), (max-height:540px) and (pointer:coarse) {
  .app-frame > .main-panel { margin-left:0;padding-bottom:0; }
  .app-frame > .sidebar { z-index:90;width:min(300px,calc(100vw - 56px));padding:calc(18px + env(safe-area-inset-top,0px)) 16px max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-100%);visibility:hidden;box-shadow:12px 0 40px rgba(0,0,0,.18); }
  /* Visibility must switch immediately on open so focus can enter during the slide. */
  .drawer-open > .sidebar { transform:translateX(0);visibility:visible;transition-property:transform; }
  .sidebar .brand { margin-bottom:12px; }.sidebar .nav-item { min-height:44px; }.sidebar .nav-group + .nav-group { margin-top:9px; }
  .sidebar .nav-group-heading { height:25px;font-size:11px; }.sidebar .nav-copy { font-size:14px; }
  .sidebar .sidebar-footer { margin-top:10px;padding-top:10px; }
  .sidebar .account-actions .text-button { min-height:44px;font-size:12px; }
  .mobile-sidebar-trigger { display:grid;place-items:center;flex:0 0 44px;width:44px;height:44px;padding:2px;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--ink); }
  .mobile-sidebar-trigger svg { width:25px;height:25px;object-fit:contain; }.mobile-sidebar-trigger:focus-visible { outline:2px solid var(--ink);outline-offset:2px; }
  .app-frame .topbar { position:sticky;top:0;z-index:40;height:auto;min-height:60px;gap:8px;padding:8px 14px; }
  .topbar-heading { flex:0 0 auto;gap:9px; }
  .topbar-day { font-size:14px;font-weight:600;color:var(--ink); }
  .app-frame .topbar-actions { flex-wrap:nowrap;justify-content:flex-end;gap:8px; }
  .environment-badge { order:-1;white-space:nowrap; }
  /* 保持原图比例，避免灯光与图案错位，同时不超过两侧按钮的高度。 */
  .topbar-christmas :deep(.christmas-trim__scene) { max-inline-size:calc(44px * 1600 / 197); }
  .topbar-christmas :deep(.spring-trim .christmas-trim__scene) { max-inline-size:calc(44px * 1600 / 278); }
}
@media (min-width:901px) {
  /* Keep enough room for the lanterns when the date and theme controls share the bar. */
  .topbar:has(> .spring-trim) .topbar-heading { flex:0 0 auto; }
  .topbar-christmas > .spring-trim { flex:1 0 clamp(164px,17vw,230px); }
  .app-frame .topbar:has(> .spring-trim) .topbar-actions {
    flex:0 1 auto;
    min-width:0;
    flex-wrap:wrap;
    justify-content:flex-end;
    row-gap:4px;
  }
  .app-frame .topbar:has(> .spring-trim) { padding-block:6px; }
}
@media (min-width:1181px) and (max-width:1399px) {
  .topbar:has(> .spring-trim) .topbar-heading { flex-direction:column;align-items:flex-start;gap:3px; }
  .topbar:has(> .spring-trim) .topbar-date { border:0;padding:0; }
}
@media (max-width:620px) {
  .topbar-date svg { display:none; }
  .topbar:is(.topbar-christmas, :has(.environment-badge)) .topbar-date { flex-direction:column;align-items:flex-start;gap:1px;line-height:1.4; }
  .topbar:is(.topbar-christmas, :has(.environment-badge)) .topbar-weekday::before { content:none; }
  .environment-extra { display:none; }
  .app-frame .environment-badge { padding:5px 8px; }
}
@media (max-width:480px) {
  .topbar-christmas :deep(.mode-trigger span),
  .topbar-actions:has(.environment-badge) :deep(.mode-trigger span) { display:none; }
}
@media (max-width:380px) {
  .topbar-actions :deep(.mode-trigger span) { display:none; }
}
@media (max-width:900px) and (max-height:540px), (pointer:coarse) and (max-height:540px) {
  .sidebar .identity-card { display:none; }
}
</style>
