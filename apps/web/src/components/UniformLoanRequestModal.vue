<script setup lang="ts">
import ChineseDateInput from './ChineseDateInput.vue';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../api';
import EmptyState from './EmptyState.vue';

interface Variant {
  id: string;
  label: string;
  fit: 'UNSPECIFIED' | 'MEN' | 'WOMEN' | 'UNISEX';
  availableQuantity: number;
  isActive: boolean;
  borrowEligibility: { allowed: boolean; canRequest: boolean; reason: string };
}

interface Category {
  id: string;
  name: string;
  overviewGroup: string | null;
  fitEnabled: boolean;
  trackingMode: string;
  variants: Variant[];
}

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  close: [];
  submitted: [message: string];
}>();

const categories = ref<Category[]>([]);
const choices = ref<Array<{ categoryId: string; variantId: string; quantity: number }>>([]);
const form = reactive({ purpose: '升旗任务', useReturnDate: false, dueAt: '' });
const loading = ref(false);
const saving = ref(false);
const error = ref('');
let requestGeneration = 0;
const requestCategories = computed(() => categories.value.filter((category) => category.trackingMode !== 'CONSUMABLE'
  && (category.overviewGroup === '礼服' || category.variants.some((variant) => variant.borrowEligibility?.canRequest))));
const hasEligibleVariant = computed(() => requestCategories.value.some((category) =>
  category.variants.some((variant) => variant.isActive && variant.availableQuantity > 0
    && variant.borrowEligibility?.canRequest)));
const fitOptions = [
  { value: 'MEN', label: '男款' },
  { value: 'WOMEN', label: '女款' },
  { value: 'UNISEX', label: '通用' },
  { value: 'UNSPECIFIED', label: '版型待核验' },
] as const;

function shanghaiDateAfter(days: number) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
  const today = formatter.format(new Date());
  const date = new Date(`${today}T12:00:00+08:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return formatter.format(date);
}

function setDefaultReturnDate() {
  if (form.useReturnDate && !form.dueAt) form.dueAt = shanghaiDateAfter(30);
}

function categoryFor(choice: { categoryId: string }) {
  return requestCategories.value.find((category) => category.id === choice.categoryId);
}

function availableFor(variantId: string) {
  for (const category of requestCategories.value) {
    const variant = category.variants.find((item) => item.id === variantId);
    if (variant) return variant.availableQuantity;
  }
  return 0;
}

async function prepare() {
  const generation = ++requestGeneration;
  loading.value = true;
  error.value = '';
  categories.value = [];
  choices.value = [];
  form.purpose = '升旗任务';
  form.useReturnDate = false;
  form.dueAt = '';
  try {
    const result = await api<Category[]>('/assets');
    if (generation !== requestGeneration || !props.open) return;
    categories.value = result;
    choices.value = requestCategories.value.map((category) => ({
      categoryId: category.id,
      variantId: '',
      quantity: 1,
    }));
  } catch (reason) {
    if (generation === requestGeneration && props.open) error.value = reason instanceof Error ? reason.message : '物资库存加载失败';
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

async function submit() {
  if (saving.value || loading.value) return;
  const items = choices.value
    .filter((choice) => choice.variantId)
    .map((choice) => ({ variantId: choice.variantId, quantity: Number(choice.quantity) }));
  if (!items.length) {
    error.value = '请至少选择一项需要借用的物资及规格';
    return;
  }
  if (items.some((item) => !requestCategories.value.some((category) =>
    category.variants.some((variant) => variant.id === item.variantId
      && variant.borrowEligibility?.canRequest)))) {
    error.value = '所选物资中有当前无申请权限的规格，请重新选择';
    return;
  }
  saving.value = true;
  error.value = '';
  const generation = requestGeneration;
  try {
    const result = await api<{ message: string }>('/assets/loan-requests', {
      method: 'POST',
      body: JSON.stringify({
        purpose: form.purpose,
        dueAt: form.useReturnDate && form.dueAt
          ? new Date(`${form.dueAt}T23:59:59+08:00`).toISOString()
          : undefined,
        items,
      }),
    });
    emit('submitted', result.message);
    if (generation === requestGeneration && props.open) emit('close');
  } catch (reason) {
    if (generation === requestGeneration && props.open) error.value = reason instanceof Error ? reason.message : '物资借用申请提交失败';
  } finally {
    saving.value = false;
  }
}

watch(() => props.open, (open) => {
  if (open) void prepare();
  else { requestGeneration++; loading.value = false; }
}, { immediate: true });
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('close')">
    <form class="modal-card wide uniform-request-modal" @submit.prevent="submit">
      <div class="modal-heading">
        <div><p class="eyebrow">物资借用申请</p><h3>申请借用物资</h3><p class="modal-subtitle">按需选择物资和规格；普通申请限礼服，有效特殊授权可申请其他可借物资。不需要的类别保持“本次不借”。</p></div>
        <button type="button" @click="emit('close')">×</button>
      </div>
      <div v-if="error" class="alert error">{{ error }}<button v-if="!categories.length" type="button" @click="prepare">重新加载</button><button type="button" @click="error = ''">×</button></div>
      <div v-if="loading" class="loading-panel compact">正在读取可申请物资与库存…</div>
      <template v-else>
        <div v-if="requestCategories.length" class="uniform-request-grid">
          <div v-for="choice in choices" :key="choice.categoryId" class="uniform-request-row">
            <div><strong>{{ categoryFor(choice)?.name }}</strong><small>当前可选 {{ categoryFor(choice)?.variants.filter((variant) => variant.isActive && variant.availableQuantity > 0 && variant.borrowEligibility?.canRequest).length ?? 0 }} 个尺码 / 规格</small><small v-if="categoryFor(choice)?.variants.length && categoryFor(choice)?.variants.every((variant) => !variant.borrowEligibility?.canRequest)">无借用权限；如因队内任务需要，请联系后勤组组长。</small></div>
            <label class="field-label"><span>借用规格</span><select v-model="choice.variantId"><option value="">本次不借</option><template v-if="categoryFor(choice)?.fitEnabled"><optgroup v-for="fit in fitOptions" :key="fit.value" :label="fit.label"><option v-for="variant in categoryFor(choice)?.variants.filter((item) => item.isActive && item.fit === fit.value)" :key="variant.id" :value="variant.id" :disabled="variant.availableQuantity === 0 || !variant.borrowEligibility?.canRequest">{{ variant.label }}（当前可用 {{ variant.availableQuantity }}{{ !variant.borrowEligibility?.canRequest ? ' · 无借用权限' : '' }}）</option></optgroup></template><template v-else><option v-for="variant in categoryFor(choice)?.variants.filter((item) => item.isActive)" :key="variant.id" :value="variant.id" :disabled="variant.availableQuantity === 0 || !variant.borrowEligibility?.canRequest">{{ variant.label }}（当前可用 {{ variant.availableQuantity }}{{ !variant.borrowEligibility?.canRequest ? ' · 无借用权限' : '' }}）</option></template></select></label>
            <label class="field-label"><span>数量</span><input v-model.number="choice.quantity" type="number" min="1" :max="availableFor(choice.variantId) || 1" :disabled="!choice.variantId" required /></label>
          </div>
        </div>
        <EmptyState v-else title="暂无可申请的物资" description="请联系后勤组长核对库存与借用资格。" />
        <div class="form-columns">
          <label class="field-label"><span>借用用途</span><input v-model="form.purpose" minlength="2" maxlength="200" placeholder="例如：周一升旗任务" required /></label>
          <div class="field-label"><label class="check-label"><input v-model="form.useReturnDate" type="checkbox" @change="setDefaultReturnDate" /><span>设置计划归还日期</span></label><label v-if="form.useReturnDate" class="field-label"><span>计划归还日期</span><ChineseDateInput v-model="form.dueAt" type="date" :min="shanghaiDateAfter(0)" required /><small>默认 30 天后，可自行调整。</small></label><small v-else>未设置日期时不会自动催还，后勤组长仍可发送归还提醒。</small></div>
        </div>
        <div class="form-note">提交与批准均不会占用库存；实际出库时系统会再次核对库存并生成正式借用单。若当前没有后勤组审批人，主席团仍可处理该申请。</div>
        <div class="modal-actions"><button class="secondary-button" type="button" @click="emit('close')">取消</button><button class="primary-button" type="submit" :disabled="saving || !hasEligibleVariant">{{ saving ? '提交中…' : '提交借用申请' }}</button></div>
      </template>
    </form>
  </div>
</template>
