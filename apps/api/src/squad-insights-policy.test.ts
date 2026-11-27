import assert from 'node:assert/strict';
import test from 'node:test';
import { attendanceAlertCount, canReadSquadInsight } from './squad-insights-policy';

test('管理员可以查看全部分队，分队长只能查看本人当前带领的分队', () => {
  assert.equal(canReadSquadInsight(true, false), true);
  assert.equal(canReadSquadInsight(false, true), true);
  assert.equal(canReadSquadInsight(false, false), false);
});

test('正常出勤和已批准请假不计入考勤异常提醒', () => {
  assert.equal(attendanceAlertCount(['PRESENT', 'LEAVE_APPROVED']), 0);
  assert.equal(attendanceAlertCount(['UNEXCUSED_LATE', 'ABSENT', 'EARLY_LEAVE']), 3);
});

