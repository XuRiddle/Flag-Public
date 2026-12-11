<script setup lang="ts">
import { ref } from 'vue';
import { authToken, downloadUrl, isObserver } from '../api';

const downloading = ref(false);
const error = ref('');

async function downloadSnapshot() {
  if (downloading.value || isObserver.value) return;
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
      <h3>下载业务数据快照</h3>
      <p>导出账号资料（不含密码摘要）、学期、请假、考勤、计分和物资流水，适合日常留档检查。</p>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <button v-if="!isObserver" class="primary-button" type="button" :disabled="downloading" @click="downloadSnapshot">
        {{ downloading ? '正在生成…' : '下载 JSON 快照' }}
      </button>
    </article>
    <article class="panel docker-storage-card">
      <h3>完整数据库备份</h3>
      <p>完整备份包含登录凭据摘要。请在项目目录运行备份脚本，并将备份保存在受保护的本机磁盘。</p>
      <code>powershell -ExecutionPolicy Bypass -File .\scripts\backup-database.ps1</code>
      <small>备份默认保存在项目的 backups 文件夹。</small>
    </article>
  </section>
</template>

<style scoped>
.settings-lower > article { min-width: 0; }
.data-protection-card > p, .docker-storage-card > p, .docker-storage-card small { font-size: 13px; }
</style>
