<script setup lang="ts">
import type { ScorePair } from '../volunteer-policy';
import ScoreInput from './ScoreInput.vue';
defineProps<{ labels: Record<string, string>; values: Record<string, ScorePair> }>();
</script>

<template>
  <div class="identity-scores">
    <div class="score-row score-labels" aria-hidden="true"><span>事项</span><span>预备役</span><span>其他身份</span></div>
    <div v-for="(label, key) in labels" :key="key" class="score-row">
      <strong>{{ label }}</strong>
      <div><span>预备役</span><ScoreInput v-model="values[key].reserve" :label="label + '预备役分值'" /></div>
      <div><span>其他身份</span><ScoreInput v-model="values[key].other" :label="label + '其他身份分值'" /></div>
    </div>
  </div>
</template>

<style scoped>
.score-row {
  display: grid; grid-template-columns: 1.2fr 1fr 1fr; align-items: center;
  padding: 10px 12px; gap: 8px 16px; font-size: var(--text-body);
}
.score-row + .score-row:not(:nth-child(2)) { border-top: 1px solid var(--line); }
.score-labels { background: var(--action-tint); color: var(--muted); border-radius: var(--control-radius); font-size: var(--text-small); font-weight: 600; }
.score-row div > span { display: none; }
@media(max-width:680px) {
  .score-row { grid-template-columns: repeat(2,minmax(0,1fr)); padding-inline: 0; gap: 8px; }
  .score-row strong { grid-column: 1 / -1; }
  .score-labels { display: none; }
  .score-row div > span { display: block; font-size: var(--text-small); color: var(--muted); margin-bottom: 5px; }
}
</style>
