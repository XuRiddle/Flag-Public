<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue';
import { IconChevronDown } from '@tabler/icons-vue';

defineProps<{ label: string; disabled?: boolean }>();
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const panelId = useId();

function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}
function outside(event: PointerEvent) {
  if (event.target instanceof Node && !root.value?.contains(event.target)) close();
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    close(true);
  }
}
function focusout(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !root.value?.contains(event.relatedTarget)) close();
}
function selected(event: MouseEvent) {
  // Let each existing action run before closing its disclosure.
  if (event.target instanceof Element && event.target.closest('button, a')) close();
}
function removeListeners() {
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', keydown);
}
watch(open, (value) => {
  removeListeners();
  if (value) {
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keydown);
  }
}, { flush: 'sync' });
onBeforeUnmount(removeListeners);
</script>

<template>
  <div ref="root" class="action-menu" @focusout="focusout">
    <button ref="trigger" class="secondary-button action-menu-trigger" type="button" :disabled="disabled" :aria-expanded="open" :aria-controls="panelId" @click="open = !open">
      {{ label }}<IconChevronDown :size="16" aria-hidden="true" />
    </button>
    <div v-if="open" :id="panelId" class="action-menu-panel" role="group" :aria-label="label" @click="selected">
      <slot />
    </div>
  </div>
</template>
