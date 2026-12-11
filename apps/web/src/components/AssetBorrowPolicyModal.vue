<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { api } from '../api';
import { groupPositions, registrationPositionLabels, registrationGroupLabels } from '../registration';
import { loadOrganizationDirectory, organizationDirectory } from '../organization-directory';

type BorrowMode = 'OPEN' | 'RESTRICTED' | 'PAUSED' | 'INHERIT';
type Exception = { userId: string; effect: 'ALLOW' | 'DENY'; expiresAt: string };
interface Policy {
  categoryId: string;
  variantId: string | null;
  mode: Exclude<BorrowMode, 'INHERIT'>;
  allowedMemberTypes: string[];
  allowedDutyGroups: string[];
  allowedPositionCodes: string[];
  exceptions: Array<{ userId: string; effect: 'ALLOW' | 'DENY'; expiresAt: string | null }>;
}
interface Member { id: string; username: string; displayName: string; memberType: string; dutyGroup: string | null; positionCodes: string[] }
interface Category { id: string; name: string; trackingMode: string; variants: Array<{ id: string; label: string; isActive: boolean }> }

const props = defineProps<{ open: boolean; categories: Category[]; initialCategoryId?: string; initialVariantId?: string | null }>();
const emit = defineEmits<{ close: []; saved: [message: string]; batch: [] }>();
const policies = ref<Policy[]>([]);
const members = ref<Member[]>([]);
const loading = ref(false);
const loaded = ref(false);
const saving = ref(false);
const previewing = ref(false);
const error = ref('');
const modalCard = ref<HTMLElement | null>(null);
const selectedCategoryId = ref('');
const selectedVariantId = ref('');
const memberSearch = ref('');
const memberToAdd = ref('');
const reason = ref('');
const preview = ref<{ eligibleCount: number; memberCount: number; blockedRequestCount: number } | null>(null);
const previewFingerprint = ref('');
let previewRequest = 0;
let loadRequest = 0;
let dialogSession = 0;
const form = reactive<{ mode: BorrowMode; allowedMemberTypes: string[]; allowedDutyGroups: string[]; allowedPositionCodes: string[]; exceptions: Exception[] }>({
  mode: 'OPEN', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [],
});
const borrowableCategories = computed(() => props.categories.filter((item) => item.trackingMode !== 'CONSUMABLE'));
const selectedCategory = computed(() => borrowableCategories.value.find((item) => item.id === selectedCategoryId.value));
const currentPolicy = computed(() => policies.value.find((item) => item.categoryId === selectedCategoryId.value
  && item.variantId === (selectedVariantId.value || null)));
const filteredMembers = computed(() => {
  const key = memberSearch.value.trim().toLocaleLowerCase('zh-CN');
  return members.value.filter((member) => !form.exceptions.some((item) => item.userId === member.id)
    && (!key || `${member.displayName} ${member.username} ${member.dutyGroup ?? ''}`.toLocaleLowerCase('zh-CN').includes(key)));
});
const memberTypeOptions = [
  { value: 'formal', label: '正式役' },
  { value: 'reserve_first', label: '预备役一年级' },
  { value: 'reserve_second', label: '预备役二年级' },
  { value: 'retained', label: '留队成员' },
];
const dutyGroupOptions = computed(() => Object.entries(registrationGroupLabels).map(([value, label]) => ({ value, label })));
const positionOptions = computed(() => {
  const rows = organizationDirectory.value ? organizationDirectory.value.positions.filter(p => p.isActive || form.allowedPositionCodes.includes(p.code)).map(p => ({ value: p.code, label: p.name })) : Object.values(groupPositions).flat().map(value => ({ value, label: registrationPositionLabels[value] }));
  for (const value of form.allowedPositionCodes) if (!rows.some(row => row.value === value)) rows.push({ value, label: registrationPositionLabels[value] });
  return rows;
});
const currentPreview = computed(() => preview.value && previewFingerprint.value === JSON.stringify(payload())
  ? preview.value : null);

function dayValue(value: string | null) {
  if (!value) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(value));
}

function shanghaiToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function selectTarget() {
  previewRequest++;
  previewing.value = false;
  const existing = currentPolicy.value;
  form.mode = existing?.mode ?? (selectedVariantId.value ? 'INHERIT' : 'OPEN');
  form.allowedMemberTypes = [...(existing?.allowedMemberTypes ?? [])];
  form.allowedDutyGroups = [...(existing?.allowedDutyGroups ?? [])];
  form.allowedPositionCodes = [...(existing?.allowedPositionCodes ?? [])];
  form.exceptions = existing?.exceptions.map((item) => ({
    userId: item.userId, effect: item.effect, expiresAt: dayValue(item.expiresAt),
  })) ?? [];
  reason.value = '';
  preview.value = null;
  previewFingerprint.value = '';
  memberToAdd.value = '';
}

async function load() {
  void loadOrganizationDirectory();
  const request = ++loadRequest;
  previewRequest++;
  previewing.value = false;
  preview.value = null;
  previewFingerprint.value = '';
  loading.value = true;
  loaded.value = false;
  error.value = '';
  policies.value = [];
  members.value = [];
  try {
    const result = await api<{ policies: Policy[]; members: Member[] }>('/assets/borrow-policies');
    if (request !== loadRequest || !props.open) return;
    policies.value = result.policies;
    members.value = result.members;
    if (!borrowableCategories.value.some((item) => item.id === selectedCategoryId.value)) {
      selectedCategoryId.value = borrowableCategories.value[0]?.id ?? '';
      selectedVariantId.value = '';
    }
    selectTarget();
    loaded.value = true;
  } catch (reason) {
    if (request === loadRequest && props.open) error.value = reason instanceof Error ? reason.message : '借用权限加载失败';
  } finally {
    if (request === loadRequest) loading.value = false;
  }
}

function changeCategory() {
  selectedVariantId.value = '';
  selectTarget();
}

function addException() {
  if (!memberToAdd.value || form.exceptions.some((item) => item.userId === memberToAdd.value)) return;
  form.exceptions.push({ userId: memberToAdd.value, effect: 'ALLOW', expiresAt: '' });
  memberToAdd.value = '';
  preview.value = null;
  previewFingerprint.value = '';
}

function payload() {
  return {
    categoryId: selectedCategoryId.value,
    variantId: selectedVariantId.value || null,
    mode: form.mode,
    allowedMemberTypes: form.mode === 'INHERIT' ? [] : form.allowedMemberTypes,
    allowedDutyGroups: form.mode === 'INHERIT' ? [] : form.allowedDutyGroups,
    allowedPositionCodes: form.mode === 'INHERIT' ? [] : form.allowedPositionCodes,
    exceptions: form.mode === 'INHERIT' ? [] : form.exceptions.map((item) => ({
      userId: item.userId, effect: item.effect,
      expiresAt: item.expiresAt ? new Date(`${item.expiresAt}T23:59:59+08:00`).toISOString() : null,
    })),
  };
}

async function previewPolicy() {
  if (previewing.value || saving.value || !loaded.value || !props.open) return;
  error.value = '';
  preview.value = null;
  previewFingerprint.value = '';
  previewing.value = true;
  const input = payload();
  const fingerprint = JSON.stringify(input);
  const request = ++previewRequest;
  try {
    const result = await api<NonNullable<typeof preview.value>>('/assets/borrow-policies/preview', {
      method: 'POST', body: fingerprint,
    });
    if (request === previewRequest && fingerprint === JSON.stringify(payload())) {
      preview.value = result;
      previewFingerprint.value = fingerprint;
    }
  } catch (reason) {
    if (request === previewRequest) error.value = reason instanceof Error ? reason.message : '权限影响预览失败';
  } finally {
    if (request === previewRequest) {
      previewing.value = false;
      await nextTick();
      modalCard.value?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
}

async function save() {
  if (!currentPreview.value || saving.value || previewing.value) return;
  saving.value = true;
  error.value = '';
  const session = dialogSession;
  try {
    const result = await api<{ message: string }>('/assets/borrow-policies', {
      method: 'PUT', body: JSON.stringify({ ...payload(), reason: reason.value.trim() }),
    });
    emit('saved', result.message);
    if (session === dialogSession && props.open) await load();
  } catch (reason) {
    if (session !== dialogSession || !props.open) return;
    preview.value = null;
    previewFingerprint.value = '';
    error.value = reason instanceof Error ? reason.message : '借用权限保存失败';
    await nextTick();
    modalCard.value?.scrollTo({ top: 0, behavior: 'smooth' });
  } finally {
    saving.value = false;
  }
}

async function submit() {
  if (currentPreview.value) await save();
  else await previewPolicy();
}

watch(() => props.open, (open) => {
  dialogSession++;
  loadRequest++;
  previewRequest++;
  previewing.value = false;
  loading.value = false;
  loaded.value = false;
  preview.value = null;
  previewFingerprint.value = '';
  if (open) {
    selectedCategoryId.value = props.initialCategoryId || borrowableCategories.value[0]?.id || '';
    selectedVariantId.value = props.initialVariantId || '';
    void load();
  }
}, { immediate: true });
watch(() => JSON.stringify([form.mode, form.allowedMemberTypes, form.allowedDutyGroups,
  form.allowedPositionCodes, form.exceptions]), () => {
  previewRequest++;
  previewing.value = false;
  preview.value = null;
  previewFingerprint.value = '';
});
</script>

<template>
  <div v-if="open" class="modal-backdrop asset-policy-backdrop" @click.self="!saving && emit('close')">
    <div ref="modalCard" class="modal-card wide borrow-policy-modal" role="dialog" aria-modal="true" aria-label="借用权限设置">
      <div class="modal-heading"><div><p class="eyebrow">物资借用</p><h3>借用权限设置</h3><p class="modal-subtitle">类别规则适用于该类别的所有规格；单独设置的规格规则会完全替代类别规则。</p></div><button type="button" aria-label="关闭借用权限设置" :disabled="saving" @click="emit('close')">×</button></div>
      <button class="secondary-button compact" type="button" :disabled="saving" @click="emit('batch')">批量暂停／恢复借用</button>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button v-if="!loaded && !loading" type="button" @click="load">重新加载</button></div>
      <section v-if="currentPreview" class="borrow-policy-preview" role="status" aria-label="借用权限影响预览">
        <div><strong>借用权限影响预览</strong><p>{{ selectedCategory?.name }}{{ selectedVariantId ? ` · ${selectedCategory?.variants.find((item) => item.id === selectedVariantId)?.label ?? '所选规格'}` : ' · 整个类别' }}</p></div>
        <div class="borrow-policy-preview-counts"><span>预计可借 <strong>{{ currentPreview.eligibleCount }}/{{ currentPreview.memberCount }}</strong> 人</span><span>无法出库的待处理申请 <strong>{{ currentPreview.blockedRequestCount }}</strong> 条</span></div>
        <p class="muted">请核对影响，再点击下方“保存借用权限”。</p>
      </section>
      <div v-if="loading" class="loading-panel compact">正在读取借用规则与在队名单…</div>
      <template v-else-if="loaded && selectedCategory">
        <fieldset class="asset-policy-fields" :disabled="saving">
        <div class="form-columns">
          <label class="field-label"><span>物资类别</span><select v-model="selectedCategoryId" @change="changeCategory"><option v-for="category in borrowableCategories" :key="category.id" :value="category.id">{{ category.name }}</option></select></label>
          <label class="field-label"><span>规则层级</span><select v-model="selectedVariantId" @change="selectTarget"><option value="">整个类别</option><option v-for="variant in selectedCategory.variants.filter((item) => item.isActive)" :key="variant.id" :value="variant.id">仅 {{ variant.label }}</option></select></label>
        </div>
        <label class="field-label"><span>借用范围</span><select v-model="form.mode"><option v-if="selectedVariantId" value="INHERIT">继承类别规则</option><option value="OPEN">全体在队成员可借</option><option value="RESTRICTED">指定范围可借</option><option value="PAUSED">暂停新增借用</option></select></label>
        <div v-if="form.mode === 'RESTRICTED'" class="borrow-policy-scopes">
          <fieldset><legend>允许的在队身份</legend><label v-for="item in memberTypeOptions" :key="item.value" class="check-label"><input v-model="form.allowedMemberTypes" type="checkbox" :value="item.value" /><span>{{ item.label }}</span></label></fieldset>
          <fieldset><legend>允许的组别</legend><label v-for="item in dutyGroupOptions" :key="item.value" class="check-label"><input v-model="form.allowedDutyGroups" type="checkbox" :value="item.value" /><span>{{ item.label }}</span></label></fieldset>
          <fieldset class="borrow-policy-positions"><legend>允许的具体职务</legend><label v-for="item in positionOptions" :key="item.value" class="check-label"><input v-model="form.allowedPositionCodes" type="checkbox" :value="item.value" /><span>{{ item.label }}</span></label></fieldset>
          <p class="borrow-policy-scope-note">所选身份、组别、职务取并集。若仅刀手可借，请只勾选“刀手”，其余两栏留空；个人允许例外仍可单独授权。</p>
        </div>
        <div v-if="form.mode === 'OPEN' || form.mode === 'RESTRICTED'" class="borrow-policy-exceptions">
          <h4>个人例外</h4><p class="muted">单独禁止优先于普通允许范围；临时允许或禁止默认仅在当前学期有效，可设置更早的到期日。有效的特殊借用授权仍可覆盖个人禁止。</p>
          <div class="form-columns"><label class="field-label"><span>搜索队员</span><input v-model="memberSearch" type="search" placeholder="姓名、学号或组别" /></label><label class="field-label"><span>添加队员</span><select v-model="memberToAdd"><option value="">请选择</option><option v-for="member in filteredMembers" :key="member.id" :value="member.id">{{ member.displayName }} · {{ member.username }}</option></select></label></div>
          <button class="secondary-button compact" type="button" :disabled="!memberToAdd" @click="addException">添加个人例外</button>
          <div v-for="(item, index) in form.exceptions" :key="item.userId" class="borrow-policy-exception-row"><strong>{{ members.find((member) => member.id === item.userId)?.displayName || '队员' }}</strong><select v-model="item.effect" :aria-label="`设置个人例外 ${index + 1}`"><option value="ALLOW">允许借用</option><option value="DENY">禁止借用</option></select><label class="field-label"><span>到期日（可选）</span><ChineseDateInput v-model="item.expiresAt" type="date" :min="shanghaiToday()" /></label><button class="secondary-button compact" type="button" @click="form.exceptions.splice(index, 1)">移除</button></div>
        </div>
        <p v-if="form.mode === 'PAUSED'" class="form-note">暂停后，除有效特殊授权外不能新增申请或出库；原有范围与个人例外会保留，恢复借用时可继续使用。已有借用与归还不受影响。</p>
        <p v-if="form.mode === 'INHERIT'" class="form-note">保存后移除该规格的独立规则与个人例外，按类别规则判断。</p>
        <label class="field-label"><span>修改原因（选填）</span><textarea v-model="reason" rows="2" maxlength="300" placeholder="可填写本次调整的背景" /></label>
        </fieldset>
        <div class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="emit('close')">关闭</button><button class="primary-button" type="button" :disabled="saving || previewing" aria-live="polite" @click="submit">{{ saving ? '保存中…' : previewing ? '预览中…' : currentPreview ? '保存借用权限' : '预览影响' }}</button></div>
      </template>
      <p v-else-if="loaded" class="form-note">目前没有可借用的物资类别。消耗品不适用借用权限。</p>
    </div>
  </div>
</template>
