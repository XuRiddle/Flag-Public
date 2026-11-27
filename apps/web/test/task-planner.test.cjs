const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const subject = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/task-planner.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: subject, exports: subject.exports });
const { recommendTaskDate, taskDateSuggestions } = subject.exports;
const semester = { startsOn: '2025-01-01', endsOn: '2028-01-31' };
test('大任务始终推荐下一周一，包括当天为周一与跨月跨年', () => {
  assert.equal(recommendTaskDate('LARGE', '2026-10-10', semester), '2026-10-12');
  assert.equal(recommendTaskDate('LARGE', '2026-10-12', semester), '2026-10-19');
  assert.equal(recommendTaskDate('LARGE', '2026-10-31', semester), '2026-11-02');
  assert.equal(recommendTaskDate('LARGE', '2026-12-31', semester), '2027-01-04');
});
test('小任务推荐下一天周二至周五，避开周末与周一', () => {
  for (const [date, expected] of [['2026-10-12','2026-10-13'],['2026-10-13','2026-10-14'],['2026-10-16','2026-10-20'],['2026-10-18','2026-10-20']]) {
    assert.equal(recommendTaskDate('SMALL', date, semester), expected);
  }
  assert.ok(taskDateSuggestions('SMALL', '2026-10-10', semester).every((date) => [2,3,4,5].includes(new Date(date + 'T00:00:00Z').getUTCDay())));
});
test('推荐日期遵守学期范围，过期学期不产生越界推荐', () => {
  assert.equal(recommendTaskDate('SMALL','2026-10-10',{ startsOn:'2026-11-03', endsOn:'2026-11-05' }), '2026-11-03');
  assert.equal(recommendTaskDate('LARGE','2026-10-10',{ startsOn:'2026-10-01', endsOn:'2026-10-11' }), '');
  assert.equal(recommendTaskDate('SMALL','2026-10-10',{ startsOn:'2026-09-01', endsOn:'2026-10-01' }), '');
});
