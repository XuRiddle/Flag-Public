const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const moduleObject = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/training-planner.ts'), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports: moduleObject.exports, module: moduleObject });
const { currentWeekRange, defaultTrainingPeriod, defaultWeekdayPlans, selectTrainingPeriod, suggestedEndTime, weekdayForDate } = moduleObject.exports;
const defaults = () => ({ smallTime: '21:15', largeTime: '18:30', location: '操场', weekdays: [3,5,0], enabledPeriods: ['WEEKDAY','WEEKEND'], specialLeavePenalty: { reserve: 0, other: 0 } });
test('批量默认当前日至周日，跨月、跨年和学期边界仍正确', () => {
  const semester = { startsOn: '2026-08-01', endsOn: '2027-01-01' };
  const range = currentWeekRange('2026-09-15', semester);
  assert.equal(range.startDate, '2026-09-15'); assert.equal(range.endDate, '2026-09-20');
  assert.equal(currentWeekRange('2026-09-20', semester).endDate, '2026-09-20');
  assert.equal(currentWeekRange('2026-09-30', semester).endDate, '2026-10-04');
  assert.equal(currentWeekRange('2026-12-30', semester).endDate, '2027-01-01');
});
test('旧配置保留周内小训、周末大训，手动换类型会用该类型时间且不依赖星期', () => {
  const config = defaults(), plans = defaultWeekdayPlans(config);
  const wednesday = plans.find((plan) => plan.weekday === 3);
  assert.equal(wednesday.trainingPeriod, 'WEEKDAY'); assert.equal(wednesday.scheduledTime, '21:15');
  wednesday.scheduledTime = '20:00'; selectTrainingPeriod(wednesday, 'WEEKEND', config);
  assert.equal(wednesday.scheduledTime, '18:30');
  assert.equal(wednesday.endTime, '21:30');
  selectTrainingPeriod(wednesday, 'WEEKDAY', { ...config, smallTime: '21:45' });
  assert.equal(wednesday.scheduledTime, '21:45');
  assert.equal(wednesday.endTime, '22:45');
  assert.equal(plans.find((plan) => plan.weekday === 6).trainingPeriod, 'WEEKEND');
});

test('训练时长支持整数分钟，建议结束时间仅限训练当天', () => {
  assert.equal(suggestedEndTime('18:30', 180), '21:30');
  assert.equal(suggestedEndTime('20:50', 95), '22:25');
  assert.equal(suggestedEndTime('23:30', 29), '23:59');
  for (const invalid of [0, -1, 0.1, 30, 60, 1500, NaN]) assert.equal(suggestedEndTime('23:30', invalid), '');
  assert.equal(suggestedEndTime('', 60), '');
});
test('大训星期按身份单独读取，显式空集合不再默认周末大训', () => {
  const config = { ...defaults(), largeWeekdays: [3, 5], byMemberCategory: {
    RESERVE: { ...defaults(), smallTime: '06:35', largeTime: '16:15', largeWeekdays: [0] },
    FORMAL: { ...defaults(), smallTime: '07:05', largeTime: '16:30', largeWeekdays: [] },
  } };
  assert.equal(defaultTrainingPeriod(config, 3), 'WEEKEND');
  assert.equal(defaultTrainingPeriod(config, 0), 'WEEKDAY');
  const sunday = category => defaultWeekdayPlans(config, category).find(plan => plan.weekday === 0);
  assert.equal(sunday(null).scheduledTime, '21:15');
  assert.equal(sunday('RESERVE').scheduledTime, '16:15');
  assert.equal(sunday('FORMAL').scheduledTime, '07:05');
  assert.ok(defaultWeekdayPlans(config, 'FORMAL').every(plan => plan.trainingPeriod === 'WEEKDAY'));
  assert.equal(defaultTrainingPeriod(config, 6), 'WEEKDAY');
});
test('禁用类型不能被选中，特殊训练需手填时间', () => {
  const config = defaults(), plan = { weekday: weekdayForDate('2026-09-20'), trainingPeriod: '', scheduledTime: '' };
  selectTrainingPeriod(plan, 'SPECIAL', config); assert.equal(plan.trainingPeriod, '');
  selectTrainingPeriod(plan, 'WEEKDAY', config); assert.equal(plan.scheduledTime, '21:15');
  config.enabledPeriods.push('SPECIAL'); selectTrainingPeriod(plan, 'SPECIAL', config); assert.equal(plan.scheduledTime, '');
  const disabled = defaultWeekdayPlans({ ...config, enabledPeriods: [] });
  assert.ok(disabled.every((entry) => entry.trainingPeriod === '' && entry.scheduledTime === ''));
});
