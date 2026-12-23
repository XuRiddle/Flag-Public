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
    version: '0.3.0',
    date: '2026-12-24',
    title: '名单调整、考勤时限与时长报送',
    summary: '训练和任务发布后可以换人。负责人可分开设置考勤时限、按书院报送时长，队员可预约发送邮件，手机顶栏也更紧凑。',
    sections: [
      { kind: 'added', items: [
        { title: '发布后调整参训和出任务名单', description: '有整场管理权限的负责人在发布结果、日程详情或考勤页点「调整人员」，勾选添加、取消勾选移出。点「预览变动」核对名单、同一集合时间的冲突和转入的请假，再确认保存。批量训练可逐场调整。' },
        { title: '按身份安排每周训练', description: '预备役和正式役可分别设定每周哪天大训、哪天小训，以及集合时间和训练时长。单场和批量排期都会带入对应设置。' },
        { title: '分别设置训练和任务时限', description: '在「系统设置 → 考勤自动处理」分别设置两类场次的关闭与封账等待时间。任务自动关闭时按最新名单补齐未登记人员的正常出勤，已有考勤保留。待审批请假或销假会暂缓封账。' },
        { title: '计分重算与按书院报送', description: '修改分值后，进行中和结算复核中的学期会重算对应记录。已结算学期可预览差异并生成独立重算版本。统计导出支持切换版本、筛选书院和核对缺失资料。' },
        { title: '预约发送邮件', description: '在「通知与催办」选择定时发送，按北京时间设置投递时间。可在「我的发送记录」查看预约，并在开始投递前取消。' },
      ] },
      { kind: 'improved', items: [
        { title: '换届前核对人员和待办', description: '按部门和学期职务编排人员，预览变化。在学期档案中核对未完成的请销假和未封账场次，再办理结算和换届。' },
        { title: '手机日夜模式与五档字号', description: '手机顶栏改为单行。点右侧按钮，在底部选择白昼、黑夜、自动或跟随系统。在「个人设置 → 外观偏好」调整字号。新手教程可从「用户手册」顶部重新打开。' },
        { title: '开发者设置与节日装饰', description: '服务概览可查看接口响应时间与服务状态。圣诞节和中国新年各自保留一套页眉、页脚、浮屏与卡片装饰设置。' },
      ] },
      { kind: 'fixed', items: [
        { title: '避免名单变更覆盖已保存记录', description: '已登记考勤或有关联请假的队员不能直接移出。若他人已经保存新名单或考勤，重新读取后再调整。保存后显示全部队员，方便核对新加入的成员。' },
      ] },
    ],
  },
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
