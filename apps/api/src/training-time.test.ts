import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { sessionTimeRange } from './training-time';

test('训练时间段精确保留北京时间、非整点与午夜边界', () => {
  assert.deepEqual(sessionTimeRange('2026-10-19', '06:45', '08:20', true), {
    scheduledAt: '2026-10-19T06:45:00+08:00', endsAt: '2026-10-19T08:20:00+08:00', endTime: '08:20',
  });
  assert.equal(sessionTimeRange('2026-10-19', '00:00', '00:01', true).endTime, '00:01');
  assert.equal(sessionTimeRange('2026-10-19', '23:58', '23:59', true).endTime, '23:59');
});
test('新训练必须有结束时间，拒绝相等、倒置、跨午夜和非法时间', () => {
  for (const end of [undefined, null, '', '06:45', '06:44', '00:30', '24:00', '9:30', '08:60']) {
    assert.throws(() => sessionTimeRange('2026-10-19', '06:45', end, true));
  }
  for (const start of ['', '6:45', '24:00', '06:60']) assert.throws(() => sessionTimeRange('2026-10-19', start, '08:00', true));
});
test('任务兼容只有集合时间，也可填写同日结束时间', () => {
  assert.equal(sessionTimeRange('2026-10-19', '06:45', undefined, false).endsAt, null);
  assert.equal(sessionTimeRange('2026-10-19', '06:45', '07:00', false).endTime, '07:00');
  assert.throws(() => sessionTimeRange('2026-10-19', '06:45', '06:45', false));
});
