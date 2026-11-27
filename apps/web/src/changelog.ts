export interface ChangelogSection {
  kind: 'added' | 'improved' | 'fixed';
  items: Array<{ title: string; description: string }>;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  summary: string;
  sections: ChangelogSection[];
}

export const changelogEntries: ChangelogEntry[] = [
  {
    version: '0.1.0',
    date: '2026-11-27',
    title: '国旗护卫队管理平台首次公开发布',
    summary: '各校国旗队可独立部署，管理本队的队员、训练、请假、物资和志愿时长。',
    sections: [{
      kind: 'added',
      items: [
        { title: '日常队务', description: '按学期维护人员和组织，发布训练与任务，登记考勤，审批请假和物资借还。' },
        { title: '使用帮助', description: '用户手册按队员和管理岗位说明常用操作，可在线阅读和打印。' },
      ],
    }],
  },
];
