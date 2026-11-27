<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { IconX } from '@tabler/icons-vue';
import TrainingSessionForm from './TrainingSessionForm.vue';
import { calendarDateLabel, type CalendarSession } from '../calendar';
type SessionType = CalendarSession['sessionType'];
const props = defineProps<{ sessionType?: SessionType; date?: string; time?: string; groupId?: string }>();
const emit = defineEmits<{
  close: [];
  selectType: [type: SessionType];
  created: [id: string | undefined, message: string, count?: number];
  busyChange: [busy: string];
}>();
const dialog = ref<HTMLDialogElement | null>(null), busy = ref('');
const heading = ref<HTMLElement | null>(null);
const title = computed(() => props.sessionType === 'TRAINING' ? '新建训练' : props.sessionType === 'TASK' ? '新建任务' : '选择新建类型');
function close() { if (busy.value !== 'create') emit('close'); }
function busyChange(value: string) { busy.value = value; emit('busyChange', value); }
onMounted(() => dialog.value?.showModal());
watch(() => props.sessionType, () => heading.value?.focus(), { flush: 'post' });
</script>
<template>
  <dialog ref="dialog" class="calendar-publish-dialog" :class="{ 'calendar-type-picker': !props.sessionType }" aria-labelledby="calendar-publish-title" @cancel.prevent="close" @click="($event.target === dialog) && close()">
    <header class="calendar-publish-heading">
      <div>
        <h2 id="calendar-publish-title" ref="heading" tabindex="-1">{{ title }}</h2>
        <p><template v-if="props.date">{{ calendarDateLabel(props.date) }}<template v-if="props.time"> {{ props.time }}</template><template v-if="props.sessionType"> · </template></template><template v-if="props.sessionType">预览名单后发布</template></p>
      </div>
      <button type="button" class="text-button" :aria-label="`关闭${title}`" :disabled="busy === 'create'" @click="close"><IconX :size="20" /></button>
    </header>
    <TrainingSessionForm v-if="props.sessionType" :initial-date="props.date" :initial-time="props.time" :initial-group-id="props.groupId" :initial-session-type="props.sessionType" lock-session-type cancel-label="取消新建" @cancel="close" @busy-change="busyChange" @created="(id, message, count) => emit('created', id, message, count)" />
    <div v-else class="calendar-type-options">
      <button type="button" class="primary-button" @click="emit('selectType', 'TRAINING')">新建训练</button>
      <button type="button" class="secondary-button" @click="emit('selectType', 'TASK')">新建任务</button>
    </div>
  </dialog>
</template>
<style scoped>
.calendar-publish-dialog { width: min(1000px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 0; border: 1px solid var(--line); border-radius: 18px; color: var(--ink); background: var(--surface); overscroll-behavior: contain; }
.calendar-publish-dialog.calendar-type-picker { width: min(400px, calc(100vw - 32px)); }
.calendar-publish-dialog::backdrop { background: rgb(5 17 29 / .5); backdrop-filter: blur(4px); }
.calendar-publish-heading { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 22px 28px; border-bottom: 1px solid var(--line); background: var(--surface); }
.calendar-publish-heading h2 { margin: 0; font-size: 22px; }.calendar-publish-heading p { margin: 8px 0 0; color: var(--muted); font-size: 13px; }
.calendar-publish-dialog :deep(.training-publish-form) { margin: 0; border: 0; border-radius: 0; box-shadow: none; }
.calendar-type-options { display: flex; gap: 10px; padding: 20px; }
.calendar-type-options button { flex: 1; }
@media(max-width:680px) { .calendar-publish-dialog { width: calc(100vw - 16px); max-height: calc(100dvh - 24px); border-radius: 14px; }.calendar-publish-heading { padding: 18px; }.calendar-publish-dialog :deep(.training-publish-form) { padding: 18px; } }
</style>
