<script setup lang="ts">
import { onActivated, ref } from 'vue';
import { api, isObserver } from '../api';
import WeekdayBar from './WeekdayBar.vue';
import { trainingPeriodLabels, trainingPeriods, type TrainingDefaults } from '../training-planner';
interface TrainingConfig {
  semester: { id: string; name: string; status: string }; version: string; defaults: TrainingDefaults;
  penalties: { WEEKDAY_LEAVE: { reserve: number; other: number }; WEEKEND_LEAVE: { reserve: number; other: number } };
}
const config = ref<TrainingConfig | null>(null);
const busy = ref(false);
const error = ref('');
const notice = ref('');
let savedConfig = '';
async function load() {
  if (busy.value) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    config.value = await api<TrainingConfig>('/scoring/training-config');
    savedConfig = JSON.stringify(config.value);
  }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '训练默认信息读取失败'; }
  finally { busy.value = false; }
}
async function save() {
  if (!config.value || busy.value || isObserver.value) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ version: string; message: string }>(`/scoring/training-config/${config.value.semester.id}`, {
      method: 'PATCH', body: JSON.stringify({ expectedVersion: config.value.version, defaults: config.value.defaults, penalties: config.value.penalties }),
    });
    config.value.version = result.version;
    savedConfig = JSON.stringify(config.value);
    notice.value = '训练默认信息已保存。下次发布使用新设置，已发布场次的类型、时间和请假扣分保持原规则。';
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '训练默认信息保存失败'; }
  finally { busy.value = false; }
}
onActivated(() => {
  if (!config.value || JSON.stringify(config.value) === savedConfig) void load();
});
</script>
<template>
  <section id="training-defaults" class="panel training-defaults-panel">
    <div class="panel-heading"><div><p class="eyebrow">训练默认信息</p><h3>训练发布与请假扣分设置</h3><p class="muted">{{ config?.semester.name }} · 管理员可修改，观察者只读</p></div><button class="text-button" type="button" :disabled="busy" @click="load">重新读取</button></div>
    <p v-if="busy && !config" class="muted" role="status">正在读取训练默认信息…</p>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-if="notice" class="alert success" role="status">{{ notice }}</p>
    <form v-if="config" @submit.prevent="save">
      <fieldset class="training-defaults-fields" :disabled="isObserver || busy || config.semester.status === 'CLOSED'">
        <div class="defaults-time-grid"><label class="field-label"><span>小训练默认集合时间</span><input v-model="config.defaults.smallTime" type="time" required /></label><label class="field-label"><span>大训练默认集合时间</span><input v-model="config.defaults.largeTime" type="time" required /></label><label class="field-label"><span>默认集合地点</span><input v-model="config.defaults.location" maxlength="120" required /></label></div>
        <h4>默认训练星期</h4><WeekdayBar v-model="config.defaults.weekdays" :disabled="isObserver || busy || config.semester.status === 'CLOSED'" label="默认训练星期" />
        <h4>启用类型与请假扣分</h4><p class="training-settings-note">开启并保存后才允许发布该类训练，所有发布账号均受此限制。填写扣除的正数，0 表示不扣分；特殊训练的集合时间由发布者填写。</p>
        <div class="training-penalty-rows">
          <div v-for="period in trainingPeriods" :key="period" class="training-penalty-row">
            <label class="training-enabled setting-toggle"><span class="setting-toggle-copy">{{ trainingPeriodLabels[period] }}<small>{{ config.defaults.enabledPeriods.includes(period) ? '允许发布' : '未启用' }}</small></span><input v-model="config.defaults.enabledPeriods" class="setting-toggle-input" type="checkbox" role="switch" :aria-label="`${trainingPeriodLabels[period]}允许发布`" :value="period" /><span class="setting-toggle-track" aria-hidden="true"></span></label>
            <template v-for="identity in (['reserve', 'other'] as const)" :key="identity">
              <label class="field-label"><span>{{ identity === 'reserve' ? '预备役' : '其他队员' }}请假扣分</span><input v-if="period === 'SPECIAL'" v-model.number="config.defaults.specialLeavePenalty[identity]" :aria-label="`${trainingPeriodLabels[period]}${identity === 'reserve' ? '预备役' : '其他队员'}请假扣分`" type="number" inputmode="decimal" min="0" max="1000" step="0.01" required /><input v-else v-model.number="config.penalties[period === 'WEEKDAY' ? 'WEEKDAY_LEAVE' : 'WEEKEND_LEAVE'][identity]" :aria-label="`${trainingPeriodLabels[period]}${identity === 'reserve' ? '预备役' : '其他队员'}请假扣分`" type="number" inputmode="decimal" min="0" max="1000" step="0.01" required /></label>
            </template>
          </div>
        </div>
        <p class="form-note">病假继续采用志愿时长设置中的病假规则。这里的默认星期只用于批量表单预选；每场训练仍由发布者决定类型。新学期继承这些设置，已发布场次和已有计分不回改。停用类型不影响已发布场次的正常请假。</p>
        <button v-if="!isObserver" class="primary-button" type="submit" :disabled="busy || !config.defaults.weekdays.length">{{ busy ? '保存中…' : '保存训练默认信息' }}</button>
      </fieldset>
    </form>
  </section>
</template>
<style scoped>
.training-defaults-panel { margin-bottom:24px;scroll-margin-top:24px; }.panel-heading p { margin:8px 0 0;font-size:13px; }
.training-defaults-fields { min-width:0;margin:0;padding:0;border:0; }.defaults-time-grid { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px; }
h4 { margin:22px 0 12px;font-size:16px; }.training-settings-note { color:var(--muted);font-size:13px;line-height:1.8; }
.training-penalty-row { display:grid;grid-template-columns:minmax(150px,1fr) 1fr 1fr;align-items:center;gap:18px;padding:18px 0;border-bottom:1px solid var(--line); }
.training-penalty-row .field-label { min-width:0;margin:0; }.training-enabled { display:flex; }.form-note { margin:18px 0; }
@media(max-width:680px) { .defaults-time-grid { grid-template-columns:minmax(0,1fr);gap:0; }.training-penalty-row { grid-template-columns:repeat(2,minmax(0,1fr));gap:12px; }.training-enabled { grid-column:1/-1;min-height:40px; } input:not([type='checkbox']) { min-width:0;max-width:100%;font-size:16px;min-height:44px; } }
</style>
