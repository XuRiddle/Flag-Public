<script setup lang="ts">
import { computed, ref } from 'vue';
import { authToken, downloadUrl, hasCapability, isObserver, session } from '../api';

const canDownload = computed(() => !isObserver.value && hasCapability('report.export')
  && (session.user?.globalCapabilities ?? session.user?.capabilities ?? []).includes('business.snapshot.export'));
const downloading = ref(false);
const error = ref('');

async function downloadSnapshot() {
  if (downloading.value || !canDownload.value) return;
  downloading.value = true;
  error.value = '';
  try {
    const response = await fetch(downloadUrl('/reports/backup.json'), { headers: { Authorization: `Bearer ${authToken()}` } });
    if (!response.ok) throw new Error('数据快照生成失败');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `国旗队业务数据快照-${new Date().toLocaleDateString('sv-SE')}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '数据快照生成失败';
  } finally {
    downloading.value = false;
  }
}
</script>

<template>
  <section id="data-protection" class="settings-lower" aria-label="数据保护">
    <article class="panel data-protection-card">
      <h3>业务数据快照</h3>
      <p>用于核对人员与任职、场次名单、请销假、考勤、计分版本及物资流水。含个人资料，不含密码摘要，无法用来恢复整个系统。</p>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <button v-if="canDownload" class="primary-button" type="button" :disabled="downloading" @click="downloadSnapshot">
        {{ downloading ? '正在生成…' : '下载 JSON 快照' }}
      </button>
      <small v-else>需要统计导出和全队业务快照权限。</small>
    </article>
    <article class="panel docker-storage-card">
      <h3>完整数据库备份</h3>
      <p>升级或恢复系统前，请由维护人员在数据库所在环境完成备份，并用独立数据库验证还原结果。备份含登录凭据摘要，请限制访问。</p>
      <details>
        <summary>本地 Docker 备份</summary>
        <code>.\scripts\backup-database.ps1</code>
        <small>在项目根目录运行。SQL 文件和 SHA-256 校验文件默认存入 backups 文件夹，仅覆盖本地 Docker 中的数据库。</small>
      </details>
    </article>
  </section>
</template>

<style scoped>
.settings-lower > article { min-width: 0; }
.settings-lower h3 { margin: 0 0 12px; font-family: var(--display-font); }
.settings-lower article > p:not(.alert), .docker-storage-card small { font-size: 13px; line-height: 1.6; color: var(--muted); }
.docker-storage-card code {
  display: block;
  margin: 10px 0;
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: all;
  background: var(--navy-100);
  color: var(--ink);
}
</style>
