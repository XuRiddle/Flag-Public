import assert from 'node:assert/strict';
import test from 'node:test';
import { leaveBelongsInHistory, leaveCancellationMode } from './leave-workflow-policy';

test('已批准请假在训练日结束后的次日进入历史', () => {
  assert.equal(leaveBelongsInHistory('APPROVED', '2026-08-20', '2026-08-20'), false);
  assert.equal(leaveBelongsInHistory('APPROVED', '2026-08-20', '2026-08-21'), true);
});

test('待审批请假保留在当前任务，终态立即归入历史', () => {
  assert.equal(leaveBelongsInHistory('PENDING', '2026-08-01', '2026-08-21'), false);
  assert.equal(leaveBelongsInHistory('REJECTED', '2026-09-01', '2026-08-21'), true);
  assert.equal(leaveBelongsInHistory('CANCELLED', '2026-09-01', '2026-08-21'), true);
});

test('只有待审批请假可以直接撤销，已批准请假必须申请销假', () => {
  assert.equal(leaveCancellationMode('PENDING'), 'DIRECT');
  assert.equal(leaveCancellationMode('APPROVED'), 'REQUEST');
  assert.equal(leaveCancellationMode('REJECTED'), 'NONE');
});
