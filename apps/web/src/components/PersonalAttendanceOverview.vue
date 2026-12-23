<script setup lang="ts">
import { computed, ref } from 'vue';

const props = defineProps<{
  counts: { recorded: number; present: number; leave: number; absent: number };
  records: { sessionDate: string; sessionType: string }[];
}>();

const statusLabels = { present: '出勤', leave: '请假', absent: '未出勤' } as const;
const statuses = ['present', 'leave', 'absent'] as const;
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

const distribution = computed(() => {
  const { recorded } = props.counts;
  return statuses.map((status) => {
    const count = props.counts[status];
    const share = recorded ? count / recorded : 0;
    return { status, label: statusLabels[status], count, share, shareLabel: recorded ? percent.format(share) : '—' };
  });
});

const ringStops = computed(() => {
  const { present, leave, absent, recorded } = props.counts;
  const stop = (count: number) => recorded ? (count / recorded * 100) + '%' : '0%';
  return {
    '--present-end': stop(present),
    '--leave-end': stop(present + leave),
    '--absent-end': stop(present + leave + absent),
  };
});

const months = computed(() => {
  const counts = new Map<string, { training: number; task: number }>();
  for (const record of props.records) {
    const key = record.sessionDate.slice(0, 7);
    const month = counts.get(key) ?? { training: 0, task: 0 };
    if (record.sessionType === 'TRAINING') month.training++;
    else month.task++;
    counts.set(key, month);
  }
  return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, { training, task }]) => {
    const [year, month] = key.split('-');
    const label = Number(month) + '月';
    return { key, year, label, fullLabel: year + '年' + label, training, task, total: training + task };
  });
});
const largestMonth = computed(() => Math.max(1, ...months.value.map((month) => month.total)));
const spansYears = computed(() => months.value[0]?.year !== months.value.at(-1)?.year);
const selectedMonthKey = ref('');
const selectedMonth = computed(() => months.value.find((month) => month.key === selectedMonthKey.value) ?? months.value.at(-1));
</script>

<template>
  <section class="personal-attendance-overview" aria-label="本学期考勤统计">
    <section class="panel" aria-labelledby="attendance-distribution-title">
      <div class="panel-heading"><h3 id="attendance-distribution-title">考勤分布</h3></div>
      <div class="attendance-distribution">
        <div class="attendance-ring" :style="ringStops">
          <div class="attendance-total">
            <strong>{{ counts.recorded }}</strong>
            <span>已登记场次</span>
          </div>
        </div>
        <ul class="attendance-shares">
          <li v-for="item in distribution" :key="item.status" :class="'attendance-' + item.status">
            <div class="attendance-share-label">
              <span>{{ item.label }}</span>
              <strong>{{ item.count }} 次</strong>
              <small>{{ item.shareLabel }}</small>
            </div>
            <div class="attendance-share-track" aria-hidden="true">
              <span :style="{ width: (item.share * 100) + '%' }"></span>
            </div>
          </li>
        </ul>
      </div>
      <details class="attendance-definitions">
        <summary>统计口径</summary>
        <p>以已登记的训练和任务为分母。出勤含迟到、早退，请假含已批准及补登的事假、病假，未出勤含旷训及任务缺席。已取消场次不计入。</p>
      </details>
    </section>

    <section class="panel" aria-labelledby="attendance-months-title">
      <div class="panel-heading attendance-months-heading">
        <h3 id="attendance-months-title">每月已登记场次</h3>
        <div v-if="selectedMonth" class="attendance-series" aria-hidden="true">
          <span class="attendance-training">训练</span>
          <span class="attendance-task">任务</span>
        </div>
      </div>
      <template v-if="selectedMonth">
        <ul class="attendance-months" aria-label="按月查看训练和任务场次">
          <li v-for="month in months" :key="month.key">
            <button
              type="button"
              class="attendance-month"
              :aria-label="month.fullLabel + '，训练 ' + month.training + ' 场，任务 ' + month.task + ' 场'"
              :aria-pressed="month.key === selectedMonth.key"
              @click="selectedMonthKey = month.key"
            >
              <span class="attendance-plot" aria-hidden="true">
                <span
                  class="attendance-column"
                  :style="{ height: (month.total / largestMonth * 100) + '%', '--training-share': (month.training / month.total * 100) + '%' }"
                >
                  <span>{{ month.total }}</span>
                </span>
              </span>
              <span class="attendance-month-label" aria-hidden="true">
                {{ month.label }}<small v-if="spansYears">{{ month.year }}年</small>
              </span>
            </button>
          </li>
        </ul>
        <p class="attendance-month-detail">
          <strong>{{ selectedMonth.fullLabel }}</strong>
          <span>训练 {{ selectedMonth.training }} 场</span>
          <span>任务 {{ selectedMonth.task }} 场</span>
        </p>
      </template>
      <p v-else class="attendance-chart-empty">暂无可按月汇总的考勤场次</p>
    </section>
  </section>
</template>

<style scoped>
.personal-attendance-overview {
  --attendance-present: var(--success-copy, #216f52);
  --attendance-leave: var(--warning-copy, #8c6325);
  --attendance-absent: var(--danger-copy, #a52332);
  --attendance-training: var(--accent-text);
  --attendance-task: #4e829c;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
  gap: var(--section-gap);
  margin-bottom: var(--section-gap);
  font-variant-numeric: tabular-nums;
}

.personal-attendance-overview > .panel { min-width: 0; container-type: inline-size; }
.attendance-distribution {
  display: grid;
  grid-template-columns: clamp(94px, 34%, 144px) minmax(0, 1fr);
  align-items: center;
  gap: clamp(12px, 2vw, 28px);
}

.attendance-ring {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  border-radius: 50%;
  background: conic-gradient(
    var(--attendance-present) 0% var(--present-end),
    var(--attendance-leave) var(--present-end) var(--leave-end),
    var(--attendance-absent) var(--leave-end) var(--absent-end),
    var(--navy-100) var(--absent-end) 100%
  );
}
.attendance-total {
  display: grid;
  place-content: center;
  width: 82%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: var(--surface);
  color: var(--muted);
  text-align: center;
  font-size: 12px;
}
.attendance-total strong {
  color: var(--ink);
  font-family: var(--display-font);
  font-size: clamp(25px, 3vw, 38px);
  font-weight: 400;
  line-height: 1.05;
}

.attendance-shares { display: grid; gap: 11px; margin: 0; padding: 0; list-style: none; }
.attendance-present { --series-color: var(--attendance-present); }
.attendance-leave { --series-color: var(--attendance-leave); }
.attendance-absent { --series-color: var(--attendance-absent); }
.attendance-training { --series-color: var(--attendance-training); }
.attendance-task { --series-color: var(--attendance-task); }
.attendance-share-label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 6ch;
  align-items: baseline;
  column-gap: 5px;
  color: var(--ink);
  font-size: 13px;
}
.attendance-share-label > span, .attendance-series > span { display: inline-flex; align-items: center; gap: 5px; }
.attendance-share-label small { color: var(--muted); text-align: right; font-size: 12px; }
.attendance-share-label > span::before, .attendance-series > span::before {
  content: '';
  width: 7px;
  height: 7px;
  flex: 0 0 7px;
  border-radius: 50%;
  background: var(--series-color);
}
.attendance-share-track { height: 5px; margin-top: 5px; border-radius: 999px; background: var(--navy-100); }
.attendance-share-track span { display: block; height: 100%; border-radius: inherit; background: var(--series-color); }
.attendance-definitions { margin-top: 12px; color: var(--muted); font-size: 13px; }
.attendance-definitions summary { width: fit-content; padding-block: 8px; cursor: pointer; }
.attendance-definitions p { margin: 6px 0 0; line-height: 1.7; }

.attendance-months-heading { flex-wrap: wrap; gap: 7px 14px; }
.attendance-series { display: flex; gap: 12px; color: var(--muted); font-size: 13px; }
.attendance-months {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(44px, 1fr);
  gap: 4px;
  margin: 0;
  padding: 2px;
  overflow-x: auto;
  list-style: none;
}
.attendance-month {
  display: grid;
  justify-items: center;
  gap: 5px;
  width: 100%;
  padding: 18px 4px 4px;
  border: 0;
  border-radius: 6px;
  color: var(--muted);
  background: transparent;
  line-height: 1.3;
}
.attendance-month:hover, .attendance-month[aria-pressed="true"] { color: var(--ink); background: var(--action-tint); }
.attendance-month:focus-visible { outline: 2px solid var(--navy-900); outline-offset: -2px; }
.attendance-plot {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 100%;
  height: 104px;
  border-bottom: 1px solid var(--line);
}
.attendance-column {
  position: relative;
  width: min(40px, 75%);
  border-radius: 4px 4px 0 0;
  background: linear-gradient(
    to top,
    var(--attendance-training) 0% var(--training-share),
    var(--attendance-task) var(--training-share) 100%
  );
}
.attendance-column > span {
  position: absolute;
  bottom: 100%;
  inset-inline: 0;
  margin-bottom: 2px;
  color: var(--ink);
  font-size: 12px;
  text-align: center;
}
.attendance-month-label { font-size: 13px; }
.attendance-month-label small { display: block; font-size: 12px; }
.attendance-month-detail {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 12px;
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.attendance-month-detail strong { color: var(--ink); }
.attendance-chart-empty {
  display: grid;
  place-items: center;
  min-height: 130px;
  margin: 0;
  color: var(--muted);
  text-align: center;
  font-size: 13px;
}

@media (max-width: 1024px) {
  .personal-attendance-overview { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 270px) {
  .attendance-distribution { grid-template-columns: minmax(0, 1fr); }
  .attendance-ring { width: 114px; justify-self: center; }
}
</style>
