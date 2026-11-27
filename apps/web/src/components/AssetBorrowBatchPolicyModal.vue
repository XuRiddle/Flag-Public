<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';
interface Category { id: string; name: string; trackingMode: string; variants: Array<{ id: string; label: string; isActive: boolean }> }
interface Preview { revision: string; memberCount: number; changedPolicyCount: number; blockedRequestCount: number;
  targets: Array<{ categoryId: string; variantId: string | null; categoryName: string; variantLabel: string | null;
    mode: string; eligibleCount: number; changed: boolean }> }
const props = defineProps<{ open: boolean; categories: Category[]; initialCategoryId?: string }>();
const emit = defineEmits<{ close: []; saved: [message: string] }>();
const action = ref<'PAUSE' | 'RESUME'>('PAUSE'), search = ref(''), reason = ref('');
const selected = ref<string[]>([]), loading = ref(false), loaded = ref(false), saving = ref(false), previewing = ref(false), error = ref('');
const preview = ref<Preview | null>(null), fingerprint = ref('');
let generation = 0, previewRequest = 0;
const borrowable = computed(() => props.categories.filter((category) => category.trackingMode !== 'CONSUMABLE'));
const visibleCategories = computed(() => borrowable.value.filter((category) => `${category.name} ${category.variants.map((variant) => variant.label).join(' ')}`.toLowerCase().includes(search.value.trim().toLowerCase())));
function targetKey(categoryId: string, variantId?: string) { return `${categoryId}/${variantId ?? ''}`; }
function toggle(key: string, checked: boolean) {
  if (saving.value) return;
  selected.value = checked ? [...new Set([...selected.value, key])] : selected.value.filter((item) => item !== key);
  if (checked && key.endsWith('/')) selected.value = selected.value.filter((item) => item === key || !item.startsWith(key));
}
function selectVisible(checked: boolean) {
  for (const category of visibleCategories.value) toggle(targetKey(category.id), checked);
}
function payload() {
  return { action: action.value, targets: selected.value.map((key) => {
    const [categoryId, variantId] = key.split('/'); return { categoryId, variantId: variantId || null };
  }).sort((a, b) => a.categoryId.localeCompare(b.categoryId) || (a.variantId ?? '').localeCompare(b.variantId ?? '')) };
}
const currentPreview = computed(() => fingerprint.value === JSON.stringify(payload()) ? preview.value : null);
async function load() {
  const request = ++generation; loading.value = true; loaded.value = false; error.value = '';
  try {
    await api('/assets/borrow-policies');
    if (request === generation && props.open) loaded.value = true;
  } catch (cause) { if (request === generation) error.value = cause instanceof Error ? cause.message : '借用规则加载失败'; }
  finally { if (request === generation) loading.value = false; }
}
async function submit() {
  if (!loaded.value || !props.open || saving.value || previewing.value || !selected.value.length) return;
  error.value = '';
  if (currentPreview.value) {
    saving.value = true;
    try {
      const result = await api<{ message: string }>('/assets/borrow-policies/batch', { method: 'PUT',
        body: JSON.stringify({ ...payload(), reason: reason.value.trim(), expectedRevision: currentPreview.value.revision }) });
      emit('saved', result.message); emit('close');
    } catch (cause) { error.value = cause instanceof Error ? cause.message : '批量设置失败'; preview.value = null; fingerprint.value = ''; }
    finally { saving.value = false; }
    return;
  }
  previewing.value = true;
  const request = ++previewRequest, session = generation, input = JSON.stringify(payload());
  try {
    const result = await api<Preview>('/assets/borrow-policies/batch/preview', { method: 'POST', body: input });
    if (request === previewRequest && session === generation && props.open && input === JSON.stringify(payload())) {
      preview.value = result; fingerprint.value = input;
    }
  } catch (cause) { if (request === previewRequest && props.open) error.value = cause instanceof Error ? cause.message : '批量影响预览失败'; }
  finally { if (request === previewRequest) previewing.value = false; }
}
function close() { if (!saving.value) emit('close'); }
watch(() => props.open, (open) => {
  generation++; previewRequest++; previewing.value = false; preview.value = null; fingerprint.value = ''; loaded.value = false;
  if (open) {
    selected.value = props.initialCategoryId && borrowable.value.some((category) => category.id === props.initialCategoryId)
      ? [targetKey(props.initialCategoryId)] : [];
    action.value = 'PAUSE'; search.value = ''; reason.value = ''; void load();
  }
}, { immediate: true });
watch(() => JSON.stringify(payload()), () => { previewRequest++; previewing.value = false; preview.value = null; fingerprint.value = ''; });
onBeforeUnmount(() => { generation++; previewRequest++; });
</script>

<template>
  <div v-if="open" class="modal-backdrop asset-policy-backdrop" @click.self="close" @keydown.esc.prevent="close">
    <section class="modal-card wide borrow-policy-modal" role="dialog" aria-modal="true" aria-label="批量设置借用状态">
      <div class="modal-heading"><div><p class="eyebrow">物资借用</p><h3>批量暂停／恢复借用</h3><p class="modal-subtitle">选择多个类别或规格，预览影响后统一保存。</p></div><button type="button" aria-label="关闭批量借用设置" :disabled="saving" @click="close">×</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button v-if="!loaded && !loading" type="button" @click="load">重新加载</button></div>
      <div v-if="loading" class="loading-panel compact">正在读取借用规则…</div>
      <template v-else-if="loaded">
        <fieldset class="asset-policy-fields" :disabled="saving">
          <label class="field-label"><span>批量操作</span><select v-model="action"><option value="PAUSE">暂停新增借用（保留原范围）</option><option value="RESUME">恢复借用（还原各自规则）</option></select></label>
          <p class="form-note">整个类别会包含其独立规格规则；只勾选规格则仅调整该规格。恢复时还原原范围，原先继承的规格继续跟随类别。特殊借用授权仍按原规则生效，已有借用与归还不受影响。</p>
          <label class="field-label"><span>搜索类别或规格</span><input v-model="search" type="search" placeholder="名称、尺码或规格" /></label>
          <div class="asset-batch-selection-tools"><span>已选 {{ selected.length }} 项</span><button class="secondary-button compact" type="button" @click="selectVisible(true)">全选搜索到的类别</button><button class="secondary-button compact" type="button" @click="selected = []">清空选择</button></div>
          <div class="asset-batch-targets">
            <section v-for="category in visibleCategories" :key="category.id" class="asset-batch-category">
              <label class="check-label"><input type="checkbox" :checked="selected.includes(targetKey(category.id))" @change="toggle(targetKey(category.id), ($event.target as HTMLInputElement).checked)" /><strong>{{ category.name }} · 整个类别</strong></label>
              <details v-if="category.variants.some((variant) => variant.isActive)"><summary>选择单独规格</summary><label v-for="variant in category.variants.filter((item) => item.isActive)" :key="variant.id" class="check-label"><input type="checkbox" :checked="selected.includes(targetKey(category.id)) || selected.includes(targetKey(category.id, variant.id))" :disabled="selected.includes(targetKey(category.id))" @change="toggle(targetKey(category.id, variant.id), ($event.target as HTMLInputElement).checked)" /><span>{{ variant.label }}</span></label></details>
            </section>
            <p v-if="!visibleCategories.length" class="muted">没有匹配的可借用类别</p>
          </div>
          <label class="field-label"><span>修改原因（选填）</span><textarea v-model="reason" maxlength="300" rows="2" /></label>
        </fieldset>
        <section v-if="currentPreview" class="borrow-policy-preview" role="status" aria-label="批量借用影响预览"><strong>将调整 {{ currentPreview.changedPolicyCount }} 条类别／规格规则</strong><p>所选范围内无法出库的待处理申请：{{ currentPreview.blockedRequestCount }} 条</p><ul><li v-for="target in currentPreview.targets" :key="`${target.categoryId}/${target.variantId}`">{{ target.categoryName }} · {{ target.variantLabel ?? '类别规则' }}：预计可借 {{ target.eligibleCount }}/{{ currentPreview.memberCount }} 人{{ target.changed ? '' : '（状态无需调整）' }}</li></ul></section>
        <div class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="close">取消</button><button class="primary-button" type="button" :disabled="saving || previewing || !selected.length" @click="submit">{{ saving ? '保存中…' : previewing ? '预览中…' : currentPreview ? '确认批量保存' : '预览批量影响' }}</button></div>
      </template>
    </section>
  </div>
</template>
