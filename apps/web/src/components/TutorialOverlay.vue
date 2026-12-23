<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, refreshSession, session } from '../api';
import { tutorialSteps, type TutorialModuleCode, type TutorialStep } from '../tutorial-catalog';

interface TutorialModuleContext {
  code: TutorialModuleCode;
  version: number;
  title: string;
  description: string;
  status: 'COMPLETED' | 'SKIPPED' | null;
}
interface TutorialContext {
  modules: TutorialModuleContext[];
  pendingModules: TutorialModuleContext[];
  shouldAutoStart: boolean;
}
interface TargetRect { top: number; left: number; right: number; bottom: number; width: number; height: number }
const emit = defineEmits<{ 'navigation-target': [visible: boolean] }>();

const router = useRouter();
const route = useRoute();
const active = ref(false);
const preparing = ref(false);
const index = ref(0);
const steps = ref<TutorialStep[]>([]);
const context = ref<TutorialContext | null>(null);
const error = ref('');
const rect = reactive<TargetRect>({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
const card = reactive({ top: 20, left: 20, width: 330 });
let targetElement: HTMLElement | null = null;
let targetClickHandler: ((event: MouseEvent) => void) | null = null;
let preparationToken = 0;
let permissionCheckTimer: number | undefined;

const current = computed(() => steps.value[index.value] ?? null);
const currentModule = computed(() => context.value?.modules.find((item) => item.code === current.value?.moduleCode) ?? null);
const progress = computed(() => steps.value.length ? Math.round(((index.value + 1) / steps.value.length) * 100) : 0);
const overlayBlocks = computed(() => {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return [
    { top: 0, left: 0, width, height: Math.max(0, rect.top) },
    { top: rect.top, left: 0, width: Math.max(0, rect.left), height: rect.height },
    { top: rect.top, left: rect.right, width: Math.max(0, width - rect.right), height: rect.height },
    { top: rect.bottom, left: 0, width, height: Math.max(0, height - rect.bottom) },
  ];
});

async function loadContext() {
  if (!session.user || active.value) return;
  try {
    await refreshSession();
    if (session.user?.mustChangePassword) return;
    context.value = await api<TutorialContext>('/tutorial/context');
    // Background checks update available modules; tutorials start only from the user's click.
  } catch {
    // 教程加载失败不能阻止用户使用业务功能。
  }
}

async function startManual() {
  // The highlighted replay button also advances the current tutorial when clicked.
  if (active.value) return;
  try {
    await refreshSession();
    context.value = await api<TutorialContext>('/tutorial/context');
    await start(context.value.modules.map((item) => item.code));
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '新手教程暂时无法打开';
  }
}

async function start(moduleCodes: TutorialModuleCode[]) {
  const nextSteps = tutorialSteps(moduleCodes);
  if (!nextSteps.length) return;
  steps.value = nextSteps;
  index.value = 0;
  active.value = true;
  error.value = '';
  document.documentElement.classList.add('tutorial-running');
  await prepareCurrent();
}

async function prepareCurrent() {
  const step = current.value;
  if (!step || !active.value) return;
  const token = ++preparationToken;
  preparing.value = true;
  detachTarget();
  if (route.path !== step.route) await router.push(step.route);
  if (token !== preparationToken || !active.value) return;
  emit('navigation-target', step.selector.includes('data-tutorial="nav-'));
  await nextTick();

  let found: HTMLElement | null = null;
  for (let attempt = 0; attempt < 30 && token === preparationToken; attempt += 1) {
    found = findVisibleTarget(step.selector);
    if (found) break;
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  if (token !== preparationToken || !active.value) return;
  if (!found) {
    preparing.value = false;
    await advance();
    return;
  }
  targetElement = found;
  targetElement.classList.add('tutorial-active-target');
  targetElement.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  await new Promise((resolve) => window.setTimeout(resolve, 180));
  if (token !== preparationToken || !active.value || targetElement !== found) return;
  updateGeometry();
  targetClickHandler = () => window.setTimeout(() => void advance(), 120);
  found.addEventListener('click', targetClickHandler, { capture: true, once: true });
  preparing.value = false;
}

function findVisibleTarget(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((element) => {
    const bounds = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return bounds.width > 0 && bounds.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  }) ?? null;
}

function updateGeometry() {
  if (!targetElement || !active.value) return;
  const bounds = targetElement.getBoundingClientRect();
  const padding = 7;
  rect.top = Math.max(0, bounds.top - padding);
  rect.left = Math.max(0, bounds.left - padding);
  rect.right = Math.min(window.innerWidth, bounds.right + padding);
  rect.bottom = Math.min(window.innerHeight, bounds.bottom + padding);
  rect.width = rect.right - rect.left;
  rect.height = rect.bottom - rect.top;

  const margin = 16;
  const width = Math.min(350, window.innerWidth - margin * 2);
  card.width = width;
  if (rect.right + width + margin < window.innerWidth) {
    card.left = rect.right + margin;
    card.top = clamp(rect.top, margin, window.innerHeight - 260);
  } else if (rect.left - width - margin > 0) {
    card.left = rect.left - width - margin;
    card.top = clamp(rect.top, margin, window.innerHeight - 260);
  } else {
    card.left = clamp(rect.left + rect.width / 2 - width / 2, margin, window.innerWidth - width - margin);
    card.top = rect.bottom + 220 < window.innerHeight
      ? rect.bottom + margin
      : Math.max(margin, rect.top - 230);
  }
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

async function advance() {
  if (!active.value || preparing.value) return;
  const finishedStep = current.value;
  const nextStep = steps.value[index.value + 1];
  if (finishedStep && (!nextStep || nextStep.moduleCode !== finishedStep.moduleCode)) {
    await finishModules([finishedStep.moduleCode], 'complete');
  }
  if (index.value >= steps.value.length - 1) {
    closeTutorial();
    await loadContext();
    return;
  }
  index.value += 1;
  await prepareCurrent();
}

async function skipTutorial() {
  if (!active.value) return;
  const remaining = [...new Set(steps.value.slice(index.value).map((step) => step.moduleCode))];
  await finishModules(remaining, 'skip');
  closeTutorial();
}

async function finishModules(moduleCodes: TutorialModuleCode[], action: 'complete' | 'skip') {
  if (!moduleCodes.length) return;
  try {
    await api(`/tutorial/${action}`, {
      method: 'POST',
      body: JSON.stringify({ moduleCodes }),
    });
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '教程进度保存失败';
  }
}

function closeTutorial() {
  active.value = false;
  emit('navigation-target', false);
  preparationToken += 1;
  detachTarget();
  document.documentElement.classList.remove('tutorial-running');
}

function detachTarget() {
  if (targetElement) {
    targetElement.classList.remove('tutorial-active-target');
    if (targetClickHandler) targetElement.removeEventListener('click', targetClickHandler, true);
  }
  targetElement = null;
  targetClickHandler = null;
}

function blockStyle(block: { top: number; left: number; width: number; height: number }) {
  return { top: `${block.top}px`, left: `${block.left}px`, width: `${block.width}px`, height: `${block.height}px` };
}

onMounted(() => {
  window.addEventListener('resize', updateGeometry);
  window.addEventListener('scroll', updateGeometry, true);
  void loadContext();
  permissionCheckTimer = window.setInterval(() => void loadContext(), 60_000);
});
watch(() => session.user?.mustChangePassword, (next, previous) => {
  if (previous && next === false) void loadContext();
});
onBeforeUnmount(() => {
  closeTutorial();
  window.removeEventListener('resize', updateGeometry);
  window.removeEventListener('scroll', updateGeometry, true);
  window.clearInterval(permissionCheckTimer);
});

defineExpose({ startManual, checkForUpdates: loadContext });
</script>

<template>
  <Teleport to="body">
    <template v-if="active && current">
      <button
        v-for="(block, blockIndex) in overlayBlocks"
        :key="blockIndex"
        class="tutorial-shade-block"
        :style="blockStyle(block)"
        type="button"
        aria-label="进入下一步教程"
        @click="advance"
      ></button>
      <div class="tutorial-focus-ring" :style="{ top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` }"></div>
      <aside class="tutorial-callout" :style="{ top: `${card.top}px`, left: `${card.left}px`, width: `${card.width}px` }" role="dialog" aria-live="polite">
        <div class="tutorial-progress"><span :style="{ width: `${progress}%` }"></span></div>
        <small>{{ currentModule?.title || '新手教程' }} · {{ index + 1 }}/{{ steps.length }}</small>
        <h3>{{ current.title }}</h3>
        <p>{{ current.description }}</p>
        <div v-if="error" class="tutorial-error">{{ error }}</div>
        <div class="tutorial-callout-actions">
          <button class="secondary-button" type="button" @click="skipTutorial">跳过教程</button>
          <button class="primary-button" type="button" :disabled="preparing" @click="advance">{{ index === steps.length - 1 ? '完成教程' : '下一步' }}</button>
        </div>
      </aside>
    </template>
  </Teleport>
</template>
