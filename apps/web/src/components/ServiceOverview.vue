<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { IconActivity, IconCalendarCheck, IconDatabase, IconExternalLink, IconLock, IconMail,
  IconRefresh, IconServer, IconSettings, IconShieldCheck } from '@tabler/icons-vue';
import { api, ApiError, session } from '../api';
import { canViewTrainingSchedule } from '../view-access';
import { formatChineseDateTime } from '../date-display';
import { checkPublicApis, formatBytes, formatUptime, intervalLabel, type CheckResult, type MonitorSettings,
  type ServiceOverview } from '../developer-monitor';
import MonitorSettingsDialog from './MonitorSettingsDialog.vue';

const overview = shallowRef<ServiceOverview>();
const checks = ref<CheckResult[]>([]);
const checking = ref(false);
const editing = ref(false);
const error = ref('');
const notice = ref('');
const lastCheck = ref('');
const settings = computed(() => overview.value?.monitor);
const encrypted = window.location.protocol === 'https:';
const origin = window.location.origin;
const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
const termNames: Record<string, string> = { ACTIVE: '进行中', REVIEW: '结算复核', DRAFT: '待启用', CLOSED: '已封账' };
const failed = computed(() => checks.value.some(row => !['正常','响应慢'].includes(row.state)));
const warning = computed(() => checks.value.some(row => row.state === '响应慢') || (!encrypted && !local)
  || Boolean(overview.value?.mail.todayExceptions || overview.value?.database.standby));
const status = computed(() => {
  if (checking.value) return '检查中';
  if (error.value || failed.value) return '检查异常';
  if (!overview.value) return '等待检查';
  return warning.value ? '需留意' : '检查通过';
});
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: AbortController | undefined;
let disposed = false;

function schedule() {
  clearTimeout(timer);
  if (disposed || editing.value || document.hidden || !settings.value?.intervalSeconds) return;
  timer = setTimeout(inspect, settings.value.intervalSeconds * 1000);
}

async function inspect() {
  if (checking.value || disposed || editing.value || document.hidden) return;
  clearTimeout(timer);
  const controller = new AbortController();
  pending = controller;
  checking.value = true;
  error.value = '';
  // Keep the overview fetch itself recoverable even after a very short probe timeout was selected.
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const data = await api<ServiceOverview>('/developer/overview', { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timeout);
    if (pending !== controller) return;
    if (!data.monitor || !data.runtime || !data.database || !data.attendance || !data.mail) {
      throw new Error('Missing overview');
    }
    const results = await checkPublicApis(data.monitor, controller.signal);
    if (pending !== controller) return;
    overview.value = data;
    checks.value = results;
    lastCheck.value = formatChineseDateTime(data.serverTime);
  } catch (reason) {
    if (pending !== controller) return;
    if (reason instanceof ApiError && [401,403].includes(reason.status)) {
      overview.value = undefined;
      checks.value = [];
      lastCheck.value = '';
      error.value = '当前账号无法读取服务概览。';
    } else {
      error.value = (controller.signal.aborted ? '服务概览请求超时。' : '服务概览读取失败。')
        + (overview.value ? '下方保留上次检查结果。' : '请稍后重试。');
    }
  } finally {
    clearTimeout(timeout);
    if (pending === controller) {
      pending = undefined;
      checking.value = false;
      schedule();
    }
  }
}

function stop() {
  clearTimeout(timer);
  pending?.abort();
  pending = undefined;
  checking.value = false;
}
function visibilityChanged() {
  if (document.hidden) stop();
  else if (!overview.value || settings.value?.intervalSeconds) void inspect();
}
function unlock() {
  if (checking.value || error.value || !settings.value) return;
  clearTimeout(timer);
  notice.value = '';
  editing.value = true;
}
function closeSettings(reload: boolean) {
  editing.value = false;
  if (reload) void inspect();
  else schedule();
}
function saved(result: MonitorSettings) {
  if (!overview.value) return;
  overview.value = { ...overview.value, monitor: result };
  notice.value = '检查设置已保存并重新锁定。';
  closeSettings(true);
}
onMounted(() => {
  document.addEventListener('visibilitychange', visibilityChanged);
  void inspect();
});
onBeforeUnmount(() => {
  disposed = true;
  document.removeEventListener('visibilitychange', visibilityChanged);
  stop();
});
</script>

<template>
  <section class="service-overview" aria-labelledby="developer-overview-heading">
    <div class="panel checks-panel">
      <header class="overview-header">
        <div class="heading-copy">
          <div class="heading-line">
            <h3 id="developer-overview-heading">服务概览</h3>
            <span class="health-badge" role="status" :class="{ muted: checking, bad: !checking && (error || failed), warn: !checking && !error && !failed && warning }">
              <span class="status-dot"></span>{{ status }}
            </span>
          </div>
          <p v-if="lastCheck">上次检查 {{ lastCheck }} · 北京时间</p>
        </div>
        <button type="button" class="primary-button featured-action" :disabled="checking" @click="inspect">
          <IconRefresh :size="17" aria-hidden="true" />{{ checking ? '正在检查…' : '立即检查' }}
        </button>
      </header>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <div v-if="overview" class="check-content">
        <div class="check-title">
          <h4><IconActivity aria-hidden="true" />接口检查</h4>
          <span class="protocol" :class="{ secure: encrypted, unencrypted: !local && !encrypted }">
            <IconShieldCheck v-if="encrypted" :size="15" aria-hidden="true" />
            {{ encrypted ? 'HTTPS 加密' : local ? '本地 HTTP' : 'HTTP 未加密' }}
          </span>
          <code>{{ origin }}</code>
        </div>
        <ul class="endpoint-list" aria-label="本站接口检查结果">
          <li v-for="item in checks" :key="item.path">
            <span class="endpoint-name">{{ item.name }}</span>
            <code><b>GET</b> {{ item.path }}</code>
            <span class="response">{{ item.status ? 'HTTP ' + item.status : '无响应' }}</span>
            <span class="latency">{{ item.ms }} ms</span>
            <span class="result" :class="item.state === '正常' ? 'ok' : item.state === '响应慢' ? 'warn' : 'bad'">
              <span class="status-dot"></span>{{ item.state }}
            </span>
          </li>
        </ul>
        <footer class="monitor-footer">
          <div><IconSettings :size="17" aria-hidden="true" />
            <span>{{ intervalLabel(overview.monitor.intervalSeconds) }}</span>
            <span>慢响应 ≥ {{ overview.monitor.slowMs }} ms</span>
            <span>超时 {{ overview.monitor.timeoutMs / 1000 }} 秒</span>
          </div>
          <button class="secondary-button compact" type="button" :disabled="checking || !!error" @click="unlock">
            <IconLock :size="16" aria-hidden="true" />解锁调整
          </button>
        </footer>
        <p v-if="notice" class="saved" role="status">{{ notice }}</p>
      </div>
    </div>

    <div v-if="overview" class="overview-grid">
      <article class="panel">
        <h4><IconServer aria-hidden="true" />后端运行
          <span class="tag">{{ overview.runtime.mode === 'production' ? '正式环境' : '演示环境' }}</span>
        </h4>
        <dl>
          <div><dt>服务</dt><dd>{{ overview.service }}</dd></div>
          <div><dt>连续运行</dt><dd>{{ formatUptime(overview.runtime.uptimeSeconds) }}</dd></div>
          <div><dt>Node.js</dt><dd>{{ overview.runtime.node }}</dd></div>
          <div><dt>进程常驻内存</dt><dd>{{ formatBytes(overview.runtime.rss) }}</dd></div>
          <div><dt>已用堆内存</dt><dd>{{ formatBytes(overview.runtime.heapUsed) }}</dd></div>
        </dl>
      </article>
      <article class="panel">
        <h4><IconDatabase aria-hidden="true" />数据库
          <span class="tag" :class="{ warn: overview.database.standby }">{{ overview.database.standby ? '备库' : '连接正常' }}</span>
        </h4>
        <dl>
          <div><dt>PostgreSQL {{ overview.database.major }}</dt><dd>{{ formatBytes(overview.database.bytes) }}</dd></div>
          <div><dt>概览查询耗时</dt><dd>{{ overview.database.queryMs }} ms</dd></div>
          <div><dt>连接池使用 / 总数</dt><dd>{{ overview.database.connections - overview.database.idle }} / {{ overview.database.connections }}</dd></div>
          <div><dt>等待连接</dt><dd>{{ overview.database.waiting }}</dd></div>
          <div><dt>数据库迁移</dt><dd :title="overview.migrations.latest">{{ overview.migrations.count }} 项 · 最新 {{ overview.migrations.latest?.split('_')[0] }}</dd></div>
        </dl>
      </article>
      <article class="panel">
        <h4><IconCalendarCheck aria-hidden="true" />考勤与排期
          <RouterLink v-if="canViewTrainingSchedule(session.user)" to="/training-schedule">查看排期<IconExternalLink :size="14" aria-hidden="true" /></RouterLink>
        </h4>
        <dl>
          <div><dt>{{ overview.semester ? termNames[overview.semester.status] || '当前学期' : '当前学期' }}</dt><dd>{{ overview.semester?.name || '暂无' }}</dd></div>
          <div><dt>今日及未来场次</dt><dd>{{ overview.upcomingSessions }} 场</dd></div>
          <div><dt>登记中 / 待封账</dt><dd>{{ overview.attendance.open }} / {{ overview.attendance.closed }} 场</dd></div>
          <div><dt>已到期关闭 / 封账</dt><dd>{{ overview.attendance.dueClose }} / {{ overview.attendance.dueSeal }} 场</dd></div>
          <div><dt>当前账号权限</dt><dd>{{ overview.capabilityCount }} 项</dd></div>
        </dl>
      </article>
      <article class="panel">
        <h4><IconMail aria-hidden="true" />邮件投递
          <span class="tag" :class="{ warn: overview.mail.todayExceptions }">{{ overview.mail.enabled ? '已启用' : '未启用' }}</span>
        </h4>
        <dl>
          <div><dt>今日投递尝试 / 限额</dt><dd>{{ overview.mail.todayAttempts }} / {{ overview.mail.dailyLimit }} 封</dd></div>
          <div><dt>预约待发</dt><dd>{{ overview.mail.scheduled }} 封</dd></div>
          <div><dt>排队 / 发送中</dt><dd>{{ overview.mail.queued }} / {{ overview.mail.sending }} 封</dd></div>
          <div><dt>今日失败或结果未知</dt><dd :class="{ warn: overview.mail.todayExceptions }">{{ overview.mail.todayExceptions }} 封</dd></div>
          <div><dt>最小投递间隔</dt><dd>{{ overview.mail.intervalMs / 1000 }} 秒</dd></div>
        </dl>
      </article>
    </div>

    <MonitorSettingsDialog v-if="editing && settings" :settings="settings" @close="closeSettings" @saved="saved" />
  </section>
</template>

<style scoped>
.service-overview { display: grid; min-width: 0; gap: var(--section-gap); font-variant-numeric: tabular-nums; container-type: inline-size; }
.overview-header, .heading-line, h4, .check-title, .monitor-footer, .monitor-footer > div, h4 a, .protocol, .result, .health-badge {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.overview-header, .monitor-footer { justify-content: space-between; gap: 10px 16px; }
h3, h4, p, ul, dl, dd { margin: 0; }
h3 { font-size: 18px; font-weight: 700; }
h4 { font-size: 15px; font-weight: 700; }
h4 > svg { color: var(--red-700); width: 19px; height: 19px; }
h4 a, .tag { margin-left: auto; font-size: var(--text-caption); font-weight: 600; color: var(--navy-900); gap: 4px; }
.tag, .health-badge, .protocol {
  border-radius: 99px; padding: 4px 9px; line-height: 1.4; background: var(--action-tint);
  font-size: var(--text-caption); font-weight: 600;
}
.health-badge, .protocol.secure { color: var(--success-copy); background: var(--success-surface, #e5f5ed); }
.health-badge.muted, .protocol { color: var(--muted); background: var(--action-tint); }
.warn, .protocol.unencrypted { color: var(--warning-copy); }
.health-badge.warn, .protocol.unencrypted { background: var(--warning-surface, #fbf1de); }
.bad { color: var(--danger-copy); }
.health-badge.bad { background: var(--danger-surface, #fcecee); }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.heading-copy p, .monitor-footer > div, code { font-size: var(--text-small); color: var(--muted); }
.heading-copy p { margin-top: 6px; }
.alert { margin-top: 14px; }
.check-title { gap: 8px 12px; margin-top: var(--section-gap); padding-top: var(--section-gap); border-top: 1px solid var(--line); }
code { overflow-wrap: anywhere; }
code b { color: var(--navy-900); }
.endpoint-list { list-style: none; margin-block: 10px; padding: 0; font-size: var(--text-body); }
.endpoint-list li { display: grid; grid-template-columns: minmax(80px,1fr) minmax(0,4fr) 90px 82px 96px; gap: 8px; padding-block: 12px; align-items: center; }
.endpoint-list li + li { border-top: 1px solid var(--line); }
.endpoint-name, .result { font-weight: 600; }
.response, .latency { text-align: right; }
.response { color: var(--muted); }
.result { justify-content: flex-end; font-size: var(--text-small); }
.result.ok, .saved { color: var(--success-copy); }
.monitor-footer { background: var(--action-tint); padding: 8px 12px; border-radius: var(--control-radius); }
.monitor-footer > div { gap: 6px 16px; color: var(--ink); }
.saved { font-size: var(--text-small); margin-top: 10px; }
.overview-grid { min-width: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--section-gap); }
article.panel { min-width: 0; margin: 0; }
dl { display: grid; margin-top: 14px; gap: 10px; }
dl > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; font-size: var(--text-small); }
dt { color: var(--muted); }
dd { color: var(--ink); font-weight: 600; overflow-wrap: anywhere; }
@container (min-width: 1290px) {
  .overview-grid { grid-template-columns: repeat(4, minmax(0,1fr)); }
}
@container (max-width: 650px) {
  .overview-grid { grid-template-columns: minmax(0,1fr); }
  .endpoint-list li { grid-template-columns: minmax(0,1fr) auto auto; row-gap: 6px; }
  .endpoint-list code { grid-row: 2; grid-column: 1 / -1; }
  .endpoint-list .response { grid-row: 3; text-align: left; font-size: var(--text-small); }
  .result { grid-column: 3; grid-row: 1; }
  .latency { grid-column: 2; grid-row: 1; }
}
@container (max-width: 500px) {
  .heading-copy { width: 100%; }
  .monitor-footer button { width: 100%; }
  .monitor-footer > div { gap: 8px 12px; }
  .monitor-footer svg { display: none; }
}
</style>
