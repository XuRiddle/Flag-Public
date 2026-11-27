import assert from 'node:assert/strict';
import test from 'node:test';
import { leavePoints, volunteerHours } from './scoring-policy';

test('病假审批通过后不扣分', () => {
  assert.equal(leavePoints('reserve_first', 'WEEKEND', 'SICK'), 0);
  assert.equal(leavePoints('formal', 'WEEKDAY', 'SICK'), 0);
});

test('普通请假和志愿时长仍按现行规则计算', () => {
  assert.equal(leavePoints('reserve_first', 'WEEKEND', 'PRIVATE'), -6);
  assert.equal(leavePoints('formal', 'WEEKDAY', 'PRIVATE'), -3);
  assert.equal(volunteerHours('formal', 20, 80), 20);
});
