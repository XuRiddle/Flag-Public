<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { IconCalculator, IconX } from '@tabler/icons-vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';

const props = defineProps<{
  semester: { id: string; name: string };
  baseline: string;
  disabled: boolean;
}>();
const emit = defineEmits<{ created: [semesterId: string, revisionId: string, message: string] }>();

interface Preview {
  token: string;
  sourceName: string;
  policyVersion: string;
  changedMembers: number;
  changedRecords: number;
  skippedRecords: number;
  oldHours: number;
  newHours: number;
  rows: Array<{
    id: string; displayName: string; username: string;
    oldScore: number; newScore: number; oldHours: number; newHours: number;
  }>;
}

const dialog = ref<HTMLDialogElement | null>(null);
const preview = ref<Preview | null>(null);
const error = ref('');
const confirmation = ref('');
const busy = ref<'preview' | 'save' | ''>('');
const phrase = '确认重算';
const changed = computed(() => !!preview.value && (preview.value.changedMembers > 0 || preview.value.changedRecords > 0));
const canSave = computed(() => !busy.value && !props.disabled && changed.value && !!preview.value?.token && confirmation.value === phrase);
let pending: AbortController | undefined;

function reset() {
  pending?.abort();
  pending = undefined;
  busy.value = '';
  preview.value = null;
  confirmation.value = '';
  error.value = '';
}
onBeforeUnmount(reset);

function close() {
  if (busy.value === 'save') return;
  reset();
  dialog.value?.close();
}

async function inspect() {
  if (busy.value || props.disabled) return;
  reset();
  if (!dialog.value?.open) dialog.value?.showModal();
  const request = pending = new AbortController();
  busy.value = 'preview';
  try {
    const response = await api<Preview>(`/semesters/${props.semester.id}/recalculate-preview`, {
      method: 'POST', signal: request.signal,
    });
    if (!request.signal.aborted) preview.value = response;
  } catch (reason) {
    if (!request.signal.aborted) error.value = reason instanceof Error ? reason.message : '重算预览失败，请重试';
  } finally {
    if (pending === request) busy.value = '';
  }
}

async function save() {
  if (!canSave.value || !preview.value) return;
  const id = props.semester.id;
  const request = pending = new AbortController();
  busy.value = 'save';
  try {
    const result = await api<{ message: string; revisionId: string }>(`/semesters/${id}/recalculate`, {
      method: 'POST', signal: request.signal,
      body: JSON.stringify({ token: preview.value.token, confirmation: confirmation.value }),
    });
    if (request.signal.aborted || id !== props.semester.id) return;
    preview.value = null;
    confirmation.value = '';
    dialog.value?.close();
    emit('created', id, result.revisionId, result.message);
  } catch (reason) {
    if (request.signal.aborted) return;
    // Re-read the current policy and latest version before any further submission.
    preview.value = null;
    confirmation.value = '';
    error.value = reason instanceof Error ? reason.message : '未确认重算结果，请重新预览';
  } finally {
    if (pending === request) busy.value = '';
  }
}
</script>

<template>
  <button class="secondary-button" type="button" :disabled="disabled || !!busy" @click="inspect">
    <IconCalculator :size="17" aria-hidden="true" />预览重算
  </button>
  <dialog ref="dialog" class="recalculation" aria-labelledby="recalculation-title" @cancel.prevent="close">
    <header class="modal-heading">
      <div>
        <h3 id="recalculation-title">学期重算预览</h3>
        <p class="muted">{{ semester.name }} · {{ baseline }}</p>
      </div>
      <button type="button" class="text-button" aria-label="关闭重算预览" :disabled="busy === 'save'" @click="close">
        <IconX :size="18" aria-hidden="true" />
      </button>
    </header>
    <div v-if="busy === 'preview'" class="loading-panel" role="status">正在按当前制度比较结算结果…</div>
    <div v-else-if="error" class="alert error" role="alert">{{ error }}</div>
    <template v-else-if="preview">
      <p class="source">采用制度 <strong>{{ preview.sourceName }}</strong></p>
      <dl class="preview-summary">
        <div><dt>变动队员</dt><dd>{{ preview.changedMembers }} 人</dd></div>
        <div><dt>变动记录</dt><dd>{{ preview.changedRecords }} 条</dd></div>
        <div><dt>志愿时长合计（小时）</dt><dd>{{ preview.oldHours }} → {{ preview.newHours }}</dd></div>
      </dl>
      <p v-if="preview.skippedRecords" class="alert warning" role="status">有 {{ preview.skippedRecords }} 条记录未参与重算。</p>
      <p v-if="!changed" class="alert success" role="status">与最新结算结果一致，无需生成新版本。</p>
      <div v-if="preview.rows.length" class="data-table-wrap differences">
        <table class="data-table">
          <thead><tr><th>队员</th><th>原得分</th><th>新得分</th><th>原时长</th><th>新时长</th></tr></thead>
          <tbody>
            <tr v-for="row in preview.rows" :key="row.id">
              <th scope="row">{{ row.displayName }}<small>{{ displayAccountId(row.username) }}</small></th>
              <td data-title="原得分">{{ row.oldScore }}</td>
              <td data-title="新得分" :class="{ positive: row.newScore > row.oldScore, negative: row.newScore < row.oldScore }"><strong>{{ row.newScore }}</strong></td>
              <td data-title="原时长">{{ row.oldHours }} 小时</td>
              <td data-title="新时长" :class="{ positive: row.newHours > row.oldHours, negative: row.newHours < row.oldHours }"><strong>{{ row.newHours }} 小时</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <form v-if="changed" @submit.prevent="save">
      <p class="form-note">按当前制度重算考勤、竞赛、保障和纪律等预设分值。保留手填分值与撤销状态，仅为所选学期新增结算版本，原始结果和考勤记录不变。</p>
      <label class="field-label">
        <span>输入“{{ phrase }}”后生成新版本</span>
        <input v-model="confirmation" required autocomplete="off" :disabled="!!busy" />
      </label>
      <div class="modal-actions">
        <button type="button" class="secondary-button" :disabled="!!busy" @click="close">取消</button>
        <button type="submit" class="primary-button" :disabled="!canSave">{{ busy === 'save' ? '正在生成…' : '生成新版本' }}</button>
      </div>
    </form>
    <div v-else class="modal-actions">
      <button type="button" class="secondary-button" @click="close">关闭</button>
      <button v-if="error" type="button" class="primary-button" @click="inspect">重新预览</button>
    </div>
  </dialog>
</template>

<style scoped>
.recalculation {
  width: min(760px, calc(100% - 24px)); max-height: calc(100dvh - 32px); margin: auto;
  padding: var(--panel-padding); color: var(--ink); background: var(--surface);
  border: 1px solid var(--line); border-radius: var(--panel-radius); overscroll-behavior: contain;
}
.recalculation::backdrop { background: rgba(5, 17, 29, .55); backdrop-filter: blur(4px); }
.modal-heading p { margin: 4px 0 0; font-size: var(--text-small); }
.source { font-size: var(--text-small); color: var(--muted); }
.source strong { margin-left: 4px; color: var(--ink); }
.preview-summary {
  display: grid; grid-template-columns: 1fr 1fr 1.6fr; gap: 12px;
  padding: 14px; margin: 14px 0; border-radius: var(--control-radius); background: var(--action-tint);
}
.preview-summary dt { color: var(--muted); font-size: var(--text-caption); }
.preview-summary dd { margin: 5px 0 0; font-weight: 700; font-size: 17px; font-variant-numeric: tabular-nums; }
.differences { max-height: 34dvh; overflow: auto; }
.differences table { min-width: 505px; font-variant-numeric: tabular-nums; }
.differences thead { position: sticky; top: 0; }
.differences :is(th, td):not(:first-child) { text-align: right; }
.differences tbody th small { display: block; font-weight: 400; color: var(--muted); }
.recalculation .form-note { margin: 14px 0; }
.recalculation .warning { color: var(--red-700); background: var(--red-100); }
@media (max-width: 580px) {
  .preview-summary { grid-template-columns: 1fr 1fr; }
  .preview-summary div:last-child { grid-column: 1 / -1; }
  .recalculation .differences { margin-inline: 0; }
  .recalculation .differences table, .differences tbody { display: block; width: 100%; min-width: 0; }
  .differences thead { display: none; }
  .differences tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; margin-bottom: 8px; }
  .recalculation .differences tr th { grid-column: 1 / -1; padding: 6px 8px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .recalculation .differences tr td[data-title] {
    padding: 4px; text-align: left; white-space: normal; overflow-wrap: anywhere;
  }
  .differences td::before { content: attr(data-title); display: block; font-size: var(--text-caption); color: var(--muted); }
}
</style>
