<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { IconCircleCheck, IconMail, IconPlus } from '@tabler/icons-vue';
import TrainingSessionForm from '../components/TrainingSessionForm.vue';

const route = useRoute();
const router = useRouter();
const initialGroupId = computed(() => typeof route.query.groupId === 'string' ? route.query.groupId : '');
const publicationNumber = ref(0);
const busy = ref('');
const result = ref<{ id?: string; message: string; count: number } | null>(null);
const resultHeading = ref<HTMLElement | null>(null);
const attendanceLocation = computed(() => ({ name: 'attendance', query: result.value?.id ? { sessionId: result.value.id } : {} }));
const notificationLocation = computed(() => ({ path: '/notifications', query: {
  sourceType: 'SESSION', ...(result.value?.id && result.value.count === 1 ? { sourceId: result.value.id } : {}),
} }));

async function published(id: string | undefined, message: string, count = 1) {
  busy.value = '';
  result.value = { id, message, count };
  await nextTick();
  resultHeading.value?.focus();
}
function continuePublishing() {
  result.value = null;
  publicationNumber.value++;
}
watch(initialGroupId, continuePublishing);
// Keep an in-flight write visible until the server has confirmed its result.
onBeforeRouteLeave(() => busy.value !== 'create');
onBeforeRouteUpdate(() => busy.value !== 'create');
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">训练安排</p><h2>发布训练</h2><p>安排训练或出队任务，核对日期、发布对象与人员名单后确认发布。</p></div>
    <RouterLink class="secondary-button" to="/attendance">查看考勤统计</RouterLink>
  </section>
  <section v-if="result" class="panel publication-result" role="status">
    <IconCircleCheck :size="38" aria-hidden="true" />
    <h3 ref="resultHeading" tabindex="-1">发布完成</h3>
    <p>{{ result.message }}</p>
    <div class="publication-result-actions">
      <button class="primary-button" type="button" @click="continuePublishing"><IconPlus :size="17" aria-hidden="true" />继续发布</button>
      <RouterLink v-if="result.id" class="secondary-button" :to="notificationLocation"><IconMail :size="17" aria-hidden="true" />{{ result.count > 1 ? '选择场次发邮件提醒' : '邮件提醒参加人员' }}</RouterLink>
      <RouterLink class="secondary-button" :to="attendanceLocation">{{ result.id ? '查看本场考勤' : '查看考勤统计' }}</RouterLink>
    </div>
    <p v-if="result.id && result.count > 1" class="publication-mail-hint">批量发布后，邮件按场次分别预览、确认发送。</p>
  </section>
  <TrainingSessionForm v-else :key="`${initialGroupId}-${publicationNumber}`" :initial-group-id="initialGroupId" @busy-change="busy = $event" @cancel="router.push('/attendance')" @created="published" />
</template>

<style scoped>
.publication-result { padding: 38px; text-align: center; }
.publication-result > svg { color: var(--navy-900); }
.publication-result h3 { margin: 16px 0 10px; }
.publication-result p { color: var(--muted); line-height: 1.8; }
.publication-result-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 24px; }
.publication-mail-hint { margin-top: 18px; }
@media (max-width: 680px) { .page-heading-row > a { margin-top: 10px; } .publication-result { padding: 24px 16px; } }
</style>
