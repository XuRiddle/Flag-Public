import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { defaultTrainingInfo, validTrainingDate, validateTrainingDefaults } from './training-policy';
import { defaultVolunteerPolicy, trainingLeaveRule, snapshotLeavePoints, validateVolunteerPolicy } from './volunteer-policy';

test('训练默认星期和时间独立配置，特殊训练初始 0 分且禁用', () => {
  const defaults = defaultTrainingInfo();
  assert.deepEqual(defaults.weekdays, [3, 5, 0]);
  assert.equal(defaults.smallTime, '21:15'); assert.equal(defaults.largeTime, '18:30');
  assert.deepEqual(defaults.enabledPeriods, ['WEEKDAY', 'WEEKEND']);
  assert.deepEqual(defaults.specialLeavePenalty, { reserve: 0, other: 0 });
  assert.deepEqual(validateTrainingDefaults(defaults), defaults);
  assert.deepEqual(validateTrainingDefaults({ ...defaults, enabledPeriods: [] }).enabledPeriods, []);
});
test('训练设置拒绝非法时间、重复星期、未知类型、空白地点及非数字扣分', () => {
  const defaults = defaultTrainingInfo();
  for (const bad of [{ smallTime: '25:15' }, { largeTime: '18:90' }, { weekdays: [] }, { weekdays: [3,3] }, { weekdays: [7] }, { enabledPeriods: ['invalid'] }, { location: ' ' }, { unknown: true }]) {
    assert.throws(() => validateTrainingDefaults({ ...defaults, ...bad }));
  }
  for (const value of ['', '2', null, -1, Infinity, 0.001, 1001]) assert.throws(() => validateTrainingDefaults({ ...defaults, specialLeavePenalty: { reserve: value, other: 0 } }));
  assert.ok(!validTrainingDate('2027-02-29')); assert.ok(validTrainingDate('2028-02-29'));
  assert.ok(!validTrainingDate('2026-09-15T00:00:00Z'));
});
test('发布时冻结按训练类型和身份区分的请假规则，后续配置更改不改写快照', () => {
  const policy = defaultVolunteerPolicy();
  const rule = trainingLeaveRule(policy, 'original', 'WEEKEND');
  policy.penalties.WEEKEND_LEAVE.reserve = 88;
  assert.equal(snapshotLeavePoints(rule, 'reserve_first', 'PRIVATE'), -6);
  assert.equal(snapshotLeavePoints(rule, 'formal', 'PRIVATE'), -3);
  assert.equal(snapshotLeavePoints(rule, 'formal', 'SICK'), 0);
  assert.equal(rule.version, 'original');
  policy.trainingDefaults.specialLeavePenalty = { reserve: 7.5, other: 2 };
  assert.equal(snapshotLeavePoints(trainingLeaveRule(policy, 'special', 'SPECIAL'), 'reserve_second', 'PRIVATE'), -7.5);
});
test('旧版志愿配置可读取并补入训练默认信息，原有扣分不改变', () => {
  const { trainingDefaults, ...legacy } = defaultVolunteerPolicy();
  legacy.penalties.WEEKDAY_LEAVE.reserve = 8;
  const restored = validateVolunteerPolicy(legacy);
  assert.deepEqual(restored.trainingDefaults, trainingDefaults);
  assert.equal(restored.penalties.WEEKDAY_LEAVE.reserve, 8);
});
