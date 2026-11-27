<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '../api';

const props = defineProps<{
  semesters: Array<{ id: string; name: string; status: string }>;
  selectedSemesterId: string;
}>();
interface CleanupPreview {
  revision: string;
  leaveCount: number;
  cancellationCount: number;
  retainedCount: number;
  semesters: Array<{ id: string; name: string; leaveCount: number; retainedCount: number }>;
}
const scope = ref<'selected' | 'all_closed'>('selected');
const preview = ref<CleanupPreview | null>(null);
const busy = ref('');
const error = ref('');
const message = ref('');
const exportId = ref('');
const backupSaved = ref(false);
const confirmation = ref('');
const confirmationText = '删除已封账请假历史';
let requestVersion = 0;
const selectedSemester = computed(() => props.semesters.find((item) => item.id === props.selectedSemesterId));
const canPreview = computed(() => scope.value === 'all_closed'
  ? props.semesters.some((item) => item.status === 'CLOSED') : selectedSemester.value?.status === 'CLOSED');
const selection = computed(() => ({ scope: scope.value, ...(scope.value === 'selected' ? { semesterId: props.selectedSemesterId } : {}) }));
const canDelete = computed(() => preview.value?.leaveCount && exportId.value && backupSaved.value && confirmation.value === confirmationText && !busy.value);

function reset() {
  requestVersion++;
  preview.value = null;
  exportId.value = '';
  backupSaved.value = false;
  confirmation.value = '';
  busy.value = '';
  error.value = '';
  message.value = '';
}
watch([scope, () => props.selectedSemesterId], reset);

async function loadPreview() {
  reset();
  if (!canPreview.value) return;
  const version = requestVersion;
  busy.value = 'preview';
  try {
    const result = await api<CleanupPreview>(`/reports/leave-history/preview?${new URLSearchParams(selection.value)}`);
    if (version === requestVersion) preview.value = result;
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '清理预览加载失败';
  } finally {
    if (version === requestVersion) busy.value = '';
  }
}

async function downloadBackup() {
  if (!preview.value?.leaveCount || busy.value) return;
  const version = requestVersion;
  busy.value = 'export';
  error.value = '';
  exportId.value = '';
  backupSaved.value = false;
  confirmation.value = '';
  try {
    const backup = await api<{ exportId: string; exportedAt: string; preview: CleanupPreview; tables: unknown }>('/reports/leave-history/export', {
      method: 'POST', body: JSON.stringify({ ...selection.value, revision: preview.value.revision }),
    });
    if (version !== requestVersion) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `已封账请假历史备份-${backup.exportedAt.slice(0, 10)}-${backup.exportId.slice(0, 8)}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    exportId.value = backup.exportId;
    message.value = '已发起备份下载，请确认文件已成功保存，再填写下方清理确认。';
  } catch (reason) {
    if (version === requestVersion) error.value = reason instanceof Error ? reason.message : '备份下载失败';
  } finally {
    if (version === requestVersion) busy.value = '';
  }
}

async function purge() {
  if (!canDelete.value || !preview.value) return;
  const version = requestVersion;
  busy.value = 'purge';
  error.value = '';
  try {
    const result = await api<{ message: string }>('/reports/leave-history/purge', {
      method: 'POST', body: JSON.stringify({ ...selection.value, revision: preview.value.revision, exportId: exportId.value, backupSaved: backupSaved.value, confirmation: confirmation.value }),
    });
    if (version !== requestVersion) return;
    reset();
    message.value = result.message;
  } catch (reason) {
    if (version === requestVersion) {
      exportId.value = '';
      backupSaved.value = false;
      error.value = reason instanceof Error ? reason.message : '清理失败，请重新预览';
    }
  } finally {
    if (version === requestVersion) busy.value = '';
  }
}
</script>

<template>
  <section class="panel leave-history-cleanup" aria-labelledby="leave-cleanup-heading">
    <div class="panel-heading"><div><p class="eyebrow">学期维护</p><h3 id="leave-cleanup-heading">清理已封账请假历史</h3></div></div>
    <p class="cleanup-description">仅清理已封账学期的已办结请假、关联销假和审批关系；考勤、计分流水、结算结果及操作日志保留。清理后站内无法恢复，请先导出并妥善保存备份。</p>
    <div class="cleanup-toolbar">
      <label class="field-label"><span>清理范围</span><select v-model="scope" :disabled="Boolean(busy)"><option value="selected">所选学期：{{ selectedSemester?.name ?? '请先选择学期' }}</option><option value="all_closed">全部已封账学期</option></select></label>
      <button class="secondary-button" type="button" :disabled="!canPreview || Boolean(busy)" @click="loadPreview">{{ busy === 'preview' ? '正在预览…' : '预览清理范围' }}</button>
    </div>
    <p v-if="!canPreview" class="cleanup-description">{{ scope === 'selected' ? '当前所选学期尚未封账，不能清理。可在上方切换学期，或选择全部已封账学期。' : '目前没有已封账学期。' }}</p>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <p v-if="message" class="alert success" role="status">{{ message }}</p>
    <template v-if="preview">
      <ul class="cleanup-semesters"><li v-for="semester in preview.semesters" :key="semester.id"><span>{{ semester.name }}</span><strong>{{ semester.leaveCount }} 条可清理<span v-if="semester.retainedCount"> · {{ semester.retainedCount }} 条保留</span></strong></li></ul>
      <p class="cleanup-description">共 {{ preview.leaveCount }} 条请假历史、{{ preview.cancellationCount }} 条关联销假记录。<template v-if="preview.retainedCount">另有 {{ preview.retainedCount }} 条待审批、待销假或未结束记录，系统会保留。</template></p>
      <template v-if="preview.leaveCount">
        <button class="secondary-button" type="button" :disabled="Boolean(busy)" @click="downloadBackup">{{ busy === 'export' ? '正在备份…' : '下载待清理记录备份（JSON）' }}</button>
        <form v-if="exportId" class="cleanup-confirm" @submit.prevent="purge">
          <label class="cleanup-backup-check"><input v-model="backupSaved" type="checkbox" :disabled="Boolean(busy)" />我已确认备份文件成功保存，知悉删除后无法在站内恢复</label>
          <label class="field-label"><span>输入“{{ confirmationText }}”确认</span><input v-model="confirmation" :disabled="Boolean(busy)" autocomplete="off" :placeholder="confirmationText" /></label>
          <button class="secondary-button danger" type="submit" :disabled="!canDelete">{{ busy === 'purge' ? '正在清理…' : `永久清理 ${preview.leaveCount} 条请假历史` }}</button>
        </form>
      </template>
    </template>
  </section>
</template>

<style scoped>
.leave-history-cleanup { margin-top: 18px; }
.cleanup-description { color: var(--muted); font-size: 13px; line-height: 1.8; }
.cleanup-toolbar { display: flex; align-items: end; gap: 12px; margin: 18px 0; }
.cleanup-toolbar .field-label { min-width: 0; flex: 1; max-width: 520px; margin: 0; }
.cleanup-semesters { padding: 0; margin: 16px 0; list-style: none; }
.cleanup-semesters li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 16px; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.cleanup-semesters strong { white-space: nowrap; }
.cleanup-confirm { display: grid; justify-items: start; gap: 14px; margin-top: 20px; padding: 18px; border: 1px solid #e7c0c1; border-radius: 10px; }
.cleanup-confirm .field-label { width: 100%; max-width: 420px; margin: 0; }
.cleanup-backup-check { display: flex; align-items: start; gap: 8px; font-size: 13px; line-height: 1.7; }
.cleanup-backup-check input { flex: 0 0 auto; margin-top: 4px; }
@media (max-width: 680px) {
  .cleanup-toolbar { flex-wrap: wrap; }
  .cleanup-toolbar .field-label { flex-basis: 100%; max-width: none; }
  .cleanup-confirm { padding: 14px; }
  .cleanup-confirm input:not([type='checkbox']), .cleanup-toolbar select { min-width: 0; font-size: 16px; }
  .leave-history-cleanup .secondary-button { min-height: 42px; padding: 0 10px; font-size: 12px; }
}
</style>
