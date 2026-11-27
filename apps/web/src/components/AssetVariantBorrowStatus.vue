<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';

type Mode = 'OPEN' | 'RESTRICTED' | 'PAUSED';
interface Policy { mode: Mode; resumeMode: Mode | 'INHERIT' }
const props = defineProps<{
  categoryId: string; variantId: string; label: string;
  policy?: Policy; categoryPolicy?: Policy; ready: boolean; disabled?: boolean;
}>();
const emit = defineEmits<{ saved: [message: string]; refresh: [] }>();
const effectiveMode = computed(() => props.policy?.mode ?? props.categoryPolicy?.mode ?? 'OPEN');
const savedStatus = computed(() => effectiveMode.value === 'PAUSED' ? 'PAUSED' : 'ENABLED');
const categoryBlocksResume = computed(() => props.categoryPolicy?.mode === 'PAUSED'
  && (!props.policy || props.policy.mode === 'PAUSED' && props.policy.resumeMode === 'INHERIT'));
const draft = ref<'ENABLED' | 'PAUSED'>(savedStatus.value);
const saving = ref(false), error = ref('');
let generation = 0;
const contextKey = computed(() => `${props.categoryId}/${props.variantId}/${props.policy?.mode ?? 'INHERIT'}/${props.policy?.resumeMode ?? ''}/${props.categoryPolicy?.mode ?? 'OPEN'}`);

watch(contextKey, () => {
  generation++;
  draft.value = savedStatus.value;
  saving.value = false;
  error.value = '';
});

async function save() {
  if (!props.ready || props.disabled || saving.value || draft.value === savedStatus.value
    || draft.value === 'ENABLED' && categoryBlocksResume.value) return;
  const request = ++generation, context = contextKey.value, desired = draft.value;
  const input = { action: desired === 'PAUSED' ? 'PAUSE' : 'RESUME',
    targets: [{ categoryId: props.categoryId, variantId: props.variantId }] };
  const current = () => request === generation && context === contextKey.value
    && desired === draft.value;
  saving.value = true;
  error.value = '';
  try {
    // Reuse the revision-checked toggle so ranges and personal exceptions stay intact.
    const preview = await api<{ revision: string; changedPolicyCount: number }>('/assets/borrow-policies/batch/preview', {
      method: 'POST', body: JSON.stringify(input),
    });
    if (!current() || !props.ready || props.disabled) return;
    if (preview.changedPolicyCount) {
      await api('/assets/borrow-policies/batch', {
        method: 'PUT', body: JSON.stringify({ ...input, expectedRevision: preview.revision }),
      });
    }
    if (current()) emit('saved', desired === 'PAUSED'
      ? `已暂停 ${props.label} 的新增借用`
      : `已启用 ${props.label} 的借用，沿用原有借用范围`);
  } catch (cause) {
    if (current()) {
      error.value = cause instanceof Error ? cause.message : '借用状态保存失败';
      emit('refresh');
    }
  } finally {
    if (request === generation) saving.value = false;
  }
}

onBeforeUnmount(() => { generation++; });
</script>

<template>
  <div class="inventory-borrow-status">
    <div v-if="ready" class="inventory-fit-edit inventory-borrow-status-control">
      <span class="inventory-editor-label" aria-hidden="true">借用</span>
      <select v-model="draft" :aria-label="`设置${label}借用状态`" :disabled="disabled || saving">
        <option value="ENABLED" :disabled="categoryBlocksResume">启用借用</option>
        <option value="PAUSED">暂停借用</option>
      </select>
      <button type="button" :aria-label="`保存${label}借用状态`" :disabled="disabled || saving || draft === savedStatus" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
    </div>
    <small v-else class="muted">借用状态待加载</small>
    <small v-if="ready && categoryBlocksResume" class="muted">该规格跟随类别暂停，请先恢复类别规则。</small>
    <small v-if="error" class="inventory-borrow-status-error" role="alert">{{ error }}</small>
  </div>
</template>
