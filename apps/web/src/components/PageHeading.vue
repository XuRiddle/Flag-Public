<script setup lang="ts">
defineProps<{
  eyebrow: string;
  title: string;
  subtitle?: string;
  englishTitle?: string;
}>();
</script>

<template>
  <header class="page-tools page-heading">
    <div class="page-heading-copy">
      <p class="page-eyebrow">{{ eyebrow }}</p>
      <div class="page-title-line">
        <h1>{{ title }}</h1>
        <span v-if="englishTitle" lang="en">{{ englishTitle }}</span>
      </div>
      <p v-if="subtitle" class="page-subtitle">{{ subtitle }}</p>
    </div>
    <slot />
  </header>
</template>

<style scoped>
.page-heading { gap: 14px 24px; margin-bottom: 22px; }
.page-heading-copy { flex: 1 1 280px; min-width: 0; }
.page-eyebrow { margin: 0 0 6px; color: var(--red-700); font-size: var(--text-action); font-weight: 700; letter-spacing: .12em; }
.page-title-line { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 14px; }
.page-title-line h1 { margin: 0; font-family: var(--display-font); font-size: 30px; font-weight: 600; line-height: 1.25; letter-spacing: .025em; }
.page-title-line span { color: var(--muted); font-size: 15px; letter-spacing: .03em; }
.page-subtitle { margin: 8px 0 0; color: var(--muted); font-size: 14px; line-height: 1.6; text-wrap: pretty; }
@media (max-width: 680px) {
  .page-heading { gap: 12px; margin-bottom: 16px; }
  .page-heading-copy { flex-basis: 100%; }
  .page-eyebrow { margin-bottom: 4px; }
  .page-title-line h1 { font-size: 25px; }
  .page-title-line span, .page-subtitle { font-size: 13px; }
  .page-subtitle { margin-top: 5px; }
}
</style>
