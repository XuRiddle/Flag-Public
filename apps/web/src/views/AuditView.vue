<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { onMounted, reactive, ref } from 'vue';
import { IconSearch } from '@tabler/icons-vue';
import { api } from '../api';
import EmptyState from '../components/EmptyState.vue';

interface AuditLog {
  id: string; actorName: string | null; actorUsername: string | null;
  action: string; entityType: string; entityId: string | null;
  actionLabel: string; entityLabel: string; module: string;
  details: Record<string, unknown>; detailsSummary: string; createdAt: string;
}

interface AuditResult { items: AuditLog[]; total: number; limit: number; offset: number }

const logs = ref<AuditLog[]>([]);
const total = ref(0);
const loading = ref(true);
const error = ref('');
const filters = reactive({ search: '', module: '', action: '' });
const limit = 50;
const offset = ref(0);

const actionLabels: Record<string, string> = {
  'notification.image_settings.update': '调整邮件图片限制',
  'registration.submit': '提交注册申请', 'registration.resubmit': '修改并提交注册申请',
  'registration.approve': '批准注册并创建账号', 'registration.reject': '退回注册申请',
  'registration.reset': '重置申请密码', 'registration.settings': '调整注册设置',
  'auth.password_change': '修改密码', 'auth.account_locked': '账号临时锁定', 'auth.account_unlock': '解除账号锁定',
  'leave.create': '提交请假', 'leave.review': '审批请假', 'leave.cancel': '撤销请假',
  'member.create': '新建队员', 'member.batch_import': '导入队员', 'member.update': '修改队员',
  'member.password_reset': '重置队员密码',
  'attendance.batch_save': '保存考勤', 'attendance.session.auto_close': '自动保存并关闭考勤场次',
  'attendance.session.auto_finalize': '自动封账考勤场次', 'attendance.session.create': '新建训练场次',
  'attendance.automation.update': '调整考勤自动处理时间',
  'attendance.sessions.batch_create': '批量创建训练场次',
  'training.group.create': '创建备赛小组', 'training.group.update': '调整备赛小组',
  'attendance.session.update': '修改训练场次', 'attendance.session.cancel': '取消考勤场次',
  'attendance.task.roster.update': '调整任务人员',
  'attendance.training.roster.update': '调整训练人员',
  'attendance.session.delete': '彻底抹除考勤场次',
  'score_event.create': '新增计分',
  'asset.loan.create': '登记借出', 'asset.loan.return': '登记归还',
  'asset.loan.return_request.create': '提交归还申请', 'asset.loan.return_request.review': '审批归还申请', 'asset.loan.remind': '催促归还',
  'asset.loan_request.create': '提交礼服借用申请', 'asset.loan_request.review': '审批礼服借用申请',
  'asset.loan_request.cancel': '撤销礼服借用申请', 'asset.loan_request.dispatch': '礼服出库',
  'asset.loan.due_date_update': '调整归还期限',
  'asset.category.create': '新建物资类别', 'asset.category.update': '更新物资类别设置',
  'asset.category.rename': '重命名物资类别',
  'asset.variant.create': '新建物资规格', 'asset.variant.reclassify': '迁移旧规格库存版型',
  'asset.category_proposal.create': '提交新增物资类别申请',
  'asset.category_proposal.review': '审批新增物资类别申请',
  'asset.variant.update': '修改物资规格', 'asset.variant.note.create': '发布物资备注',
  'asset.variant.note.complete': '完成物资备注',
  'asset.stock.adjust': '调整库存', 'asset.consume': '登记物资消耗',
  'organization.squadron.create': '创建中队', 'organization.squadron.update': '修改中队',
  'organization.member.update': '调整队员组织信息',
  'organization.squad.create': '创建分队', 'organization.squad.update': '修改分队',
  'organization.squad.invite': '邀请加入分队', 'organization.squad.apply': '申请加入分队',
  'organization.squad.join.accept': '同意加入分队', 'organization.squad.join.reject': '驳回加入分队',
  'organization.squad.join.cancel': '撤回入队请求', 'organization.squad.exit.apply': '申请退出分队',
  'organization.squad.exit.approve': '同意退出分队', 'organization.squad.exit.reject': '驳回退出分队',
  'organization.squad.member.kick': '移出分队队员',
  'semester.create': '创建学期', 'semester.activate': '启用学期',
  'semester.review_start': '进入结算复核', 'semester.review_cancel': '退出结算复核',
  'semester.close': '完成学期封账',
  'semester.recalculate': '生成学期重算版本',
  'developer.monitor.update': '修改服务检查设置',
  'scoring.policy.update': '修改志愿时长制度',
  'semester.transition.apply': '执行换届初始化',
  'approval_relations.batch_save': '批量设置审批关系',
  'report.leaves.export': '导出请假记录', 'report.semester.export': '导出学期综合工作簿',
  'report.volunteer_hours.export': '导出志愿时长表',
  'business.snapshot.export': '导出业务数据快照',
};
const moduleLabels: Record<string, string> = {
  notification: '通知与催办', developer: '开发者', scoring: '计分制度',
  registration: '队员注册',
  auth: '账号安全', member: '队员账号', approval_relations: '旧版审批关系',
  organization: '队伍建设', leave: '请假', attendance: '考勤', training: '备赛小组', score_event: '计分',
  asset: '物资', semester: '学期', report: '统计导出', business: '数据备份',
};

async function load(reset = false) {
  if (reset) offset.value = 0;
  loading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset.value) });
    if (filters.search.trim()) params.set('search', filters.search.trim());
    if (filters.module) params.set('module', filters.module);
    if (filters.action) params.set('action', filters.action);
    const result = await api<AuditResult>(`/admin/audit-logs?${params}`);
    logs.value = result.items;
    total.value = result.total;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '操作日志加载失败';
  } finally {
    loading.value = false;
  }
}

const auditDateFields: Record<string, string> = {
  trainingDate: '训练日期', sessionDate: '场次日期', occurredOn: '发生日期', startsOn: 'startsOn', endsOn: 'endsOn',
};
const auditTimeFields: Record<string, string> = { lockedUntil: '锁定截止时间' };

function auditDateValue(key: string, value: string) {
  if (Object.hasOwn(auditDateFields, key)) return formatChineseDate(value, value);
  if (Object.hasOwn(auditTimeFields, key)) return formatChineseDateTime(value, { fallback: value });
  return value;
}

function detailText(details: Record<string, unknown>) {
  const entries = Object.entries(details ?? {});
  if (!entries.length) return '无附加信息';
  return entries.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : auditDateValue(key, String(value))}`).join('；');
}

function detailSummary(summary: string, details: Record<string, unknown>) {
  const localized = new Map<string, string>();
  for (const [key, value] of Object.entries(details ?? {})) {
    const label = auditDateFields[key] ?? auditTimeFields[key];
    if (label && typeof value === 'string') localized.set(`${label}：${value}`, `${label}：${auditDateValue(key, value)}`);
  }
  return summary.split('；').map((segment) => localized.get(segment) ?? segment).join('；');
}

function previousPage() {
  offset.value = Math.max(0, offset.value - limit);
  void load();
}

function nextPage() {
  if (offset.value + limit >= total.value) return;
  offset.value += limit;
  void load();
}

onMounted(() => load());
</script>

<template>
  <PageHeading eyebrow="系统审计" title="操作日志" />
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <section class="panel audit-panel">
    <form class="audit-toolbar" @submit.prevent="load(true)">
      <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="filters.search" aria-label="搜索操作日志" placeholder="搜索操作人、账号、对象或摘要" /></label>
      <select v-model="filters.module" aria-label="业务模块"><option value="">全部模块</option><option v-for="(label, value) in moduleLabels" :key="value" :value="value">{{ label }}</option></select>
      <select v-model="filters.action" aria-label="操作类型"><option value="">全部操作</option><option v-for="(label, value) in actionLabels" :key="value" :value="value">{{ label }}</option></select>
      <button class="primary-button" type="submit">筛选</button>
      <span class="muted">共 {{ total }} 条</span>
    </form>
    <div v-if="loading" class="loading-panel compact">正在读取操作日志…</div>
    <EmptyState v-else-if="!logs.length" title="没有匹配的操作日志" description="调整筛选条件后再试一次。" />
    <template v-else>
      <div class="data-table-wrap audit-table-wrap"><table class="data-table audit-table"><thead><tr><th>操作时间</th><th>操作人</th><th>操作</th><th>对象</th><th>操作摘要</th></tr></thead><tbody><tr v-for="log in logs" :key="log.id"><td>{{ formatChineseDateTime(log.createdAt) }}</td><td><strong>{{ log.actorName || '系统' }}</strong><small>{{ log.actorUsername || '自动任务' }}</small></td><td><strong>{{ log.actionLabel || actionLabels[log.action] || log.action }}</strong><small>{{ moduleLabels[log.module] || log.module }} · {{ log.action }}</small></td><td><strong>{{ log.entityLabel || log.entityType }}</strong><small>{{ log.entityId || '批量 / 无对象编号' }}</small></td><td class="audit-details" :title="detailText(log.details)">{{ log.detailsSummary ? detailSummary(log.detailsSummary, log.details) : detailText(log.details) }}</td></tr></tbody></table></div>
      <div class="audit-pagination"><span>第 {{ Math.floor(offset / limit) + 1 }} 页</span><div><button class="secondary-button" type="button" :disabled="offset === 0" @click="previousPage">上一页</button><button class="secondary-button" type="button" :disabled="offset + limit >= total" @click="nextPage">下一页</button></div></div>
    </template>
  </section>
</template>
