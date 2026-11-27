import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dayOfWeekForIsoDate,
  isoDatesMatchingWeekdays,
  shanghaiDateKey,
  shanghaiWeekStart,
} from './date-utils';

test('ISO 日期星期判断不受服务器时区影响', () => {
  assert.equal(dayOfWeekForIsoDate('2026-08-09'), 0);
  assert.equal(dayOfWeekForIsoDate('2026-08-10'), 1);
});

test('批量排期只生成日期范围内选中的星期', () => {
  assert.deepEqual(
    isoDatesMatchingWeekdays('2026-08-24', '2026-09-06', [0, 3]),
    ['2026-08-26', '2026-08-30', '2026-09-02', '2026-09-06'],
  );
  assert.deepEqual(isoDatesMatchingWeekdays('2026-09-06', '2026-08-24', [0]), []);
});

test('办理历史以北京时间周一零点作为自动归档边界', () => {
  assert.equal(shanghaiWeekStart(new Date('2026-08-19T02:00:00Z')).toISOString(), '2026-08-16T16:00:00.000Z');
  assert.equal(shanghaiWeekStart(new Date('2026-08-23T15:59:59Z')).toISOString(), '2026-08-16T16:00:00.000Z');
  assert.equal(shanghaiWeekStart(new Date('2026-08-23T16:00:00Z')).toISOString(), '2026-08-23T16:00:00.000Z');
  assert.equal(shanghaiDateKey('2026-08-19T16:30:00Z'), '2026-08-20');
});
