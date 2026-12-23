<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { IconChevronDown, IconDeviceFloppy } from '@tabler/icons-vue';
import { editorKey, type Section } from '../score-settings';

const props = defineProps<{ name: Section; title: string; open?: boolean }>();
const editor = inject(editorKey)!;
const { readOnly, busy, saving, feedback, dirty, save } = editor;
const expanded = ref(!!props.open);
const status = computed(() => feedback.value[props.name]);
</script>

<template>
  <form class="panel policy-block" :aria-label="title" @submit.prevent="save(name)"
    @input="feedback[name] = undefined" @invalid.capture="expanded = true">
    <div class="policy-heading">
      <button type="button" class="expand" :aria-expanded="expanded" :aria-controls="'rules-' + name" @click="expanded = !expanded">
        <IconChevronDown :size="18" aria-hidden="true" />{{ title }}
      </button>
      <span v-if="dirty(name)" class="draft">未保存</span>
      <span v-else-if="status?.notice" class="saved" role="status">已保存</span>
      <button v-if="!readOnly" class="primary-button compact featured-action" type="submit" :aria-label="'保存' + title"
        :disabled="busy || !dirty(name)">
        <IconDeviceFloppy :size="16" aria-hidden="true" />{{ saving === name ? '保存中' : '保存' }}
      </button>
    </div>
    <p v-if="status?.error" role="alert" class="alert error">{{ status.error }}</p>
    <p v-else-if="status?.notice && status.notice !== '设置已保存' && !dirty(name)" class="alert success" role="status">{{ status.notice }}</p>
    <fieldset v-show="expanded" :id="'rules-' + name" class="policy-body" :disabled="busy || readOnly"><slot /></fieldset>
  </form>
</template>

<style scoped>
html[data-theme] .policy-block { padding-block: 0; margin: 0; min-width: 0; }
.policy-heading {
  display: flex; gap: 12px; align-items: center; position: sticky; top: 0; z-index: 1;
  background: var(--surface); padding-block: 12px;
}
.expand {
  display: flex; align-items: center; gap: 8px; flex: 1; text-align: left;
  background: transparent; border: 0; padding: 5px 0; color: var(--ink); font-size: 16px; font-weight: 700;
}
.expand svg { flex: none; color: var(--red-700); }
.expand[aria-expanded="false"] svg { transform: rotate(-90deg); }
.policy-body { border: 0; min-width: 0; padding: 4px 0 var(--panel-padding); margin: 0; }
.draft, .saved { font-size: var(--text-caption); font-weight: 600; white-space: nowrap; }
.draft { color: var(--red-700); }
.saved { color: var(--navy-900); }
@media(max-width:680px) {
  .expand { font-size: 15px; gap: 4px; }
  .policy-heading { gap: 6px; }
  .primary-button svg { display: none; }
}
</style>
