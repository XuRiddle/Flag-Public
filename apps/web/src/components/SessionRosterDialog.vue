<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { IconX } from '@tabler/icons-vue';
import { api } from '../api';
import { displayAccountId } from '../account-display';
import type { AttendanceSessionType } from '../attendance-navigation';
import { formatChineseDate } from '../date-display';
import type { TrainingGroupMember } from '../training-group-types';
import TrainingMemberPicker from './TrainingMemberPicker.vue';

interface SessionRoster {
  name: string; sessionDate: string; revision: number; rosterRevision?: string;
  participantIds: string[]; members: TrainingGroupMember[];
}
interface ChangeMember { id: string; displayName: string; transfer?: string }
interface RosterPreview {
  impactRevision: string; total: number; added: ChangeMember[]; removed: ChangeMember[]; transferLeaveCount: number;
}
const props = defineProps<{ sessionId: string; sessionType: AttendanceSessionType }>();
const emit = defineEmits<{ close: []; saved: [message: string] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const heading = ref<HTMLElement | null>(null);
const roster = ref<SessionRoster | null>(null);
const selected = ref<string[]>([]);
const selectedOnly = ref(false);
const preview = ref<RosterPreview | null>(null);
const busy = ref<'' | 'load' | 'preview' | 'save'>('');
const error = ref('');
const training = props.sessionType === 'TRAINING';
const label = training ? '训练' : '任务';
const path = `/attendance/sessions/${encodeURIComponent(props.sessionId)}/${training ? 'training' : 'task'}-roster`;
const selectedIds = computed(() => new Set(selected.value));
const removedCount = computed(() => roster.value?.participantIds.filter(id => !selectedIds.value.has(id)).length ?? 0);
const addedCount = computed(() => selected.value.length - (roster.value?.participantIds.length ?? 0) + removedCount.value);
const changed = computed(() => Boolean(addedCount.value || removedCount.value));
const accounts = computed(() => new Map(roster.value?.members.map(member => [member.id, displayAccountId(member.username)])));

function close() {
  if (busy.value !== 'save') emit('close');
}
async function load() {
  if (busy.value) return;
  if (changed.value && !window.confirm('重新读取会放弃本次尚未保存的名单调整，确定继续吗？')) return;
  busy.value = 'load';
  preview.value = null;
  error.value = '';
  try {
    const result = await api<SessionRoster>(path);
    roster.value = result;
    selected.value = [...result.participantIds];
    selectedOnly.value = false;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : `${label}名单读取失败`;
  } finally {
    busy.value = '';
  }
}
function changeSelection(ids: string[]) {
  if (busy.value) return;
  selected.value = ids;
  preview.value = null;
  error.value = '';
}
async function submit() {
  if (!roster.value || busy.value || !changed.value || !selected.value.length || selected.value.length > 500) return;
  const body = { expectedRevision: roster.value.revision, expectedRosterRevision: roster.value.rosterRevision,
    participantIds: selected.value };
  busy.value = preview.value ? 'save' : 'preview';
  error.value = '';
  try {
    if (preview.value) {
      const result = await api<{ message: string }>(path, {
        method: 'PATCH', body: JSON.stringify({ ...body, impactRevision: preview.value.impactRevision }),
      });
      emit('saved', result.message);
    } else {
      preview.value = await api<RosterPreview>(path + '-preview', { method: 'POST', body: JSON.stringify(body) });
      await nextTick();
      heading.value?.focus();
    }
  } catch (reason) {
    preview.value = null;
    error.value = reason instanceof Error ? reason.message : `${label}人员调整失败，请重新核对名单`;
  } finally {
    busy.value = '';
  }
}
onMounted(() => {
  dialog.value?.showModal();
  void load();
});
</script>

<template>
  <dialog ref="dialog" class="session-roster-dialog" aria-labelledby="session-roster-heading" @cancel.prevent="close">
    <header class="roster-header">
      <div>
        <h2 id="session-roster-heading" ref="heading" tabindex="-1">{{ preview ? '确认人员变动' : `调整${label}人员` }}</h2>
        <p v-if="roster">{{ formatChineseDate(roster.sessionDate) }} · {{ roster.name }}</p>
      </div>
      <button class="text-button" type="button" aria-label="关闭人员调整" :disabled="busy === 'save'" @click="close"><IconX :size="20" /></button>
    </header>
    <div class="roster-body">
      <p v-if="busy === 'load'" class="form-note" role="status">正在读取{{ label }}名单…</p>
      <template v-else-if="roster">
        <div class="roster-summary" aria-live="polite">
          <strong>原名单 {{ roster.participantIds.length }} 人 → 调整后 {{ selected.length }} 人</strong>
          <span>新增 {{ addedCount }} 人　移出 {{ removedCount }} 人</span>
        </div>
        <template v-if="preview">
          <section v-for="group in [{title:'新增', items:preview.added}, {title:'移出', items:preview.removed}]" :key="group.title">
            <template v-if="group.items.length">
              <h3>{{ group.title }} {{ group.items.length }} 人</h3>
              <ul>
                <li v-for="person in group.items" :key="person.id">
                  <strong>{{ person.displayName }}</strong><span v-if="accounts.get(person.id) !== person.displayName">　{{ accounts.get(person.id) }}</span>
                  <p v-if="person.transfer" class="form-note">{{ person.transfer }}</p>
                </li>
              </ul>
            </template>
          </section>
          <p v-if="preview.transferLeaveCount" class="form-note">有 {{ preview.transferLeaveCount }} 条请假将随队员转入本场{{ label }}，保留审批状态，按本场规则计分。</p>
          <p v-if="training" class="form-note">本场考勤和请假将按新名单办理。中队和备赛小组的成员不变。移出队员不会自动恢复到此前的训练。</p>
          <p v-else-if="preview.removed.length" class="form-note">移出后，队员的个人任务安排将同步更新。此前因本任务移出的训练不会自动恢复。</p>
          <p class="form-note">保存后不会自动发送邮件，如需通知，请另行发送提醒。</p>
        </template>
        <template v-else>
          <div class="roster-tools">
            <span>{{ training ? '仅调整本场训练。' : '' }}勾选添加，取消勾选移出。已有考勤或关联请假的人员须保留。</span>
            <label><input v-model="selectedOnly" type="checkbox" :disabled="!!busy" />只看已选</label>
          </div>
          <TrainingMemberPicker :label="training ? '选择参训人员' : '选择出任务人员'" :members="roster.members" :selected-only="selectedOnly"
            :model-value="selected" :disabled="!!busy" @update:model-value="changeSelection" />
          <p v-if="!selected.length || selected.length > 500" class="form-note" role="alert">{{ label }}名单须保留 1 至 500 人。</p>
        </template>
      </template>
    </div>
    <div v-if="error" class="alert error roster-error" role="alert">
      <span>{{ error }}</span>
      <button class="text-button" type="button" :disabled="!!busy" @click="load">{{ roster ? '重新读取名单' : '重试' }}</button>
    </div>
    <footer class="roster-footer">
      <button v-if="preview" type="button" class="secondary-button" :disabled="!!busy" @click="preview = null">返回修改</button>
      <button v-else type="button" class="secondary-button" @click="close">取消</button>
      <button v-if="roster" type="button" class="primary-button" :disabled="!!busy || !changed || !selected.length || selected.length > 500" @click="submit">
        {{ busy === 'save' ? '保存中…' : busy === 'preview' ? '核对中…' : preview ? '确认保存' : '预览变动' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.session-roster-dialog { width: min(760px, calc(100vw - 24px)); max-width: none; max-height: min(90dvh, 860px); padding: 0; color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: var(--panel-radius); }
.session-roster-dialog[open] { display: flex; flex-direction: column; }
.session-roster-dialog::backdrop { background: rgba(6, 20, 36, .45); }
.roster-header, .roster-footer, .roster-tools, .roster-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; }
.roster-header, .roster-footer { padding: 16px 22px; flex-shrink: 0; }
.roster-header { border-bottom: 1px solid var(--line); }
.roster-header h2 { font-size: 20px; margin: 0; }
.roster-header p { margin: 5px 0 0; color: var(--muted); overflow-wrap: anywhere; }
.roster-body { overflow-y: auto; overscroll-behavior: contain; padding: 18px 22px; }
.roster-tools, .roster-summary { flex-wrap: wrap; margin-bottom: 14px; font-size: 13px; }
.roster-summary { background: var(--paper); padding: 12px; border-radius: 8px; }
.roster-tools { color: var(--muted); }
.roster-tools label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; color: var(--ink); }
.roster-body h3 { font-size: 15px; margin: 16px 0 6px; }
.roster-body ul { list-style: none; margin: 0; padding: 0; }
.roster-body li { padding: 8px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
.roster-body .form-note { line-height: 1.7; margin: 10px 0 0; }
.roster-error { flex: 0 0 auto; max-height: 24dvh; overflow-y: auto; margin: 0 14px 12px; flex-wrap: wrap; }
.roster-error span { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.roster-error button { flex-shrink: 0; white-space: nowrap; }
.roster-footer { justify-content: flex-end; border-top: 1px solid var(--line); }
@media (max-width: 680px) {
  .session-roster-dialog { max-height: calc(100dvh - 24px); }
  .roster-body, .roster-header, .roster-footer { padding: 14px; }
  .roster-footer button { flex: 1; }
  .roster-body :deep(.picker-tools) { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 8px; margin-block: 12px; text-align: center; }
  .roster-body :deep(.picker-list) { max-height: none; }
}
</style>
