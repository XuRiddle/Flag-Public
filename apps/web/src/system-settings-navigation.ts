import type { LocationQuery } from 'vue-router';

export const systemSettingsPages = [
  { name: 'settings', path: '', label: '学期档案', component: () => import('./views/SemesterArchivesView.vue') },
  { name: 'settings-volunteer-policy', path: 'volunteer-policy', label: '志愿时长设置', component: () => import('./components/VolunteerPolicySettings.vue') },
  { name: 'settings-training-defaults', path: 'training-defaults', label: '训练默认信息设置', component: () => import('./components/TrainingDefaultsSettings.vue') },
  { name: 'settings-attendance-automation', path: 'attendance-automation', label: '考勤自动处理', component: () => import('./components/AttendanceAutomationSettings.vue') },
  { name: 'settings-mail-images', path: 'mail-image-settings', label: '邮件图片限制', component: () => import('./components/NotificationImageSettings.vue') },
  { name: 'settings-data-protection', path: 'data-protection', label: '数据保护', component: () => import('./views/DataProtectionView.vue') },
] as const;

export function legacySystemSettingsRedirect(path: string, query: LocationQuery, hash: string) {
  if (path !== '/settings' && path !== '/settings/') return null;
  const name = hash === '#semester-archives' ? 'settings'
    : systemSettingsPages.find(page => page.path && hash === '#' + page.path)?.name;
  return name ? { name, query, replace: true } : null;
}
