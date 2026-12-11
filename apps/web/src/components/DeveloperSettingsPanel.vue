<script setup lang="ts">
import { IconAlertCircle, IconCircleCheck, IconRefresh } from '@tabler/icons-vue';

defineProps<{
  id: string;
  title: string;
  description: string;
  loaded: boolean;
  busy: 'load' | 'save' | null;
  changed: boolean;
  canSave: boolean;
  needsReload: boolean;
  error: string;
  notice: string;
}>();
const emit = defineEmits<{ reload: []; save: []; discard: [] }>();
</script>

<template>
  <section :id="id" class="panel developer-settings" :aria-labelledby="`${id}-heading`">
    <header class="developer-settings-heading">
      <h3 :id="`${id}-heading`">{{ title }}</h3>
      <p>{{ description }}</p>
    </header>

    <div v-if="!loaded" class="developer-settings-empty">
      <p v-if="error" class="developer-settings-error" role="alert"><IconAlertCircle aria-hidden="true" />{{ error }}</p>
      <p v-else role="status">正在读取配置…</p>
      <button v-if="!busy" type="button" class="secondary-button" @click="emit('reload')">
        <IconRefresh :size="17" aria-hidden="true" />重新读取
      </button>
    </div>

    <form v-else @submit.prevent="emit('save')">
      <fieldset :disabled="!!busy" class="developer-settings-fields">
        <legend class="developer-settings-legend">{{ title }}</legend>
        <slot />
      </fieldset>

      <footer class="developer-settings-footer" :class="{ 'developer-settings-footer--sticky': changed || !!notice || needsReload || busy === 'save' }">
        <p v-if="error" class="developer-settings-error" role="alert"><IconAlertCircle aria-hidden="true" />{{ error }}</p>
        <p v-else class="developer-settings-status" role="status">
          <span v-if="changed && !busy" class="developer-settings-unsaved" aria-hidden="true"></span>
          <IconCircleCheck v-else-if="!busy" aria-hidden="true" />
          {{ busy === 'save' ? '正在保存…' : busy === 'load' ? '正在读取…' : notice || (changed ? '有未保存的修改' : '已与全站配置同步') }}
        </p>
        <div class="developer-settings-actions">
          <button type="button" :class="needsReload ? 'secondary-button' : 'text-button'" :disabled="!!busy" @click="emit('reload')">
            <IconRefresh :size="17" aria-hidden="true" />重新读取
          </button>
          <button v-if="changed" type="button" class="secondary-button" :disabled="!!busy" @click="emit('discard')">放弃修改</button>
          <button type="submit" class="primary-button" :disabled="!canSave">{{ busy === 'save' ? '正在保存…' : '保存更改' }}</button>
        </div>
      </footer>
    </form>
  </section>
</template>

<style scoped>
.panel.developer-settings {
  --settings-padding: clamp(16px, 2.6vw, 28px);
  min-width: 0;
  padding: 0;
  color: var(--ink);
}
.developer-settings-heading { padding: var(--settings-padding); border-bottom: 1px solid var(--line); }
.developer-settings-heading h3 { margin: 0; font-size: clamp(18px, 2vw, 22px); line-height: 1.35; }
.developer-settings-heading p { margin: 7px 0 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
.developer-settings-fields { min-width: 0; margin: 0; padding: var(--settings-padding); border: 0; }
.developer-settings-legend { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.developer-settings-empty { min-height: 140px; padding: var(--settings-padding); color: var(--muted); font-size: 14px; }
.developer-settings-empty p { margin: 0 0 16px; }
.developer-settings-footer {
  display: flex;
  gap: 8px 18px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  padding: 11px var(--settings-padding);
  border-top: 1px solid var(--line);
  border-radius: 0 0 13px 13px;
  background: var(--surface);
}
.developer-settings-footer--sticky { position: sticky; z-index: 2; bottom: 0; }
.developer-settings-status,
.developer-settings-error { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; line-height: 1.5; }
.developer-settings-status { color: var(--muted); }
.developer-settings-error { color: var(--danger-copy, var(--red-700)); }
.developer-settings-footer > p { flex: 1 1 190px; margin: 0; }
.developer-settings-status svg, .developer-settings-error svg { width: 17px; height: 17px; flex: 0 0 17px; }
.developer-settings-unsaved { flex: 0 0 7px; height: 7px; margin: 6px 4px 0; border-radius: 50%; background: var(--action-accent); }
.developer-settings-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; max-width: 100%; margin-inline-start: auto; }
.developer-settings-actions > button, .developer-settings-empty > button { min-height: 44px; }
.developer-settings-actions .text-button { display: inline-flex; align-items: center; gap: 5px; padding-inline: 8px; }

.developer-settings :deep(.settings-group + .settings-group) { margin-top: 24px; padding-top: 22px; border-top: 1px solid var(--line); }
.developer-settings :deep(.settings-group h4) { margin: 0 0 12px; font-size: 15px; line-height: 1.5; }
.developer-settings :deep(.settings-group-hint) { margin: 10px 0 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.developer-settings :deep(.settings-range-grid) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr)); gap: 8px 18px; }
.developer-settings :deep(.settings-range) { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 10px; align-items: center; font-size: 13px; }
.developer-settings :deep(.settings-range input) { grid-column: 1 / -1; width: 100%; min-width: 0; min-height: 44px; margin: 0; accent-color: var(--action-accent); }
.developer-settings :deep(.settings-range input:focus-visible) { outline: 2px solid var(--focus-ring, var(--action-accent)); outline-offset: 2px; border-radius: 6px; }
.developer-settings :deep(.settings-range output) { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

@media (max-width: 600px) {
  .developer-settings-actions { width: 100%; }
  .developer-settings-actions > button { flex: 1 1 auto; padding-inline: 8px; }
  .developer-settings-actions .text-button { justify-content: center; }
}
@media (max-height: 520px) { .developer-settings-footer--sticky { position: static; } }
</style>
