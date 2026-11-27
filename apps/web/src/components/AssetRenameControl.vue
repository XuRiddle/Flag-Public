<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';

const props = defineProps<{ kind: 'category' | 'variant'; id: string; name: string; disabled?: boolean }>();
const emit = defineEmits<{ saved: [message: string] }>();
const editing = ref(false), saving = ref(false), error = ref('');
const draft = ref(''), originalName = ref('');
const input = ref<HTMLInputElement | null>(null), trigger = ref<HTMLButtonElement | null>(null);
const caption = computed(() => props.kind === 'category' ? '物资名称' : '规格／单件名称');
const changed = computed(() => !!draft.value.trim() && draft.value.trim() !== originalName.value && draft.value.length <= 80);
let generation = 0;

async function open() {
  if (saving.value || props.disabled) return;
  originalName.value = props.name;
  draft.value = props.name;
  error.value = '';
  editing.value = true;
  await nextTick();
  input.value?.focus();
  input.value?.select();
}

async function cancel() {
  if (saving.value) return;
  editing.value = false;
  error.value = '';
  await nextTick();
  trigger.value?.focus();
}

watch(() => `${props.kind}/${props.id}`, () => {
  generation++;
  editing.value = false;
  saving.value = false;
  error.value = '';
});

async function save() {
  if (!editing.value || saving.value || props.disabled || !changed.value) return;
  const request = ++generation;
  const name = draft.value.trim();
  saving.value = true;
  error.value = '';
  try {
    const endpoint = props.kind === 'category' ? `/assets/categories/${props.id}/name` : `/assets/variants/${props.id}`;
    const body = props.kind === 'category'
      ? { name, expectedName: originalName.value }
      : { label: name, expectedLabel: originalName.value };
    const result = await api<{ message: string }>(endpoint, { method: 'PATCH', body: JSON.stringify(body) });
    if (request !== generation) return;
    editing.value = false;
    emit('saved', result.message);
    await nextTick();
    trigger.value?.focus();
  } catch (cause) {
    if (request === generation) error.value = cause instanceof Error ? cause.message : '重命名失败，请重试';
  } finally {
    if (request === generation) saving.value = false;
  }
}

onBeforeUnmount(() => { generation++; });
</script>

<template>
  <div class="asset-rename-control" :class="{ editing }">
    <button v-if="!editing" ref="trigger" class="secondary-button compact" type="button" :disabled="disabled" :aria-label="`重命名${name}${kind === 'category' ? '物资' : '规格'}`" @click="open">{{ kind === 'category' ? '重命名物资' : '重命名规格' }}</button>
    <form v-else class="asset-rename-form" :aria-label="`重命名${name}`" @submit.prevent="save" @keydown.esc.stop.prevent="cancel">
      <label class="field-label"><span>{{ caption }}</span><input ref="input" v-model="draft" maxlength="80" required :aria-label="`新的${caption}`" :disabled="saving || disabled" /></label>
      <div class="asset-rename-actions"><button class="primary-button compact" type="submit" :disabled="saving || disabled || !changed">{{ saving ? '保存中…' : '保存名称' }}</button><button class="secondary-button compact" type="button" :disabled="saving" @click="cancel">取消</button></div>
      <p class="asset-rename-help">最多 80 个字符，库存与借还记录继续关联原物资。</p>
      <p v-if="error" class="asset-rename-error" role="alert">{{ error }}</p>
    </form>
  </div>
</template>
