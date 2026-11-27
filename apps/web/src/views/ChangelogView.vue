<script setup lang="ts">
import { formatChineseDate } from '../date-display';
import { IconBook2, IconChevronDown } from '@tabler/icons-vue';
import { changelogEntries } from '../changelog';

const sectionLabels = { added: '新增功能', improved: '功能优化', fixed: '问题修复' };
const latestRelease = changelogEntries[0];
</script>

<template>
  <div class="changelog-page">
    <header class="page-heading-row changelog-heading">
      <div>
        <p class="eyebrow">版本记录</p>
        <h2>更新日志</h2>
        <p>记录功能新增、使用调整和问题修复。详细使用方法可查看用户手册。</p>
      </div>
      <RouterLink class="secondary-button" to="/manual"><IconBook2 :size="17" aria-hidden="true" />用户手册</RouterLink>
    </header>

    <p v-if="latestRelease" class="current-release">当前版本 <strong>{{ latestRelease.version }}</strong></p>

    <ol class="release-list" aria-label="版本更新记录">
      <li v-for="(release, index) in changelogEntries" :key="release.version">
        <details class="panel release-card" :open="index === 0">
          <summary>
            <div class="release-heading">
              <div class="release-meta"><span>版本 {{ release.version }}</span><time :datetime="release.date">{{ formatChineseDate(release.date) }}</time></div>
              <h3>{{ release.title }}</h3>
              <p>{{ release.summary }}</p>
            </div>
            <IconChevronDown class="release-chevron" :size="20" aria-hidden="true" />
          </summary>
          <div class="release-body">
            <section v-for="section in release.sections" :key="section.kind" class="release-section" :aria-labelledby="`release-${release.version}-${section.kind}`">
              <h4 :id="`release-${release.version}-${section.kind}`" :class="section.kind">{{ sectionLabels[section.kind] }}</h4>
              <ul>
                <li v-for="item in section.items" :key="item.title"><strong>{{ item.title }}</strong><p>{{ item.description }}</p></li>
              </ul>
            </section>
          </div>
        </details>
      </li>
    </ol>
    <p v-if="!changelogEntries.length" class="muted">暂无更新记录。</p>
  </div>
</template>

<style scoped>
.changelog-page { max-width: 1120px; }
.changelog-heading { flex-wrap: wrap; align-items: center; }
.changelog-heading .secondary-button { white-space: nowrap; }
.current-release { display: flex; align-items: center; gap: 9px; margin: 0 0 16px; color: var(--muted); font-size: 12px; }
.current-release strong { color: var(--ink); font-weight: 600; }
.release-list { display: grid; gap: 18px; margin: 0; padding: 0; list-style: none; }
.release-card { overflow: hidden; padding: 0; }
.release-card summary { display: flex; align-items: center; gap: 20px; padding: 24px 28px; cursor: pointer; list-style: none; }
.release-card summary::-webkit-details-marker { display: none; }
.release-card summary:hover { background: var(--page-background, #f7f4ee); }
.release-card summary:focus-visible { outline: 2px solid var(--red-700); outline-offset: -3px; border-radius: 10px; }
.release-heading { flex: 1; min-width: 0; }
.release-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; margin-bottom: 12px; font-size: 12px; }
.release-meta span { color: var(--red-700); font-weight: 600; }
.release-meta time { color: var(--muted); }
.release-heading h3 { margin: 0 0 8px; color: var(--ink); font-size: 20px; font-weight: 600; line-height: 1.6; }
.release-heading p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.8; }
.release-chevron { flex: 0 0 auto; color: var(--muted); transition: transform .15s; }
.release-card[open] .release-chevron { transform: rotate(180deg); }
.release-card[open] summary { border-bottom: 1px solid var(--line); }
.release-body { padding: 24px 28px 28px; }
.release-section + .release-section { margin-top: 26px; padding-top: 24px; border-top: 1px solid var(--line); }
.release-section h4 { display: inline-block; margin: 0 0 16px; padding: 5px 9px; border-radius: 5px; color: var(--ink); background: var(--page-background, #f7f4ee); font-size: 12px; font-weight: 600; }
.release-section h4.added { color: var(--red-700); background: var(--red-100); }
.release-section ul { display: grid; gap: 16px; margin: 0; padding-left: 18px; }
.release-section li { padding-left: 3px; color: var(--ink); font-size: 14px; line-height: 1.8; overflow-wrap: anywhere; }
.release-section li::marker { color: var(--muted); }
.release-section li > strong { font-weight: 600; }
.release-section li p { margin: 3px 0 0; color: var(--muted); font-size: 13px; line-height: 1.9; }
.changelog-page a:focus-visible { outline: 2px solid var(--red-700); outline-offset: 4px; }
@media (max-width: 680px) {
  .release-card summary { align-items: flex-start; padding: 19px 18px; gap: 12px; }
  .release-heading h3 { font-size: 18px; }
  .release-chevron { margin-top: 3px; }
  .release-body { padding: 20px 18px; }
  .release-section li p { font-size: 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .release-chevron { transition: none; }
}
</style>
