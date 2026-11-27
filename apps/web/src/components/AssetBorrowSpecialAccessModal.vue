<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { formatChineseDate } from '../date-display';
import { computed, nextTick, ref, watch } from 'vue';
import { api } from '../api';

interface Member { id: string; username: string; displayName: string }
interface Grant {
  id: string; subject: 'ALL' | 'USER'; userId: string | null; userName: string | null;
  startsOn: string; endsOn: string; createdAt: string; createdByName: string; revokedAt: string | null;
}
interface Context { semester: { id: string; name: string } | null; members: Member[]; grants: Grant[] }
interface Preview { memberCount: number; categoryCount: number }

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; saved: [message: string] }>();
const dialog = ref<HTMLElement | null>(null);
const context = ref<Context | null>(null);
const loading = ref(false);
const busy = ref<'preview' | 'save' | ''>('');
const revoking = ref('');
const error = ref('');
const subject = ref<'ALL' | 'USER'>('ALL');
const userId = ref('');
const memberSearch = ref('');
const duration = ref<'SEVEN_DAYS' | 'CUSTOM'>('SEVEN_DAYS');
const startsOn = ref('');
const endsOn = ref('');
const preview = ref<Preview | null>(null);
const previewFingerprint = ref('');
let previewRequest = 0;
let loadRequest = 0;
let dialogSession = 0;

function invalidatePreview() {
  previewRequest++;
  if (busy.value === 'preview') busy.value = '';
  preview.value = null;
  previewFingerprint.value = '';
}

function shanghaiToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function plusDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function resetForm() {
  subject.value = 'ALL';
  userId.value = '';
  memberSearch.value = '';
  duration.value = 'SEVEN_DAYS';
  startsOn.value = shanghaiToday();
  endsOn.value = plusDays(startsOn.value, 6);
  invalidatePreview();
}

function updateStartDate() {
  if (startsOn.value && duration.value === 'SEVEN_DAYS') endsOn.value = plusDays(startsOn.value, 6);
}

function updateDuration() {
  if (duration.value === 'SEVEN_DAYS' && startsOn.value) endsOn.value = plusDays(startsOn.value, 6);
}

const filteredMembers = computed(() => {
  const key = memberSearch.value.trim().toLocaleLowerCase('zh-CN');
  return (context.value?.members ?? []).filter((member) => !key
    || `${member.displayName} ${member.username}`.toLocaleLowerCase('zh-CN').includes(key));
});
function payload() {
  return { subject: subject.value, userId: subject.value === 'USER' ? userId.value : null,
    startsOn: startsOn.value, endsOn: endsOn.value };
}
const currentPreview = computed(() => preview.value && previewFingerprint.value === JSON.stringify(payload())
  ? preview.value : null);

async function load() {
  const request = ++loadRequest;
  invalidatePreview();
  loading.value = true;
  error.value = '';
  context.value = null;
  try {
    const result = await api<Context>('/assets/borrow-special-access');
    if (request === loadRequest && props.open) context.value = result;
  } catch (reason) {
    if (request === loadRequest && props.open) error.value = reason instanceof Error ? reason.message : '特殊借用授权加载失败';
  } finally {
    if (request === loadRequest) loading.value = false;
  }
}

async function submit() {
  if (busy.value || loading.value || !context.value?.semester) return;
  if (currentPreview.value) {
    busy.value = 'save'; error.value = '';
    const session = dialogSession;
    try {
      const result = await api<{ message: string }>('/assets/borrow-special-access', {
        method: 'POST', body: JSON.stringify(payload()),
      });
      emit('saved', result.message);
      if (session !== dialogSession || !props.open) return;
      resetForm();
      await load();
    } catch (reason) {
      if (session !== dialogSession || !props.open) return;
      preview.value = null;
      previewFingerprint.value = '';
      error.value = reason instanceof Error ? reason.message : '特殊借用授权保存失败';
    } finally {
      busy.value = '';
      await nextTick();
      if (session === dialogSession && props.open) dialog.value?.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return;
  }
  busy.value = 'preview'; error.value = ''; preview.value = null;
  const fingerprint = JSON.stringify(payload());
  const request = ++previewRequest;
  try {
    const result = await api<Preview>('/assets/borrow-special-access/preview', {
      method: 'POST', body: fingerprint,
    });
    if (request === previewRequest && fingerprint === JSON.stringify(payload())) {
      preview.value = result;
      previewFingerprint.value = fingerprint;
    }
  } catch (reason) {
    if (request === previewRequest) error.value = reason instanceof Error ? reason.message : '特殊授权预览失败';
  } finally {
    if (request === previewRequest) {
      busy.value = '';
      await nextTick();
      dialog.value?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
}

async function revoke(grant: Grant) {
  if (revoking.value || grant.revokedAt) return;
  revoking.value = grant.id; error.value = '';
  const session = dialogSession;
  try {
    const result = await api<{ message: string }>(`/assets/borrow-special-access/${grant.id}/revoke`, {
      method: 'PATCH',
    });
    emit('saved', result.message);
    if (session === dialogSession && props.open) await load();
  } catch (reason) {
    if (session === dialogSession && props.open) error.value = reason instanceof Error ? reason.message : '撤销授权失败';
  } finally {
    revoking.value = '';
  }
}

function grantStatus(grant: Grant) {
  const today = shanghaiToday();
  if (grant.revokedAt) return '已撤销';
  if (grant.startsOn > today) return '待生效';
  if (grant.endsOn < today) return '已到期';
  return '生效中';
}

watch(() => props.open, (open) => {
  dialogSession++;
  loadRequest++;
  loading.value = false;
  context.value = null;
  invalidatePreview();
  if (open) { resetForm(); void load(); }
}, { immediate: true });
watch([subject, userId, startsOn, endsOn], () => {
  invalidatePreview();
});
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('close')">
    <div ref="dialog" class="modal-card wide borrow-special-modal" role="dialog" aria-modal="true" aria-label="特殊借用授权">
      <div class="modal-heading"><div><p class="eyebrow">物资借用</p><h3>特殊借用授权</h3><p class="modal-subtitle">在指定日期内，为全队或单独一名在队成员临时开放全部可借物资。</p></div><button type="button" aria-label="关闭特殊借用授权" @click="emit('close')">×</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button v-if="!context && !loading" type="button" @click="load">重新加载</button></div>
      <section v-if="currentPreview" class="borrow-policy-preview" role="status" aria-label="特殊借用授权预览">
        <strong>特殊借用授权预览</strong>
        <p>{{ subject === 'ALL' ? '全队在队成员' : context?.members.find((item) => item.id === userId)?.displayName || '所选队员' }} · {{ formatChineseDate(startsOn) }} 至 {{ formatChineseDate(endsOn) }}（含首尾日期）</p>
        <div class="borrow-policy-preview-counts"><span>涉及 <strong>{{ currentPreview.memberCount }}</strong> 人</span><span>覆盖 <strong>{{ currentPreview.categoryCount }}</strong> 类可借物资</span></div>
        <p class="muted">请核对后点击下方“确认特殊授权”。</p>
      </section>
      <div v-if="loading" class="loading-panel compact">正在读取当前学期与授权记录…</div>
      <template v-else-if="!context?.semester"><p v-if="!error" class="form-note">当前没有开放中的学期，不能设置特殊借用授权。</p></template>
      <template v-else>
        <p class="form-note">仅当前学期有效；授权期内可申请全部可借物资，覆盖普通借用范围、个人禁止和暂停借用。停用物资和消耗品仍不可借，申请、审批及出库时都会重新检查资格。撤销一条记录后，其他有效授权仍可生效。</p>
        <div class="form-columns">
          <label class="field-label"><span>授权对象</span><select v-model="subject"><option value="ALL">全队在队成员</option><option value="USER">指定队员</option></select></label>
          <label class="field-label"><span>授权期限</span><select v-model="duration" @change="updateDuration"><option value="SEVEN_DAYS">连续 7 天</option><option value="CUSTOM">自定义日期区间</option></select></label>
        </div>
        <label v-if="subject === 'USER'" class="field-label"><span>搜索队员</span><input v-model="memberSearch" type="search" placeholder="姓名或学号／账号" /></label>
        <label v-if="subject === 'USER'" class="field-label"><span>授权队员</span><select v-model="userId"><option value="">请选择队员</option><option v-for="member in filteredMembers" :key="member.id" :value="member.id">{{ member.displayName }} · {{ member.username }}</option></select></label>
        <div class="form-columns borrow-special-dates">
          <label class="field-label"><span>开始日期</span><ChineseDateInput v-model="startsOn" type="date" :min="shanghaiToday()" @change="updateStartDate" /></label>
          <label class="field-label"><span>结束日期</span><ChineseDateInput v-model="endsOn" type="date" :min="startsOn || shanghaiToday()" @change="duration = 'CUSTOM'" /></label>
        </div>
        <p class="muted">默认从今天起连续 7 天，首尾日期均计入期限。可修改起止日期，或切换为自定义区间。</p>
        <div class="modal-actions"><button class="secondary-button" type="button" @click="emit('close')">关闭</button><button class="primary-button" type="button" :disabled="Boolean(busy)" aria-live="polite" @click="submit">{{ busy === 'preview' ? '预览中…' : busy === 'save' ? '保存中…' : currentPreview ? '确认特殊授权' : '预览影响' }}</button></div>
        <section class="borrow-special-records" aria-label="本学期特殊借用授权记录">
          <h4>本学期授权记录</h4>
          <p v-if="!context.grants.length" class="muted">暂无授权记录。</p>
          <div v-for="grant in context.grants" :key="grant.id" class="borrow-special-record">
            <div><strong>{{ grant.subject === 'ALL' ? '全队在队成员' : grant.userName || '已删除队员' }}</strong><small>{{ formatChineseDate(grant.startsOn) }} 至 {{ formatChineseDate(grant.endsOn) }} · {{ grant.createdByName }}设置</small></div>
            <span>{{ grantStatus(grant) }}</span>
            <button v-if="!grant.revokedAt && grant.endsOn >= shanghaiToday()" class="secondary-button compact" type="button" :disabled="Boolean(revoking)" @click="revoke(grant)">{{ revoking === grant.id ? '撤销中…' : '撤销授权' }}</button>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.borrow-special-modal { width: min(760px, 100%) !important; }
.borrow-special-dates { margin-top: 14px; }
.borrow-special-records { margin-top: 24px; border-top: 1px solid var(--line); padding-top: 16px; }
.borrow-special-records h4 { margin: 0 0 12px; }
.borrow-special-record { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 11px 0; border-top: 1px solid var(--line); }
.borrow-special-record > div { flex: 1 1 220px; }
.borrow-special-record small { display: block; margin-top: 4px; color: var(--muted); }
@media (max-width: 680px) { .borrow-special-record { align-items: flex-start; } }
</style>
