import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue';
import { api, ApiError, session } from './api';
import { canUseDeveloperCapability } from './view-access';

interface Options<T> {
  endpoint: string;
  name: string;
  defaults: Readonly<T>;
  parse: (value: unknown) => T | undefined;
  publish?: (settings: T) => void;
  savedMessage: string;
}

// Compare individual fields, including those in nested profiles. On reload, reapply
// only those edits to a fresh draft so other developers' changes survive.
function draftEdits<T extends object>(saved: T, draft: T, target?: T): boolean {
  let changed = false;
  for (const key of Object.keys(saved) as (keyof T)[]) {
    if (key === 'revision') continue;
    const before = saved[key], after = draft[key], next = target?.[key];
    if (before && typeof before === 'object' && after && typeof after === 'object') {
      if (draftEdits(before, after, next && typeof next === 'object' ? next : undefined)) changed = true;
    } else if (before !== after) {
      changed = true;
      if (target && Object.hasOwn(target, key)) target[key] = after;
    }
  }
  return changed;
}

export function useDeveloperSettings<T extends { revision: number }>(options: Options<T>) {
  const canManage = computed(() => canUseDeveloperCapability(session.user, 'developer.settings.manage'));
  const settings = shallowRef<T | null>(null);
  const draft = ref(structuredClone(options.defaults)) as Ref<T>;
  const busy = ref<'load' | 'save' | null>(null);
  const needsReload = ref(false);
  const error = ref('');
  const notice = ref('');
  const changed = computed(() => !!settings.value && draftEdits(settings.value, draft.value));
  const canSave = computed(() => canManage.value && !!settings.value && changed.value && !busy.value && !needsReload.value);
  const unavailableMessage = `当前服务版本尚未提供${options.name}设置。`;
  let pending: AbortController | undefined;
  let disposed = false;

  watch(draft, () => {
    if (busy.value) return;
    notice.value = '';
    if (!needsReload.value) error.value = '';
  }, { deep: true, flush: 'sync' });

  function start(phase: 'load' | 'save') {
    const request = new AbortController();
    pending = request;
    busy.value = phase;
    error.value = '';
    notice.value = '';
    return { signal: request.signal, timer: setTimeout(() => request.abort(), 10_000) };
  }

  function finish(timer: ReturnType<typeof setTimeout>) {
    clearTimeout(timer);
    pending = undefined;
    if (!disposed) busy.value = null;
  }

  async function load() {
    if (!canManage.value || busy.value || disposed) return;
    const { signal, timer } = start('load');
    try {
      const result = await api<unknown>(options.endpoint, { signal, cache: 'no-store' });
      if (disposed || !canManage.value) return;
      const current = options.parse(result);
      if (!current) throw new Error('无法识别返回的配置。请重新读取。');
      const nextDraft = structuredClone(current);
      const edited = settings.value && draftEdits(settings.value, draft.value, nextDraft);
      settings.value = current;
      draft.value = nextDraft;
      needsReload.value = false;
      if (edited) notice.value = changed.value ? '已读取最新配置，草稿已保留。请核对后保存。' : '已与最新配置同步。';
    } catch (reason) {
      if (disposed || !canManage.value) return;
      needsReload.value = true;
      if (signal.aborted) error.value = '配置读取超时，请重试。';
      else if (reason instanceof ApiError && reason.status === 404) error.value = unavailableMessage;
      else error.value = reason instanceof Error ? reason.message : '读取配置失败，请重试。';
    } finally {
      finish(timer);
    }
  }

  async function save() {
    if (!canSave.value || !settings.value || disposed) return;
    const selection = options.parse({ ...draft.value, revision: settings.value.revision });
    if (!selection) {
      error.value = '请检查配置后再保存。';
      return;
    }
    const { signal, timer } = start('save');
    try {
      const { revision, ...choices } = selection;
      const result = await api<unknown>(options.endpoint, {
        method: 'PATCH', signal,
        body: JSON.stringify({ expectedRevision: revision, ...choices }),
      });
      if (disposed || !canManage.value) return;
      const saved = options.parse(result);
      if (!saved) throw new Error('无法核对保存结果。');
      settings.value = saved;
      draft.value = structuredClone(saved);
      options.publish?.(saved);
      notice.value = options.savedMessage;
    } catch (reason) {
      if (disposed || !canManage.value) return;
      if (reason instanceof ApiError && reason.status === 409) {
        needsReload.value = true;
        error.value = '全站配置有更新，草稿已保留。请重新读取并核对。';
      } else if (signal.aborted || !(reason instanceof ApiError) || reason.status >= 500) {
        needsReload.value = true;
        error.value = '保存结果待确认，草稿已保留。请重新读取并核对。';
      } else {
        needsReload.value = reason.status === 404;
        error.value = needsReload.value ? unavailableMessage : reason.message;
      }
    } finally {
      finish(timer);
    }
  }

  function discard() {
    if (!settings.value || busy.value) return;
    draft.value = structuredClone(settings.value);
    notice.value = '';
    if (!needsReload.value) error.value = '';
  }

  onMounted(load);
  onBeforeUnmount(() => { disposed = true; pending?.abort(); });
  return { canManage, settings, draft, busy, needsReload, error, notice, changed, canSave, load, save, discard };
}
