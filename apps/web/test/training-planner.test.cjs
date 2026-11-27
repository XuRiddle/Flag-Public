const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const moduleObject = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/training-planner.ts'), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports: moduleObject.exports, module: moduleObject });
const { currentWeekRange, defaultWeekdayPlans, selectTrainingPeriod, weekdayForDate } = moduleObject.exports;
const defaults = () => ({ smallTime: '21:15', largeTime: '18:30', location: '操场', weekdays: [3,5,0], enabledPeriods: ['WEEKDAY','WEEKEND'], specialLeavePenalty: { reserve: 0, other: 0 } });
test('批量默认当前日至周日，跨月、跨年和学期边界仍正确', () => {
  const semester = { startsOn: '2026-08-01', endsOn: '2027-01-01' };
  const range = currentWeekRange('2026-09-15', semester);
  assert.equal(range.startDate, '2026-09-15'); assert.equal(range.endDate, '2026-09-20');
  assert.equal(currentWeekRange('2026-09-20', semester).endDate, '2026-09-20');
  assert.equal(currentWeekRange('2026-09-30', semester).endDate, '2026-10-04');
  assert.equal(currentWeekRange('2026-12-30', semester).endDate, '2027-01-01');
});
test('默认周内小训、周末大训，手动换类型会用该类型时间且不依赖星期', () => {
  const config = defaults(), plans = defaultWeekdayPlans(config);
  const wednesday = plans.find((plan) => plan.weekday === 3);
  assert.equal(wednesday.trainingPeriod, 'WEEKDAY'); assert.equal(wednesday.scheduledTime, '21:15');
  wednesday.scheduledTime = '20:00'; selectTrainingPeriod(wednesday, 'WEEKEND', config);
  assert.equal(wednesday.scheduledTime, '18:30');
  selectTrainingPeriod(wednesday, 'WEEKDAY', { ...config, smallTime: '21:45' });
  assert.equal(wednesday.scheduledTime, '21:45');
  assert.equal(plans.find((plan) => plan.weekday === 6).trainingPeriod, 'WEEKEND');
});
test('单日不自动选择类型，禁用类型不能被选中，特殊训练需手填时间', () => {
  const config = defaults(), plan = { weekday: weekdayForDate('2026-09-20'), trainingPeriod: '', scheduledTime: '' };
  selectTrainingPeriod(plan, 'SPECIAL', config); assert.equal(plan.trainingPeriod, '');
  selectTrainingPeriod(plan, 'WEEKDAY', config); assert.equal(plan.scheduledTime, '21:15');
  config.enabledPeriods.push('SPECIAL'); selectTrainingPeriod(plan, 'SPECIAL', config); assert.equal(plan.scheduledTime, '');
  const disabled = defaultWeekdayPlans({ ...config, enabledPeriods: [] });
  assert.ok(disabled.every((entry) => entry.trainingPeriod === '' && entry.scheduledTime === ''));
});
