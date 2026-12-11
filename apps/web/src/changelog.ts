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
    version: '0.2.0',
    date: '2026-12-12',
    title: '队伍架构、考勤规则与通知图片',
    summary: '各队可设置部门和职务、调整训练考勤时限，并在通知中加入图片。',
    sections: [
      { kind: 'added', items: [
        { title: '部门与职务', description: '按本队需要维护部门层级、成员任职及岗位权限。' },
        { title: '考勤与任务', description: '按场次核对出勤，可配置训练自动关闭和封账的时间，并为特殊训练设置出勤加分。' },
        { title: '通知图片', description: '通知与催办支持上传和预览内嵌图片，管理员可调整上传限制。' },
      ] },
      { kind: 'improved', items: [
        { title: '日夜模式与装饰', description: '可选择白昼、黑夜、自动或跟随系统模式。开发者可调整登录图案与季节装饰。' },
        { title: '栏目导航', description: '可从分组栏目访问队伍管理、系统设置、开发者设置、学期归档和数据保护。' },
      ] },
    ],
  },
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
