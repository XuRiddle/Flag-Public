import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { defaultTaskRewards, taskAttendancePoints, TASK_ATTENDANCE_STATUSES, taskAudience } from './task-policy';
import { defaultVolunteerPolicy, validateVolunteerPolicy } from './volunteer-policy';

test('大任务默认 3 分、小任务默认 1 分，所有异常只反向扣一次', () => {
  for (const points of Object.values(defaultTaskRewards())) {
    assert.equal(taskAttendancePoints({ version: 'test', points }, 'PRESENT'), points);
    for (const status of TASK_ATTENDANCE_STATUSES.filter((value) => value !== 'PRESENT')) {
      assert.equal(taskAttendancePoints({ version: 'test', points }, status), -points);
    }
  }
  assert.equal(taskAttendancePoints({ version: 'test', points: 0 }, 'EARLY_LEAVE'), 0);
  assert.throws(() => taskAttendancePoints({ version: 'test', points: 3 }, 'LEAVE_APPROVED'));
});

test('旧制度自动补齐任务默认值，拒绝非法分值与多余任务字段', () => {
  const { taskRewards, ...legacy } = defaultVolunteerPolicy();
  assert.deepEqual(validateVolunteerPolicy(legacy).taskRewards, taskRewards);
  for (const LARGE of [-1, 1000.01, '3', null, NaN, Infinity, 0.001]) {
    assert.throws(() => validateVolunteerPolicy({ ...legacy, taskRewards: { LARGE, SMALL: 1 } }));
  }
  assert.throws(() => validateVolunteerPolicy({ ...legacy, taskRewards: { LARGE: 3, SMALL: 1, extra: 3 } }));
  assert.deepEqual(validateVolunteerPolicy({ ...legacy, taskRewards: { LARGE: 2.5, SMALL: 0 } }).taskRewards, { LARGE: 2.5, SMALL: 0 });
});

test('任务名单必须明确、非空、唯一且全部属于可选成员', async () => {
  const runner = { query: async () => ({ rows: [] }) } as any;
  for (const [size, ids] of [[undefined, ['one']], ['LARGE', undefined], ['SMALL', []], ['LARGE', ['one', 'one']], ['SMALL', ['unknown']]] as const) {
    await assert.rejects(taskAudience(runner, 'semester', '2026-10-15', size, ids ? [...ids] : undefined));
  }
});
