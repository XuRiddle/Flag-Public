<script setup lang="ts">
import { colleges } from '../colleges';
import { useScoreEditor } from '../score-settings';
import { achievementLabels, identityLabels, leaveLabels, manualScoreLabels, penaltyLabels } from '../volunteer-policy';
import PolicySection from './PolicySection.vue';
import ScoreInput from './ScoreInput.vue';
import IdentityScores from './IdentityScores.vue';

const incidents = Object.fromEntries(Object.entries(penaltyLabels).filter(([key]) => !(key in leaveLabels)));
const { sections, semester, load, busy, loading, error, feedback } = useScoreEditor();
function uniformColleges() {
  if (!sections.value) return;
  for (const name of colleges) sections.value.colleges[name] = { fullHours: null, multiplier: 1 };
  feedback.value.colleges = undefined;
}
</script>

<template>
  <section id="volunteer-policy" class="policy-panel">
    <div class="policy-top">
      <span v-if="semester">{{ semester.name }}<template v-if="semester.status === 'CLOSED'"> · 已封账</template></span>
      <span class="sign-guide">正数加分 · 负数减分 · 0 不计分</span>
      <button class="text-button" type="button" :disabled="busy" @click="load">重新读取</button>
    </div>
    <p class="policy-scope">改分后将按本学期原始考勤和已登记的预设事项重算，已封账场次也会更新。已结算学期请在
      <RouterLink to="/reports">统计导出</RouterLink> 单独预览并生成新版本。</p>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <p v-if="loading && !sections" class="muted" role="status">正在读取志愿时长设置…</p>
    <template v-if="sections">
      <PolicySection name="distribution" title="全队发放规则" open>
        <div class="policy-grid">
          <div class="field-label"><span>基础满分</span>
            <ScoreInput v-model="sections.distribution.baseScore" label="基础满分" :min="1" :max="10000" unsigned />
          </div>
          <label class="field-label">
            <span>全队满志愿时长（小时）</span>
            <input v-model.number="sections.distribution.fullHours" type="number" min="0" max="500" step="0.01" required />
          </label>
          <label class="field-label"><span>时长保留小数位</span>
            <select v-model.number="sections.distribution.decimals">
              <option :value="0">整数（四舍五入）</option><option :value="1">1 位小数</option><option :value="2">2 位小数</option>
            </select>
          </label>
        </div>
        <label class="check-label"><input v-model="sections.distribution.capAtFullHours" type="checkbox" />发放时长不超过所在书院满时长</label>
        <p class="muted">预计时长 = 满时长 ×（得分 ÷ 基础满分）× 身份系数 × 书院系数</p>
      </PolicySection>

      <PolicySection name="colleges" title="各书院发放规则">
        <div class="college-tools">
          <span class="muted">满时长留空时跟随全队</span>
          <button type="button" class="text-button" @click="uniformColleges">所有书院跟随全队</button>
        </div>
        <table>
          <thead><tr><th>书院</th><th>满时长（小时）</th><th>书院系数</th></tr></thead>
          <tbody>
            <tr v-for="college in colleges" :key="college">
              <th scope="row">{{ college }}</th>
              <td><input :value="sections.colleges[college].fullHours ?? ''" type="number" min="0" max="500" step="0.01"
                :placeholder="`全队 ${sections.distribution.fullHours}`" :aria-label="`${college}满志愿时长`"
                @input="sections.colleges[college].fullHours = ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value)" /></td>
              <td><input v-model.number="sections.colleges[college].multiplier" type="number" min="0" max="10" step="0.0001" required :aria-label="`${college}乘算系数`" /></td>
            </tr>
          </tbody>
        </table>
      </PolicySection>

      <PolicySection name="identity" title="身份系数与发放方式">
        <div class="policy-grid">
          <label v-for="(label, key) in identityLabels" :key="key" class="field-label">
            <span>{{ label }}系数</span>
            <input v-model.number="sections.identity.coefficients[key]" type="number" min="0" max="10" step="0.0001" required />
          </label>
        </div>
        <label class="check-label"><input v-model="sections.identity.fixedHours.retained" type="checkbox" />留队按固定比例发放，不随得分变化</label>
        <label class="check-label"><input v-model="sections.identity.fixedHours.retired" type="checkbox" />已退队按固定比例发放，不随得分变化</label>
      </PolicySection>

      <PolicySection name="leave" title="训练请假分值" open>
        <IdentityScores :labels="leaveLabels" :values="sections.leave" />
        <p class="muted">与「训练默认信息设置」同步。病假使用单独分值。</p>
      </PolicySection>

      <PolicySection name="training" title="训练正常出勤分值" open>
        <div class="policy-grid">
          <div class="field-label"><span>小训练</span><ScoreInput v-model="sections.training.WEEKDAY" label="小训练正常出勤分值" /></div>
          <div class="field-label"><span>大训练</span><ScoreInput v-model="sections.training.WEEKEND" label="大训练正常出勤分值" /></div>
          <div class="field-label"><span>特殊训练</span><ScoreInput v-model="sections.training.SPECIAL" label="特殊训练正常出勤分值" optional /></div>
        </div>
        <p class="muted">特殊训练留空按 0 分计算。更改后，本学期已有的正常出勤也会同步更新。</p>
      </PolicySection>

      <PolicySection name="tasks" title="任务计分" data-tutorial="task-scoring-settings" open>
        <table class="task-rules">
          <thead><tr><th>类别</th><th>正常出任务</th><th>迟到、早退或缺勤</th></tr></thead>
          <tbody><tr v-for="size in (['LARGE', 'SMALL'] as const)" :key="size">
            <th scope="row">{{ size === 'LARGE' ? '大任务' : '小任务' }}</th>
            <td><ScoreInput v-model="sections.tasks.normal[size]" :label="(size === 'LARGE' ? '大任务' : '小任务') + '正常出勤分值'" /></td>
            <td><ScoreInput v-model="sections.tasks.exception[size]" :label="(size === 'LARGE' ? '大任务' : '小任务') + '异常分值'" /></td>
          </tr></tbody>
        </table>
        <p class="muted">正常与异常分别计分，每人每场只计一项。</p>
      </PolicySection>

      <PolicySection name="incidents" title="考勤与纪律预设">
        <IdentityScores :labels="incidents" :values="sections.incidents" />
        <p class="muted">适用于训练、未标注大小的旧任务和职责范围内的预设计分。</p>
      </PolicySection>
      <PolicySection name="manual" title="手动计分事项与竞赛">
        <IdentityScores :labels="manualScoreLabels" :values="sections.manual.scores" />
        <p class="muted">预设事项随规则重新计算。人工输入的具体分数和已撤销事项保持原样。</p>
        <h4>竞赛等级系数</h4>
        <div class="policy-grid factors">
          <label v-for="(label,key) in achievementLabels" :key="key" class="field-label"><span>{{ label }}</span>
            <input v-model.number="sections.manual.factors[key]" type="number" min="0" max="10" step="0.0001" required />
          </label>
        </div>
      </PolicySection>
    </template>
  </section>
</template>

<style scoped>
.policy-panel { display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; }
.policy-top, .college-tools { display: flex; gap: 8px 20px; align-items: center; flex-wrap: wrap; font-size: var(--text-small); color: var(--muted); }
.policy-top button, .college-tools button { margin-left: auto; }
.sign-guide { color: var(--ink); font-weight: 600; }
.policy-scope { margin: 0; font-size: var(--text-small); color: var(--muted); line-height: 1.6; }
.policy-scope a { color: var(--navy-900); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
.policy-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; align-items: end; }
.factors { grid-template-columns: repeat(4,minmax(0,1fr)); }
.policy-grid .field-label { min-width: 0; margin: 0; }
.policy-panel .check-label { margin-top: 14px; }
.policy-panel .muted { margin: 12px 0 0; font-size: var(--text-small); line-height: 1.6; }
.college-tools { margin-bottom: 12px; }
.college-tools .muted { margin: 0; }
.policy-panel table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.policy-panel th, .policy-panel td { text-align: left; padding: 10px 12px; font-size: var(--text-body); }
.policy-panel tbody tr + tr { border-top: 1px solid var(--line); }
.policy-panel th { font-weight: 600; }
.policy-panel thead th { color: var(--muted); font-size: var(--text-small); background: var(--action-tint); }
.policy-panel input[type=number], .policy-panel select {
  width: 100%; min-width: 0; min-height: var(--control-height);
  border: 1px solid var(--control-border); border-radius: var(--control-radius);
  padding: 8px 10px; background: var(--surface); color: var(--ink); font-size: var(--control-font-size);
  font-variant-numeric: tabular-nums;
}
@media(max-width:900px) {
  .policy-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
@media(max-width:680px) {
  .policy-grid { grid-template-columns: minmax(0,1fr); gap: 12px; }
  .policy-panel th, .policy-panel td { padding: 8px 3px; font-size: 13px; }
  .policy-panel th:first-child { width: 22%; }
  .task-rules th:first-child { width: 17%; }
  .policy-panel input[type=number], .policy-panel select { font-size: 16px; padding-inline: 6px; }
}
</style>
