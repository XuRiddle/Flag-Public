<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { IconArchive, IconCalendarCheck, IconLock, IconPlus, IconSearch, IconTrash, IconUsersGroup } from '@tabler/icons-vue';
import { api, hasCapability } from '../api';
import TrainingMemberPicker from './TrainingMemberPicker.vue';
import type { TrainingGroup, TrainingGroupMember } from '../training-group-types';

const props = defineProps<{ compact?: boolean }>();
const emit = defineEmits<{ changed: [id: string]; publish: [id: string]; busyChange: [busy: boolean] }>();
const groups = ref<TrainingGroup[]>([]);
const candidates = ref<TrainingGroupMember[]>([]);
const semesterName = ref('');
const activeSemester = ref(false);
const selectedId = ref('');
const editingRevision = ref<number | null>(null);
const search = ref('');
const statusFilter = ref<'ALL' | TrainingGroup['status']>(props.compact ? 'ACTIVE' : 'ALL');
const busy = ref('loading');
const error = ref('');
const notice = ref('');
type FinalAction = 'seal' | 'delete';
const pendingAction = ref<{ id: string; name: string; revision: number; action: FinalAction } | null>(null);
const pendingProgress = ref(0);
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
let pendingClock: ReturnType<typeof setInterval> | undefined;
const form = reactive({ name: '', description: '', memberIds: [] as string[] });
const canManage = computed(() => hasCapability('attendance.manage') && activeSemester.value);
const selected = computed(() => groups.value.find((item) => item.id === selectedId.value));
const draftIsStale = computed(() => Boolean(selected.value && editingRevision.value !== selected.value.revision));
const activeGroups = computed(() => groups.value.filter((item) => item.status === 'ACTIVE'));
const archivedGroups = computed(() => groups.value.filter((item) => item.status === 'ARCHIVED'));
const sealedGroups = computed(() => groups.value.filter((item) => item.status === 'SEALED'));
const canEditSelection = computed(() => canManage.value && (!selected.value || selected.value.status === 'ACTIVE'));
const participantCount = computed(() => new Set(activeGroups.value.flatMap((item) => item.members.map((member) => member.id))).size);
const visibleGroups = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  return groups.value.filter((item) => (statusFilter.value === 'ALL' || item.status === statusFilter.value)
    && (!query || [item.name, item.description, ...item.members.flatMap((member) => [member.displayName, member.username, member.orgUnit ?? '', member.squadronName ?? ''])]
      .some((value) => value.toLocaleLowerCase().includes(query))));
});
const pickerMembers = computed(() => {
  const members = new Map(candidates.value.map((item) => [item.id, { ...item, eligible: true }]));
  for (const item of selected.value?.members ?? []) {
    if (!members.has(item.id)) members.set(item.id, { ...item, eligible: !canManage.value });
  }
  return [...members.values()];
});

function fillForm(group?: TrainingGroup) {
  selectedId.value = group?.id ?? '';
  editingRevision.value = group?.revision ?? null;
  Object.assign(form, { name: group?.name ?? '', description: group?.description ?? '', memberIds: group?.members.map((item) => item.id) ?? [] });
}
function choose(group?: TrainingGroup) {
  if (busy.value) return;
  cancelPendingAction();
  fillForm(group); error.value = ''; notice.value = '';
}
function publish(group: TrainingGroup) {
  if (busy.value || !canManage.value || group.status !== 'ACTIVE' || !group.memberCount) return;
  cancelPendingAction();
  emit('publish', group.id);
}
async function load() {
  const result = await api<{ semester: { name: string; status: string } | null; groups: TrainingGroup[] }>('/training-groups');
  groups.value = result.groups;
  semesterName.value = result.semester?.name ?? '未设置学期';
  activeSemester.value = result.semester?.status === 'ACTIVE';
  candidates.value = canManage.value ? await api<TrainingGroupMember[]>('/training-groups/candidates') : [];
}
async function refresh() {
  if (busy.value) return;
  cancelPendingAction();
  busy.value = 'refresh'; error.value = '';
  try { await load(); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '备赛小组加载失败'; }
  finally { busy.value = ''; }
}
async function save() {
  if (busy.value || !canEditSelection.value) return;
  cancelPendingAction();
  if (draftIsStale.value || (selectedId.value && !selected.value)) { error.value = '小组资料已更新，请重新载入小组后再保存'; return; }
  busy.value = 'save'; error.value = ''; notice.value = '';
  try {
    const id = selected.value?.id;
    const result = await api<{ id?: string; message: string }>(id ? `/training-groups/${id}` : '/training-groups', {
      method: id ? 'PATCH' : 'POST', body: JSON.stringify({ name: form.name, description: form.description, memberIds: form.memberIds,
        ...(id ? { expectedRevision: editingRevision.value } : {}) }),
    });
    const savedId = id ?? result.id;
    selectedId.value = savedId ?? '';
    await load();
    fillForm(groups.value.find((item) => item.id === savedId));
    notice.value = result.message;
    emit('changed', selectedId.value);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '小组保存失败'; }
  finally { busy.value = ''; }
}
async function changeStatus(group: TrainingGroup) {
  if (busy.value || !canManage.value || group.status === 'SEALED') return;
  cancelPendingAction();
  busy.value = 'status'; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string }>(`/training-groups/${group.id}`, {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: group.revision, status: group.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' }),
    });
    await load();
    if (selectedId.value === group.id) fillForm(groups.value.find((item) => item.id === group.id));
    notice.value = result.message; emit('changed', group.id);
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '小组状态更新失败'; }
  finally { busy.value = ''; }
}
function statusText(status: TrainingGroup['status']) {
  return { ACTIVE: '使用中', ARCHIVED: '已归档', SEALED: '已封存' }[status];
}
function cancelPendingAction() {
  clearTimeout(pendingTimer); clearInterval(pendingClock);
  pendingTimer = undefined; pendingClock = undefined;
  pendingAction.value = null; pendingProgress.value = 0;
}
function startFinalAction(group: TrainingGroup, action: FinalAction) {
  if (busy.value || !canManage.value || group.status !== 'ARCHIVED') return;
  if (pendingAction.value?.id === group.id && pendingAction.value.action === action) {
    cancelPendingAction(); return;
  }
  cancelPendingAction(); error.value = ''; notice.value = '';
  pendingAction.value = { id: group.id, name: group.name, revision: group.revision, action };
  const started = Date.now();
  pendingClock = setInterval(() => { pendingProgress.value = Math.min((Date.now() - started) / 3000, 1); }, 30);
  pendingTimer = setTimeout(commitFinalAction, 3000);
}
async function commitFinalAction() {
  const job = pendingAction.value;
  cancelPendingAction();
  if (!job || busy.value || !canManage.value) return;
  const current = groups.value.find((item) => item.id === job.id);
  if (current?.status !== 'ARCHIVED' || current.revision !== job.revision) {
    error.value = '小组状态或资料已变化，请刷新后重新操作'; return;
  }
  busy.value = job.action; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string }>(`/training-groups/${job.id}${job.action === 'seal' ? '/seal' : ''}`, {
      method: job.action === 'seal' ? 'PATCH' : 'DELETE', body: JSON.stringify({ expectedRevision: job.revision }),
    });
    groups.value = job.action === 'delete' ? groups.value.filter((item) => item.id !== job.id)
      : groups.value.map((item) => item.id === job.id ? { ...item, status: 'SEALED', revision: job.revision + 1 } : item);
    if (selectedId.value === job.id) fillForm(groups.value.find((item) => item.id === job.id) ?? visibleGroups.value[0]);
    notice.value = result.message; emit('changed', job.id);
    try { await load(); }
    catch { error.value = '操作已完成，但列表刷新失败，请点击“刷新列表”重新加载'; }
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '小组操作失败，请刷新后重试'; }
  finally { busy.value = ''; }
}
watch([search, statusFilter], cancelPendingAction, { flush: 'sync' });
onBeforeUnmount(cancelPendingAction);
watch(busy, (value) => emit('busyChange', Boolean(value)), { immediate: true });
onMounted(async () => {
  try { await load(); fillForm(visibleGroups.value[0]); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '备赛小组加载失败'; }
  finally { busy.value = ''; }
});
defineExpose({ refresh });
</script>

<template>
  <div class="training-groups-panel" :class="{ compact }">
    <div v-if="!compact" class="page-heading-row">
      <div><p class="eyebrow">比赛备赛</p><h2>备赛小组管理</h2><p class="muted">{{ semesterName }} · 集中查看小组、维护成员并安排特殊训练</p></div>
      <div class="heading-actions"><button class="secondary-button" type="button" :disabled="Boolean(busy)" @click="refresh">刷新列表</button><button v-if="canManage" class="primary-button" type="button" :disabled="Boolean(busy)" @click="choose()"><IconPlus :size="17" aria-hidden="true" />新建备赛小组</button></div>
    </div>
    <p v-else class="group-semester muted">{{ semesterName }} · 支持跨中队、跨组别选人，同一队员可加入多个小组</p>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <div v-if="busy === 'loading'" class="loading-panel compact">正在读取小组与队员…</div>
    <template v-else>
      <section v-if="!compact" class="metric-grid group-overview" aria-label="当前学期备赛小组概览" data-tutorial="training-group-overview">
        <article class="metric-card"><span>全部小组</span><strong>{{ groups.length }}</strong><small>当前学期全部备赛小组</small></article>
        <article class="metric-card"><span>使用中</span><strong>{{ activeGroups.length }}</strong><small>可维护成员并发布训练</small></article>
        <article class="metric-card"><span>已归档</span><strong>{{ archivedGroups.length }}</strong><small>可恢复、封存或删除</small></article>
        <article class="metric-card"><span>已封存</span><strong>{{ sealedGroups.length }}</strong><small>仅可查看，不可修改或删除</small></article>
        <article class="metric-card"><span>参与队员</span><strong>{{ participantCount }}</strong><small>使用中小组的队员，重复不计</small></article>
      </section>
      <div class="group-management-grid" :class="{ panel: !compact }">
        <section class="group-list" aria-label="备赛小组列表">
          <div class="group-list-heading"><h3>小组目录</h3><span>{{ visibleGroups.length }} / {{ groups.length }}</span></div>
          <div class="group-list-tools">
            <button v-if="compact && canManage" class="secondary-button" type="button" :disabled="Boolean(busy)" @click="choose()"><IconPlus :size="16" aria-hidden="true" />新建小组</button>
            <label class="field-label group-search"><span>搜索小组或成员</span><div><IconSearch :size="16" aria-hidden="true" /><input v-model="search" placeholder="小组、比赛、姓名或账号" /></div></label>
            <label class="field-label"><span>小组状态</span><select v-model="statusFilter"><option value="ALL">全部状态</option><option value="ACTIVE">使用中</option><option value="ARCHIVED">已归档</option><option value="SEALED">已封存</option></select></label>
          </div>
          <div class="group-directory">
            <article v-for="group in visibleGroups" :key="group.id" class="group-item" :class="{ selected: selectedId === group.id, archived: group.status !== 'ACTIVE' }">
              <button class="group-choose" type="button" :disabled="Boolean(busy)" :aria-pressed="selectedId === group.id" @click="choose(group)"><span class="group-title"><IconUsersGroup :size="18" aria-hidden="true" /><strong>{{ group.name }}</strong></span><small>{{ group.memberCount }} 人 · {{ statusText(group.status) }}</small><span v-if="group.description" class="group-description">{{ group.description }}</span></button>
              <div v-if="canManage && group.status !== 'SEALED'" class="group-item-actions">
                <button v-if="group.status === 'ACTIVE'" class="primary-button group-action" type="button" :disabled="Boolean(busy) || Boolean(pendingAction) || !group.memberCount" :title="!group.memberCount ? '添加成员后才能发布训练' : undefined" @click="publish(group)"><IconCalendarCheck :size="15" aria-hidden="true" />发布特殊训练</button>
                <button class="secondary-button group-action" type="button" :disabled="Boolean(busy) || Boolean(pendingAction)" @click="changeStatus(group)"><IconArchive :size="15" aria-hidden="true" />{{ group.status === 'ACTIVE' ? '归档' : '恢复' }}</button>
                <template v-if="group.status === 'ARCHIVED'">
                  <template v-for="action in (['seal', 'delete'] as const)" :key="action">
                    <button v-if="pendingAction?.id === group.id && pendingAction.action === action" class="group-action group-countdown" type="button" title="3 秒内点击此按钮可撤销" :aria-label="`${Math.max(1, Math.ceil(3 * (1 - pendingProgress)))} 秒后${action === 'seal' ? '封存' : '删除'}${group.name}，点击撤销`" @click="cancelPendingAction">
                      <span class="group-progress" :style="{ transform: `scaleX(${pendingProgress})` }" aria-hidden="true"></span>
                      <span aria-live="polite">{{ Math.max(1, Math.ceil(3 * (1 - pendingProgress))) }} 秒后{{ action === 'seal' ? '封存' : '删除' }}</span><span class="group-undo-label">撤销</span>
                    </button>
                    <button v-else class="secondary-button group-action" :class="{ 'group-delete': action === 'delete' }" type="button" :disabled="Boolean(busy) || Boolean(pendingAction)" @click="startFinalAction(group, action)"><IconLock v-if="action === 'seal'" :size="15" aria-hidden="true" /><IconTrash v-else :size="15" aria-hidden="true" />{{ action === 'seal' ? '封存' : '删除' }}</button>
                  </template>
                </template>
              </div>
            </article>
            <p v-if="!visibleGroups.length" class="group-empty muted">{{ groups.length ? '没有符合条件的小组，请调整搜索或状态筛选。' : canManage ? '暂无备赛小组，点击“新建小组”开始选人。' : '当前学期暂无备赛小组。' }}</p>
          </div>
        </section>
        <form v-if="selected || canManage" class="group-editor" @submit.prevent="save">
          <div class="group-editor-heading"><div><p class="eyebrow">{{ selected ? '小组详情' : '创建小组' }}</p><h3>{{ selected?.name || '新建备赛小组' }}</h3></div><span v-if="selected" class="status-pill" :class="selected.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ statusText(selected.status) }}</span></div>
          <div v-if="draftIsStale" class="group-stale-note" role="status"><p>小组资料已更新，当前编辑内容基于旧版本。重新载入会替换尚未保存的内容。</p><button class="secondary-button group-action" type="button" :disabled="Boolean(busy)" @click="choose(selected)">重新载入小组</button></div>
          <fieldset :disabled="Boolean(busy) || !canEditSelection">
            <label class="field-label"><span>小组名称</span><input v-model="form.name" required minlength="2" maxlength="100" placeholder="例如：省赛备赛队" /></label>
            <label class="field-label"><span>比赛名称或说明（选填）</span><textarea v-model="form.description" maxlength="300" rows="2" /></label>
            <h4 class="group-member-heading">参训成员 <span>{{ form.memberIds.length }} 人</span></h4>
            <TrainingMemberPicker :members="pickerMembers" v-model="form.memberIds" :disabled="Boolean(busy) || !canEditSelection" />
          </fieldset>
          <p class="form-note">小组成员调整用于后续新发布的训练。已发布场次保留当时名单，需要变更时可在该场次先预览再调整。空小组可保存，添加成员后才能发布训练。</p>
          <p v-if="selected?.status === 'ARCHIVED'" class="form-note">归档后可恢复、封存或删除。封存后仅可查看，不能恢复、修改或删除；删除后小组退出目录，已发布训练及其历史记录保留。封存和删除提供 3 秒撤销，倒计时结束后生效。</p>
          <p v-else-if="selected?.status === 'SEALED'" class="form-note">此小组已封存，资料和成员名单仅可查看，无法修改、恢复或删除。</p>
          <p v-else-if="!activeSemester" class="form-note">当前学期未开放编辑，可查看已有小组与名单。</p>
          <div v-if="canEditSelection" class="modal-actions"><button class="primary-button" type="submit" :disabled="Boolean(busy) || Boolean(pendingAction) || draftIsStale">{{ busy === 'save' ? '保存中…' : selected ? '保存小组' : '创建小组' }}</button></div>
        </form>
        <div v-else class="group-empty muted">从左侧选择小组，查看小组资料与参训成员。</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.page-heading-row { align-items: center; }
.heading-actions { display: flex; flex-wrap: wrap; gap: 10px; }
.group-semester { font-size: 12px; margin: 0 0 20px; line-height: 1.8; }
.group-overview { margin-bottom: 22px; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.group-overview .metric-card > span { color: var(--muted); font-size: 12px; }
.group-overview .metric-card > small { color: var(--muted); font-size: 11px; line-height: 1.7; }
.group-management-grid { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 28px; }
.compact .group-management-grid { grid-template-columns: 260px minmax(0, 1fr); gap: 24px; }
.group-list, .group-editor { min-width: 0; }
.group-list-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }
.group-list-heading h3 { font-size: 16px; margin: 0; }
.group-list-heading > span { color: var(--muted); font-size: 12px; }
.group-list-tools { display: grid; gap: 12px; margin-bottom: 16px; }
.group-list-tools .field-label { margin: 0; }
.group-search > div { position: relative; }
.group-search svg { position: absolute; top: 13px; left: 11px; color: var(--muted); }
.group-search input { padding-left: 34px; }
.group-directory { max-height: 680px; overflow-y: auto; }
.compact .group-directory { max-height: 470px; }
.group-item { border: 1px solid var(--line); border-radius: 10px; margin-bottom: 12px; padding: 15px; background: var(--surface, #fff); }
.group-item.selected { border-color: var(--navy-900); background: var(--paper); box-shadow: inset 3px 0 0 var(--navy-900); }
.group-item.archived:not(.selected) { background: var(--paper); }
.group-choose { width: 100%; text-align: left; border: 0; background: transparent; padding: 0; cursor: pointer; color: inherit; }
.group-title { display: flex; align-items: flex-start; gap: 8px; font-size: 14px; }
.group-title svg { flex: 0 0 auto; }
.group-title strong { overflow-wrap: anywhere; }
.group-choose small { display: block; margin-top: 8px; color: var(--muted); }
.group-description { display: block; color: var(--muted); font-size: 12px; line-height: 1.7; margin-top: 7px; overflow-wrap: anywhere; }
.group-item-actions { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
.group-action { min-height: 36px; padding: 0 10px; font-size: 12px; gap: 5px; box-shadow: none; }
.group-delete { color: var(--red-700, #a52a3a); }
.group-countdown { position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 10px; border: 1px solid #c9cdd3; border-radius: 8px; background: #e5e7eb; color: #374151; cursor: pointer; }
.group-countdown > span:not(.group-progress) { position: relative; z-index: 1; }
.group-progress { position: absolute; inset: 0; background: #b6bdc8; transform-origin: left; pointer-events: none; }
.group-undo-label { font-weight: 700; text-decoration: underline; }
.group-editor-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 22px; }
.group-editor-heading h3 { margin: 0; overflow-wrap: anywhere; }
.group-editor fieldset { border: 0; padding: 0; min-width: 0; }
.group-stale-note { padding: 12px; margin-bottom: 16px; background: var(--paper); border: 1px solid var(--line); border-radius: 8px; }
.group-stale-note p { margin: 0 0 10px; color: var(--muted); font-size: 12px; line-height: 1.8; }
.group-member-heading { display: flex; justify-content: space-between; margin: 22px 0 14px; font-size: 14px; }
.group-member-heading span { color: var(--muted); font-size: 12px; }
.group-empty { padding: 18px 0; font-size: 13px; line-height: 1.8; }
@media (max-width: 1050px) and (min-width: 761px) { .group-management-grid { grid-template-columns: 250px minmax(0, 1fr); gap: 20px; } .group-overview { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 760px) {
  .group-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .group-management-grid, .compact .group-management-grid { grid-template-columns: 1fr; gap: 22px; }
  .group-list { border-bottom: 1px solid var(--line); padding-bottom: 10px; }
  .group-directory, .compact .group-directory { max-height: 320px; }
  .heading-actions { margin-top: 10px; }
  .group-list-tools input, .group-list-tools select { min-height: 44px; font-size: 16px; }
  .group-action { min-height: 40px; font-size: 13px; }
}
</style>
