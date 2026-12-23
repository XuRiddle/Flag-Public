export type TutorialModuleCode =
  | 'BASICS'
  | 'SELF_SERVICE'
  | 'SQUAD_MEMBER'
  | 'SQUAD_CAPTAIN'
  | 'LEAVE_APPROVAL'
  | 'TRAINING_MANAGEMENT'
  | 'UNIFORM_REVIEW'
  | 'UNIFORM_DISPATCH'
  | 'INVENTORY_MANAGEMENT'
  | 'PUBLICITY_ASSETS'
  | 'MEMBER_MANAGEMENT'
  | 'ORGANIZATION_MANAGEMENT'
  | 'REPORT_EXPORT'
  | 'SEMESTER_MANAGEMENT'
  | 'AUDIT_REVIEW';

export interface TutorialStep {
  moduleCode: TutorialModuleCode;
  route: string;
  selector: string;
  title: string;
  description: string;
}

const catalog: Record<TutorialModuleCode, Omit<TutorialStep, 'moduleCode'>[]> = {
  BASICS: [
    { route: '/', selector: '[data-tutorial="dashboard-overview"]', title: '这是你的主页', description: '队员在这里查看本学期出勤、请假和未归还物资，主席团可查看计分与时长，参观者可浏览队伍建设总览及训练、组织、物资和学期回顾。' },
    { route: '/', selector: '[data-tutorial="nav-inbox"]', title: '先看消息与待办', description: '需要你审批、归还或确认的事项会统一出现在这里；红色数字表示尚未阅读的消息。' },
    { route: '/manual', selector: '[data-tutorial="tutorial-restart"]', title: '按需打开新手教程', description: '需要复习时，打开“系统 → 用户手册”，点击页面顶部的“新手教程”即可从头查看当前岗位的操作指引。' },
  ],
  SELF_SERVICE: [
    { route: '/account', selector: '[data-tutorial="personal-measurements"]', title: '完善你的基础信息', description: '身份与住宿、身体尺寸、服装与鞋码全部选填。宿舍写明门牌号，政治面貌选择选项，民族按本人信息填写；身体尺寸使用厘米，体重使用千克，最多一位小数，袖长不分左右。衣服尺码同时显示身高与字母参考，鞋码使用欧码。基础信息可本人保存，选中书院后自动保存，两者均无需审批。' },
    { route: '/', selector: '[data-tutorial="dashboard-leave"]', title: '在线请假与补交', description: '从常规训练请假或备赛训练请假分别选择本人名单内已发布且仍开放的场次。训练开始后或日期已过仍可补交，关闭、封账或取消后停止提交。预备役无需先加入分队：常规训练已入分队交给分队长，未入分队交给刀手；备赛请假与销假均由主席团级别账号审批。暂缺有效审批人也可先提交等待处理。' },
    { route: '/', selector: '[data-tutorial="dashboard-asset-request"]', title: '按资格申请借用物资', description: '普通申请限礼服，有效特殊授权内可申请其他可借物资。归还日期默认不设置，也不自动催还；勾选设置日期后默认填入 30 天后，可调整。借用后可自行提交归还申请。' },
    { route: '/asset-return', selector: '[data-tutorial="asset-return-panel"]', title: '从物资归还办理自主归还', description: '物资汇总用于查库存，物资借用用于申请与查询审批进度。领取后的物资在物资归还中查看，点击“申请归还”提交数量；全部归还后可在“归还历史”查询。' },
    { route: '/', selector: '[data-tutorial="nav-scoring"]', title: '查看本人任务安排与考勤', description: '在“志愿计分”中选择“我的考勤”，查看本人所属备赛小组和已登记记录。“我的任务安排”列出本人未封账任务的类别、日期、集合时间、地点和说明；只有发布时被勾选的队员进入本场任务名单。任务不使用训练请假流程，已取消场次不计入统计。' },
  ],
  SQUAD_MEMBER: [
    { route: '/', selector: '[data-tutorial="nav-team-management"]', title: '从队伍管理进入我的分队', description: '在“我的分队”可申请入队或退队。队长直接配置后立即入队，待处理入队申请会一并结束。同一学期只能保留一个有效分队。' },
  ],
  SQUAD_CAPTAIN: [
    { route: '/', selector: '[data-tutorial="nav-team-management"]', title: '直接配置分队成员', description: '在“队伍管理 → 分队管理”点“添加预备役”，可把有权限管理的队员加入目标分队。分队长管理本人分队，刀手和主席团可配置全队分队。入队、退队申请和队员状态也在这里查看。' },
    { route: '/squads', selector: '[data-tutorial="squad-directory"]', title: '分队范围自动隔离', description: '普通分队长只看到本人带领的分队；多名并列分队长拥有相同的分队管理地位。' },
  ],
  LEAVE_APPROVAL: [
    { route: '/', selector: '[data-tutorial="nav-leaves"]', title: '处理权限范围内的请假', description: '备赛训练的请假与销假仅由主席团级别账号审批。常规训练的预备役已入分队交由分队长，未入分队仅由刀手审批；正式役沿用刀手审批。申请人不能自批，暂缺审批人的预备役申请会在配置后自动进入待办。' },
    { route: '/', selector: '[data-tutorial="nav-batch"]', title: '重复审批可以批量办理', description: '批量工作台支持统一批准或驳回，并逐条执行权限、计分和审计校验。' },
  ],
  TRAINING_MANAGEMENT: [
    { route: '/', selector: '[data-tutorial="nav-calendar"]', title: '在日程中心发布训练和任务', description: '日程中心有“新建训练”和“新建任务”两个入口。发布后的出勤分别从“训练考勤”和“任务考勤”核对。' },
    { route: '/', selector: '[data-tutorial="nav-team-management"]', title: '从队伍管理进入备赛小组', description: '在“备赛小组”可以搜索、按状态筛选、调整成员及归档恢复。归档后可封存或删除，按钮提供 3 秒撤销时间。封存后只读，删除小组时保留已发布训练历史。' },
    { route: '/training-groups', selector: '[data-tutorial="training-group-overview"]', title: '查看小组与成员，再发布训练', description: '使用中小组的队员人数会去重。支持跨中队、跨组别选人，队员可加入多个小组。卡片的“发布特殊训练”会打开日程中心的新建窗口并预选该小组。修改小组不影响已发布的场次。' },
    { route: '/calendar', selector: '[data-tutorial="calendar-new-publication"]', title: '按类型填写和预览', description: '“新建训练”默认批量，也可选择单日。系统按参训身份和训练类型带入时长，点击日历时间格后从所选时间起算。核对当天的结束时间、名单和排期冲突后再发布。“新建任务”单独设置任务类型和人员。' },
    { route: '/task-attendance', selector: '.session-layout', title: '核对任务名单和封账时间', description: '任务关闭前可点“调整人员”，预览增减名单后确认保存。已有考勤或关联请假的队员须保留。在“系统设置 → 考勤自动处理”设置任务时限。自动关闭时，按最新名单将未登记者补为正常出任务。封账后考勤锁定，学期结算前修改分值会重算分数。' },
    { route: '/training-attendance', selector: '.session-layout', title: '调整本场训练人员', description: '选择一场仍开放的训练，点“调整人员”增减队员。核对“预览变动”中的增减名单和转入请假后再保存。已有考勤或关联请假的队员须保留。批量发布的训练可逐场调整。' },
    { route: '/training-attendance', selector: '[data-tutorial="training-history"]', title: '核对训练场次与封账历史', description: '打开“显示已关闭场次”可复核待封账训练。详情中可核对计划关闭和封账时间。管理员保存新时限会立即检查已有训练，待审批请假或销假会暂缓封账。手动封账可在 3 秒内撤销，封账后点“封账历史”查询。' },
    { route: '/', selector: '[data-tutorial="nav-scoring"]', title: '登记职责范围内计分', description: '在“我的考勤”登记职责范围内的事项。预设分值由制度确定，“其他”只接受负数并要求填写原因。场次考勤在封账时正式入账。' },
  ],
  UNIFORM_REVIEW: [
    { route: '/', selector: '[data-tutorial="nav-asset-borrow"]', title: '在物资借用审批申请', description: '后勤组全员可审批礼服及特殊授权内提交的其他物资申请，批准不等于已领取。申请资格在审批时重新核验；归还申请移至独立的物资归还页面，实际入库由组长办理。' },
    { route: '/asset-borrow', selector: '[data-tutorial="asset-request-panel"]', title: '申请、审批和出库分开记录', description: '在这里核对申请人、规格、数量、用途和库存。只有实际领取后才应登记出库。' },
    { route: '/asset-return', selector: '[data-tutorial="asset-return-panel"]', title: '单独办理归还审批', description: '物资归还集中显示归还申请与未归还借用单。普通后勤组员可批准或驳回归还申请，由组长核对实物后入库。' },
  ],
  UNIFORM_DISPATCH: [
    { route: '/asset-borrow', selector: '[data-tutorial="asset-request-panel"]', title: '后勤组组长负责实际出库', description: '在物资借用办理实际出库。点击出库后有 3 秒撤销时间，届满再核验借用资格、扣减库存并生成借用单；直接对待审批申请出库时，会自动批准后再出库。特殊授权到期或撤销后的非礼服申请不能继续出库。' },
  ],
  INVENTORY_MANAGEMENT: [
    { route: '/asset-return', selector: '[data-tutorial="asset-return-panel"]', title: '库存与归还分别办理', description: '物资汇总保留库存维护、借用权限和共享备注。物资归还集中办理归还入库、调整期限、发送催还信息及查询归还历史，无需下滑穿过库存目录。' },
    { route: '/assets', selector: '[data-tutorial="asset-actions"]', title: '批量暂停或恢复借用', description: '在借用权限设置中进入批量暂停／恢复，勾选多个类别或规格，预览影响后统一保存。整个类别包含其独立规格规则；恢复时还原各自范围。单规格可在库存明细的下拉栏直接保存借用状态。' },
    { route: '/assets', selector: '[data-tutorial="asset-inventory"]', title: '按账号管理库存显示', description: '库存明细支持搜索、首字母、创建时间及自定义排序。自定义模式点击编辑后拖动卡片并保存。个人置顶与顺序保存在账号内；主席团和现任后勤组长可设置全置顶及公共顺序，全置顶固定在个人置顶之前。' },
    { route: '/assets', selector: '[data-tutorial="asset-actions"]', title: '先预览借用权限影响', description: '主席团和后勤组长可按类别或规格配置在队身份、组别、具体职务及个人例外，勾选项取并集；仅刀手可借时只勾刀手。先预览，再保存，修改原因选填。' },
    { route: '/assets', selector: '[data-tutorial="asset-actions"]', title: '特殊情况设置临时授权', description: '特殊借用授权默认全队、从今天起连续 7 天（含首尾日期），也可选择一名队员及自定义起止日期。授权内可申请全部可借物资，覆盖普通范围、个人禁止和暂停借用；审批和出入库仍须相应岗位职权。多条有效授权重叠时，撤销一条后其他授权仍可生效。' },
    { route: '/assets', selector: '[data-tutorial="asset-actions"]', title: '先选合适的库存管理方式', description: '维护库存台账可建立按规格数量借还、逐件编号借还或消耗品数量管理的类别。消耗品直接登记消耗，不设分批归还。' },
    { route: '/assets', selector: '[data-tutorial="asset-inventory"]', title: '库存首页先看概览', description: '卡片展示类别、可用量及版型摘要；点“查看规格”打开详情，避免尺码较多时占满首页。借出、归还和库存更正仍会留下流水。' },
    { route: '/assets', selector: '[data-tutorial="asset-open-specs"]', title: '打开规格与备注', description: '点击此按钮可查看男款、女款、通用和待核验规格。新入库物资版型不确定时也可选“待核验”；共享备注在对应规格里查看和处理。' },
    { route: '/assets', selector: '[data-tutorial="asset-specs-detail"]', title: '在详情中调整管理类型', description: '可按版型筛选或搜索尺码、编号，也可点击“修改管理类型”调整流转方式和版型区分。保存前有 5 秒撤销时间；混合规格只转移已核对的可用件数。' },
    { route: '/assets', selector: '[data-tutorial="asset-specs-detail"]', title: '在规格行直接保存借用状态', description: '主席团和现任后勤组长可选择“启用借用”或“暂停借用”，点击该行“保存”。启用保留原范围和个人例外；类别级暂停仍须先恢复类别规则。完整的身份、组别、职务及名单配置继续在借用权限设置办理。' },
  ],
  PUBLICITY_ASSETS: [
    { route: '/asset-borrow', selector: '[data-tutorial="asset-actions"]', title: '在物资借用经办活动物资', description: '活动宣教组可从物资借用批量登记非礼服借出；经办归还在物资归还办理，消耗品在物资汇总登记消耗。礼服仍必须走申请与后勤审批流程。' },
  ],
  MEMBER_MANAGEMENT: [
    { route: '/', selector: '[data-tutorial="nav-members"]', title: '队员管理独立使用', description: '在队员管理查看账号与身份统计、队员名录，新增队员或导入 Excel 花名册。架构设置用于纵览全队，中队档案另在中队管理维护。' },
    { route: '/members', selector: '[data-tutorial="member-actions"]', title: 'Excel 自动匹配基础信息', description: '先选择本批队员类型，再上传含姓名和学号的花名册。自动识别性别、联系方式、书院和尺码等选填列；衣服与裤子尺码匹配165至195预设；裤子支持L、175/80A和L / 32 / 175/80A，旧表头“裤码”仍可识别。预检核对匹配结果与留空原因；错误内容不影响其他有效资料，已有账号的空白或错误选填值保留原记录。' },
    { route: '/members', selector: '[data-tutorial="member-actions"]', title: '分开维护资料与职务', description: '“编辑资料”修改账号、书院、联系方式和基础信息。数值按厘米与千克填写，衣服与裤子尺码选择预设、鞋码选择欧码；旧记录可原样保留。“设置归属与职务”按当前学期调整身份、中队、组别及兼任职务。停用账号不会删除历史业务。' },
    { route: '/members', selector: '[data-tutorial="member-export"]', title: '按范围统计与导出人员信息', description: '勾选要导出的字段，选择全员、中队、分队或备赛小组和账号状态；查看人数与填写进度后，一键下载只含所选列的 Excel。' },
  ],
  ORGANIZATION_MANAGEMENT: [
    { route: '/organization', selector: '[data-tutorial="organization-overview"]', title: '先纵览全队组成', description: '架构设置展示当前学期人数、身份组成、主席团、职能组和中队下属训练分队。同一队员可同时属于中队和职能组，兼任职务只计一人。' },
    { route: '/squadrons', selector: '[data-tutorial="squadron-overview"]', title: '中队管理维护届别档案', description: '查看现役中队、当前架构人数和职务人数，搜索中队并查看成员。队伍配置维护名称、备注和当前归属；归档只停止新的归属，保留历史记录。' },
    { route: '/members', selector: '[data-tutorial="member-actions"]', title: '队员管理维护归属与职务', description: '在名单中使用“设置归属与职务”调整身份、中队、组别和兼任职务；保留按组别、身份和账号等级限制职务的选择方式。' },
    { route: '/', selector: '[data-tutorial="nav-team-management"]', title: '再建立训练分队', description: '在“队伍管理 → 分队管理”建立训练分队。分队隶属于目标预备役中队，可设置多名并列分队长。系统管理员可以查看全部分队。' },
  ],
  REPORT_EXPORT: [
    { route: '/', selector: '[data-tutorial="nav-reports"]', title: '按学期与结算版本导出', description: '选择已结算学期后，可切换原始结算和历次版本，按版本导出志愿时长或全队综合表。有全队导出和计分管理权限的管理员可在最新结果中预览重算，核对差异后输入“确认重算”生成新版本，保留原始结果和流水。' },
    { route: '/reports', selector: '[data-tutorial="report-export"]', title: '导出前先选择学期', description: '报送时长时，在“志愿时长”中选择书院，核对人数和小时数后单独导出。未结算时只显示预计时长。综合表和请假记录始终导出全队。' },
    { route: '/', selector: '[data-tutorial="nav-settings"]', title: '定期进行业务备份', description: '系统设置可导出不含密码摘要的业务快照。完整数据库备份应保存在受保护的位置。' },
  ],
  SEMESTER_MANAGEMENT: [
    { route: '/', selector: '[data-tutorial="nav-transition"]', title: '换届使用专用安全向导', description: '核对人员去向、主部门和学期职务后，先创建待启用学期。在“学期档案”处理待审请销假和未封账场次，核对时长、完成旧学期封账后再启用。' },
    { route: '/settings/volunteer-policy', selector: '[data-tutorial="task-scoring-settings"]', title: '分别保存计分设置', description: '八个分类各自保存。正数加分，负数减分，0 不计分。修改分值并保存会更新进行中或结算复核中学期的相关记录，包括已封账场次。手填调整和已撤销记录保持原样。请假分值与“训练默认信息设置”同步。' },
    { route: '/', selector: '[data-tutorial="nav-settings"]', title: '结算与封账在系统设置中完成', description: '先进入结算复核，确认结果后封账；封账后的学期只读，防止历史数据被误改。' },
  ],
  AUDIT_REVIEW: [
    { route: '/', selector: '[data-tutorial="nav-developer"]', title: '查看平台运行信息', description: '在“开发者中心 → 服务概览”点“立即检查”查看接口耗时和运行状态。“解锁调整”仅可修改自动检查频率、超时和慢响应阈值。预览差异并勾选确认后保存。' },
    { route: '/', selector: '[data-tutorial="nav-audit"]', title: '关键操作均可审计', description: '可以按模块、操作人和对象查询安全、请假、队员、物资及换届操作。' },
  ],
};

export function tutorialSteps(moduleCodes: TutorialModuleCode[]) {
  return moduleCodes.flatMap((moduleCode) =>
    (catalog[moduleCode] ?? []).map((step) => ({ ...step, moduleCode })),
  );
}
