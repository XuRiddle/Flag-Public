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
import SettingsView from './views/SettingsView.vue';
import SemesterTransitionView from './views/SemesterTransitionView.vue';
import InboxView from './views/InboxView.vue';
import BatchWorkbenchView from './views/BatchWorkbenchView.vue';
import { session } from './api';
import VisitorView from './views/VisitorView.vue';
import { canViewParticipationStatistics, canViewTrainingSchedule, isSystemDeveloper, visitorPaths } from './view-access';
import PersonalAttendanceView from './views/PersonalAttendanceView.vue';
import { legacyAssetRedirect, type AssetPage } from './asset-navigation';
import './styles.css';
import './ui-controls.css';
import './appearance.css';

const withVisitorView = (view: Component) => defineComponent({ setup: () => () => h(session.user?.role === 'observer' ? VisitorView : view) });
// Each page gets its own instance so navigation clears dialogs and cancels pending undo timers.
const assetView = (page: AssetPage) => defineComponent({ setup: () => () => h(AssetsView, { page }) });

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, savedPosition) {
    if (to.name === 'manual') {
      return savedPosition ?? (to.hash ? { el: to.hash, top: 24 } : { top: 0 });
    }
    if (from.name === 'manual') return savedPosition ?? { top: 0 };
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
        { path: 'developer', name: 'developer', component: () => import('./views/DeveloperView.vue'), meta: { systemDeveloper: true } },
        { path: 'attendance', name: 'attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: ['attendance.read.managed'] } },
        { path: 'training-attendance', name: 'training-attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: ['attendance.read.managed'], attendanceType: 'TRAINING' } },
        { path: 'task-attendance', name: 'task-attendance', component: withVisitorView(AttendanceView), meta: { anyCapabilities: ['attendance.read.managed'], attendanceType: 'TASK' } },
        { path: 'participation-statistics', redirect: { name: 'scoring', query: { tab: 'participation' } } },
        // The former standalone TrainingPublishView remains available in source for rollback.
        { path: 'training-publish', redirect: (to) => ({ name: 'calendar', query: { ...to.query, action: 'schedule' }, hash: to.hash }) },
        { path: 'scoring', name: 'scoring', component: ScoringWorkspaceView },
        { path: 'my-attendance', name: 'my-attendance', component: PersonalAttendanceView },
        { path: 'assets', name: 'assets', component: assetView('summary') },
        { path: 'asset-borrow', name: 'asset-borrow', component: assetView('borrow') },
        { path: 'asset-return', name: 'asset-return', component: assetView('return') },
        { path: 'members', name: 'members', component: withVisitorView(MemberManagementView), meta: { roles: ['admin', 'observer'] } },
        { path: 'squadrons', name: 'squadrons', component: SquadronsView, meta: { roles: ['admin'] } },
        { path: 'registrations', name: 'registrations', component: RegistrationReviewView, meta: { roles: ['admin', 'observer'] } },
        { path: 'organization', name: 'organization', component: withVisitorView(OrganizationView), meta: { roles: ['admin', 'observer'] } },
        { path: 'squads', name: 'squads', component: withVisitorView(SquadsView), meta: { anyCapabilities: ['organization.squad.read.managed', 'organization.squad.join'] } },
        { path: 'training-groups', name: 'training-groups', component: TrainingGroupsView, meta: { anyCapabilities: ['attendance.read.managed'] } },
        { path: 'visiting-assets', name: 'visiting-assets', component: VisitorView, meta: { roles: ['observer'] } },
        { path: 'visiting-history', name: 'visiting-history', component: VisitorView, meta: { roles: ['observer'] } },
        { path: 'reports', name: 'reports', component: ReportsView, meta: { roles: ['admin'] } },
        { path: 'account', name: 'account', component: AccountSettingsView },
        { path: 'change-password', name: 'change-password', component: ChangePasswordView },
        { path: 'settings', name: 'settings', component: SettingsView, meta: { roles: ['admin', 'observer'] } },
        { path: 'transition', name: 'transition', component: SemesterTransitionView, meta: { roles: ['admin'] } },
        { path: 'audit', name: 'audit', component: AuditView, meta: { systemDeveloper: true } },
      ],
    },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !hasToken()) return { name: 'login' };
  if ((to.name === 'login' || to.name === 'register') && hasToken()) return { name: 'dashboard' };
  if (session.user?.mustChangePassword && to.name !== 'change-password' && to.name !== 'login') return { name: 'change-password' };
  if (session.user?.role === 'observer' && !to.meta.public && !visitorPaths.has(to.path)) return { name: 'dashboard' };
  if (to.meta.trainingSchedule && !canViewTrainingSchedule(session.user)) return { name: 'dashboard' };
  if (to.name === 'scoring' && (to.query.tab === 'participation' || to.query.tab === 'task-assignment')
    && !canViewParticipationStatistics(session.user)) {
    const { tab: _tab, ...query } = to.query;
    return { name: 'scoring', query, hash: to.hash, replace: true };
  }
  if (to.meta.systemDeveloper && !isSystemDeveloper(session.user)) return { name: 'dashboard' };
  const roles = to.meta.roles as string[] | undefined;
  if (roles && session.user && !roles.includes(session.user.role)) return { name: 'dashboard' };
  const capabilities = to.meta.capabilities as string[] | undefined;
  if (capabilities && !capabilities.every((capability) => hasCapability(capability))) return { name: 'dashboard' };
  const anyCapabilities = to.meta.anyCapabilities as string[] | undefined;
  if (anyCapabilities && !anyCapabilities.some((capability) => hasCapability(capability))) return { name: 'dashboard' };
  const assetRedirect = legacyAssetRedirect(to.path, to.query, to.hash);
  if (assetRedirect) return assetRedirect;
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
