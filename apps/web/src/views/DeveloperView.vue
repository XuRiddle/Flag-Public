<script setup lang="ts">
import { formatChineseDateTime } from '../date-display';
import { onMounted, ref } from 'vue';
import { IconCode, IconHeartbeat, IconShieldCheck } from '@tabler/icons-vue';
import { api, session } from '../api';
interface Overview { status: string; serverTime: string; service: string; migrations: { count: number; latest: string }; semester: { name: string; status: string } | null; upcomingSessions: number; capabilityCount: number }
const overview = ref<Overview | null>(null), error = ref(''), loading = ref(false);
async function load() {
  loading.value = true; error.value = '';
  try { overview.value = await api<Overview>('/developer/overview'); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '开发者信息读取失败'; }
  finally { loading.value = false; }
}
onMounted(load);
</script>
<template>
  <section class="page-heading-row"><div><p class="eyebrow">平台开发与维护</p><h2>开发者中心</h2><p>查看系统运行信息，核对成员视角的训练与任务排期。</p></div><button class="secondary-button" :disabled="loading" @click="load">{{ loading ? '正在刷新…' : '刷新信息' }}</button></section>
  <p v-if="error" class="alert error" role="alert">{{ error }}</p>
  <section class="panel developer-identity"><IconCode :size="36" aria-hidden="true" /><div><span class="developer-title">平台开发者</span><h3>{{ session.user?.displayName }}</h3><p>系统权限级别：开发者 · 队务权限与系统身份分别管理</p></div></section>
  <div v-if="loading && !overview" class="loading-panel">正在核对服务信息…</div>
  <section v-if="overview" class="developer-grid" aria-label="开发者信息栏目">
    <article class="panel"><h3><IconHeartbeat aria-hidden="true" />服务状态</h3><dl><div><dt>API 与数据库</dt><dd>连接正常</dd></div><div><dt>服务</dt><dd>{{ overview.service }}</dd></div><div><dt>核对时间</dt><dd>{{ formatChineseDateTime(overview.serverTime) }}（北京时间）</dd></div></dl></article>
    <article class="panel"><h3><IconShieldCheck aria-hidden="true" />权限与版本记录</h3><dl><div><dt>系统级别</dt><dd>DEVELOPER</dd></div><div><dt>当前队务能力</dt><dd>{{ overview.capabilityCount }} 项</dd></div><div><dt>数据库迁移</dt><dd>{{ overview.migrations.count }} 项 · {{ overview.migrations.latest }}</dd></div></dl></article>
    <article class="panel"><h3>当前队务</h3><dl><div><dt>活动学期</dt><dd>{{ overview.semester?.name || '暂无活动学期' }}</dd></div><div><dt>未来训练与任务</dt><dd>{{ overview.upcomingSessions }} 场</dd></div></dl><RouterLink class="primary-button" to="/training-schedule">查看成员排期页</RouterLink></article>
  </section>
</template>
<style scoped>
.developer-identity { display: flex; align-items: center; gap: 20px; margin-bottom: 20px; color: var(--ink); }
.developer-identity h3 { margin: 10px 0 6px; }.developer-identity p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.7; }
.developer-title { display: inline-flex; padding: 5px 12px; border: 1px solid var(--control-border); border-radius: 20px; font-size: 13px; color: var(--ink); background: var(--action-tint); }
.developer-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 18px; }.developer-grid .panel { min-width: 0; }
.developer-grid h3 { display: flex; align-items: center; gap: 8px; font-size: 16px; }.developer-grid h3 svg { width: 20px; height: 20px; }
.developer-grid dl { display: grid; gap: 18px; margin: 22px 0; }.developer-grid dt { color: var(--muted); font-size: 12px; }.developer-grid dd { margin: 5px 0 0; overflow-wrap: anywhere; font-size: 14px; line-height: 1.6; color: var(--ink); }
@media(max-width:1000px) { .developer-grid { grid-template-columns: 1fr; } }
</style>
