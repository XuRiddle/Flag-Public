<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import TrainingGroupsPanel from './TrainingGroupsPanel.vue';

const emit = defineEmits<{ close: []; changed: [id: string]; publish: [id: string] }>();
const dialog = ref<HTMLElement | null>(null);
const busy = ref(true);
let opener: HTMLElement | null = null;
let previousBodyOverflow = '';
function close() { if (!busy.value) emit('close'); }
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    // Close this layer without triggering the enclosing native publication dialog.
    event.preventDefault();
    close();
    return;
  }
  if (event.key !== 'Tab' || !dialog.value) return;
  const nodes = [...dialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')].filter((node) => node.getClientRects().length);
  if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
}
onMounted(async () => {
  opener = document.activeElement as HTMLElement | null;
  previousBodyOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', keydown);
  await nextTick(); dialog.value?.focus();
});
onBeforeUnmount(() => { document.removeEventListener('keydown', keydown); document.body.style.overflow = previousBodyOverflow; opener?.focus(); });
</script>

<template>
  <div class="modal-backdrop training-groups-backdrop" @click.self="close">
    <div ref="dialog" class="modal-card training-groups-modal" role="dialog" aria-modal="true" aria-labelledby="training-groups-heading" tabindex="-1">
      <div class="modal-heading"><div><p class="eyebrow">比赛备赛</p><h3 id="training-groups-heading">备赛小组管理</h3></div><button type="button" aria-label="关闭备赛小组管理" :disabled="busy" @click="close">×</button></div>
      <TrainingGroupsPanel compact @busy-change="busy = $event" @changed="emit('changed', $event)" @publish="emit('publish', $event)" />
    </div>
  </div>
</template>

<style scoped>
.training-groups-backdrop { z-index: 120; }
.training-groups-modal { width: min(1100px, calc(100vw - 32px)); max-height: 90dvh; overflow-y: auto; }
@media (max-width: 760px) { .training-groups-modal { padding: 20px; } }
</style>
