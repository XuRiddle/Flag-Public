import { createApp, defineComponent, h, type Component } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import { hasCapability, hasToken, refreshSession } from './api';
import AppShell from './components/AppShell.vue';
import AccountSettingsView from './views/AccountSettingsView.vue';
import AssetsView from './views/AssetsView.vue';
import AuditView from './views/AuditView.vue';
import ChangePasswordView from './views/ChangePasswordView.vue';
import AttendanceView from './views/AttendanceView.vue';
import DashboardView from './views/DashboardView.vue';
import LeavesView from './views/LeavesView.vue';
import LoginView from './views/LoginView.vue';
import RegisterView from './views/RegisterView.vue';
import RegistrationReviewView from './views/RegistrationReviewView.vue';
import MemberManagementView from './views/MemberManagementView.vue';
import SquadronsView from './views/SquadronsView.vue';
import OrganizationView from './views/OrganizationView.vue';
import SquadsView from './views/SquadsView.vue';
import TrainingGroupsView from './views/TrainingGroupsView.vue';
import ReportsView from './views/ReportsView.vue';
import ScoringWorkspaceView from './views/ScoringWorkspaceView.vue';
import SemesterTransitionView from './views/SemesterTransitionView.vue';
import InboxView from './views/InboxView.vue';
import BatchWorkbenchView from './views/BatchWorkbenchView.vue';
import { session } from './api';
import VisitorView from './views/VisitorView.vue';
import { accessibleScoringTabs, attendanceWorkspaceCapabilities, canUseDeveloperCapability, canViewTrainingSchedule, visitorPaths, type DeveloperCapability } from './view-access';
import { legacyAssetRedirect, type AssetPage } from './asset-navigation';
import { legacySystemSettingsRedirect, systemSettingsPages } from './system-settings-navigation';
import { accessibleTeamManagementPages, teamManagementPages, teamManagementPath } from './team-management-navigation';
import './styles.css';
import './ui-controls.css';
import './appearance.css';

const withVisitorView = (view: Component) => defineComponent({ setup: () => () => h(session.user?.role === 'observer' ? VisitorView : view) });
// Each page gets its own instance so navigation clears dialogs and cancels pending undo timers.
const assetView = (page: AssetPage) => defineComponent({ setup: () => () => h(AssetsView, { page }) });
const teamManagementViews = { squadrons: SquadronsView, squads: withVisitorView(SquadsView), 'training-groups': TrainingGroupsView };

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, savedPosition) {
    if (to.name === 'manual') {
      return savedPosition ?? (to.hash ? { el: to.hash, top: 24 } : { top: 0 });
    }
    if (from.name === 'manual') return savedPosition ?? { top: 0 };
    if (to.meta.systemSettings || to.meta.teamManagement) return savedPosition ?? { top: 0 };
    if (to.name === 'changelog' || from.name === 'changelog') return savedPosition ?? { top: 0 };
    if (['assets', 'asset-borrow', 'asset-return'].includes(String(to.name))) return savedPosition ?? { top: 0 };
  },
  routes: [
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    { path: '/register', name: 'register', component: RegisterView, meta: { public: true } },
    {
      path: '/',
      component: AppShell,
      children: [
        { path: '', name: 'dashboard', component: withVisitorView(DashboardView) },
        { path: 'inbox', name: 'inbox', component: InboxView },
        { path: 'notifications', name: 'notifications', component: () => import('./views/NotificationsView.vue') },
        { path: 'manual', name: 'manual', component: () => import('./views/UserManualView.vue') },
        { path: 'changelog', name: 'changelog', component: () => import('./views/ChangelogView.vue') },
        { path: 'batch', name: 'batch', component: BatchWorkbenchView, meta: { anyCapabilities: ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal', 'asset.uniform.review', 'asset.loan.return.manage', 'member.manage'] } },
        { path: 'leaves', name: 'leaves', component: LeavesView },
        { path: 'training-schedule', name: 'training-schedule', component: () => import('./views/TrainingScheduleView.vue'), meta: { trainingSchedule: true } },
        { path: 'calendar', name: 'calendar', component: () => import('./views/CalendarView.vue'), meta: { capabilities: ['attendance.manage', 'attendance.read.managed'] } },
        { path: 'developer', name: 'developer', component: () => import('./views/DeveloperView.vue'), meta: { developerCapability: 'developer.settings.manage' } },
        { path: 'attendance', name: 'attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: attendanceWorkspaceCapabilities } },
        { path: 'training-attendance', name: 'training-attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: attendanceWorkspaceCapabilities, attendanceType: 'TRAINING' } },
        { path: 'task-attendance', name: 'task-attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: attendanceWorkspaceCapabilities, attendanceType: 'TASK' } },
        { path: 'participation-statistics', redirect: { name: 'scoring', query: { tab: 'participation' } } },
        // The former standalone TrainingPublishView remains available in source for rollback.
        { path: 'training-publish', redirect: (to) => ({ name: 'calendar', query: { ...to.query, action: 'schedule' }, hash: to.hash }) },
        { path: 'scoring', name: 'scoring', component: ScoringWorkspaceView },
        { path: 'my-attendance', name: 'my-attendance', redirect: (to) => ({ name: 'scoring', query: { ...to.query, tab: 'attendance' }, hash: to.hash }) },
        { path: 'assets', name: 'assets', component: assetView('summary') },
        { path: 'asset-borrow', name: 'asset-borrow', component: assetView('borrow') },
        { path: 'asset-return', name: 'asset-return', component: assetView('return') },
        { path: 'members', name: 'members', component: withVisitorView(MemberManagementView), meta: { anyCapabilities: ['member.read.managed', 'member.manage'] } },
        {
          path: teamManagementPath, name: 'team-management', component: () => import('./views/TeamManagementView.vue'),
          meta: { teamManagement: true },
          children: teamManagementPages.map(({ path, name, anyCapabilities }) => ({
            path, name, component: teamManagementViews[name], meta: { anyCapabilities },
          })),
        },
        { path: 'registrations', name: 'registrations', component: RegistrationReviewView, meta: { anyCapabilities: ['member.manage'] } },
        { path: 'organization', name: 'organization', component: withVisitorView(OrganizationView), meta: { anyCapabilities: ['organization.structure.read', 'organization.structure.manage'] } },
        { path: 'visiting-assets', name: 'visiting-assets', component: VisitorView, meta: { roles: ['observer'] } },
        { path: 'visiting-history', name: 'visiting-history', component: VisitorView, meta: { roles: ['observer'] } },
        { path: 'reports', name: 'reports', component: ReportsView, meta: { anyCapabilities: ['report.export', 'business.snapshot.export'] } },
        { path: 'account', name: 'account', component: AccountSettingsView },
        { path: 'change-password', name: 'change-password', component: ChangePasswordView },
        {
          path: 'settings', component: () => import('./views/SettingsView.vue'),
          meta: { roles: ['admin', 'observer'], systemSettings: true },
          children: systemSettingsPages.map(({ path, name, component }) => ({ path, name, component })),
        },
        { path: 'transition', name: 'transition', component: SemesterTransitionView, meta: { roles: ['admin'] } },
        { path: 'audit', name: 'audit', component: AuditView, meta: { developerCapability: 'audit.logs.read' } },
      ],
    },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !hasToken()) return { name: 'login' };
  if ((to.name === 'login' || to.name === 'register') && hasToken()) return { name: 'dashboard' };
  if (session.user?.mustChangePassword && to.name !== 'change-password' && to.name !== 'login') return { name: 'change-password' };
  if (to.name === 'team-management') {
    const first = accessibleTeamManagementPages(session.user)[0];
    return first ? { name: first.name, query: to.query, hash: to.hash, replace: true } : { name: 'dashboard' };
  }
  if (session.user?.role === 'observer' && !to.meta.public && !visitorPaths.has(to.path)) return { name: 'dashboard' };
  if (to.meta.trainingSchedule && !canViewTrainingSchedule(session.user)) return { name: 'dashboard' };
  if (to.name === 'scoring' && to.query.tab !== undefined
    && !accessibleScoringTabs(session.user).some((tab) => tab === to.query.tab)) {
    const { tab: _tab, ...query } = to.query;
    return { name: 'scoring', query, hash: to.hash, replace: true };
  }
  const developerCapability = to.meta.developerCapability as DeveloperCapability | undefined;
  if (developerCapability && !canUseDeveloperCapability(session.user, developerCapability)) return { name: 'dashboard' };
  const roles = to.meta.roles as string[] | undefined;
  if (roles && session.user && !roles.includes(session.user.role)) return { name: 'dashboard' };
  const capabilities = to.meta.capabilities as string[] | undefined;
  if (capabilities && !capabilities.every((capability) => hasCapability(capability))) return { name: 'dashboard' };
  const anyCapabilities = to.meta.anyCapabilities as string[] | undefined;
  if (anyCapabilities && !anyCapabilities.some((capability) => hasCapability(capability))) return { name: 'dashboard' };
  const assetRedirect = legacyAssetRedirect(to.path, to.query, to.hash);
  if (assetRedirect) return assetRedirect;
  const settingsRedirect = legacySystemSettingsRedirect(to.path, to.query, to.hash);
  if (settingsRedirect) return settingsRedirect;
  if (to.name === 'attendance' && session.user?.role !== 'observer') {
    if (to.query.action === 'schedule' && hasCapability('attendance.manage')) {
      return { name: 'calendar', query: to.query, hash: to.hash, replace: true };
    }
    // Legacy session links let the attendance view resolve the original class or task.
    if (typeof to.query.sessionId !== 'string' || !to.query.sessionId) {
      const { action: _action, ...query } = to.query;
      return { name: 'training-attendance', query, hash: to.hash, replace: true };
    }
  }
  return true;
});

async function bootstrap() {
  if (hasToken()) {
    try {
      await refreshSession();
    } catch {
      // 网络短暂不可用时保留本地会话；401 会由 api() 自动清除。
    }
  }
  createApp(App).use(router).mount('#app');
}

void bootstrap();
