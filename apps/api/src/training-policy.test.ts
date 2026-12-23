import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { defaultTrainingInfo, defaultTrainingPeriod, retainTrainingPeriods, trainingMemberMatchesCategory, trainingScheduleFor, validTrainingDate, validateTrainingDefaults } from './training-policy';
import { defaultVolunteerPolicy, trainingLeaveRule, snapshotLeavePoints, validateVolunteerPolicy } from './volunteer-policy';

test('训练默认星期和时间独立配置，特殊训练初始 0 分且禁用', () => {
  const defaults = defaultTrainingInfo();
  assert.deepEqual(defaults.weekdays, [3, 5, 0]);
  assert.equal(defaults.smallTime, '21:15'); assert.equal(defaults.largeTime, '18:30');
  assert.equal(defaults.smallDurationMinutes, 60); assert.equal(defaults.largeDurationMinutes, 180);
  assert.deepEqual(defaults.enabledPeriods, ['WEEKDAY', 'WEEKEND']);
  assert.deepEqual(defaults.specialLeavePenalty, { reserve: 0, other: 0 });
  assert.deepEqual(validateTrainingDefaults(defaults), defaults);
  assert.deepEqual(validateTrainingDefaults({ ...defaults, enabledPeriods: [] }).enabledPeriods, []);
});
test('大小训练时长按身份独立校验，旧配置和旧客户端保存兼容', () => {
  const shared = defaultTrainingInfo();
  const { smallDurationMinutes, largeDurationMinutes, ...legacy } = shared;
  assert.deepEqual(validateTrainingDefaults(legacy), legacy);
  const reserve = { smallTime: '23:10', largeTime: '06:45', weekdays:[1,5], location:'北操场',
    smallDurationMinutes: 49, largeDurationMinutes: 125 };
  assert.deepEqual(validateTrainingDefaults({ ...shared, byMemberCategory: { RESERVE: reserve } }).byMemberCategory?.RESERVE, reserve);
  for (const invalid of [0, -1, 1.5, '30', null, NaN, Infinity, 50, 1440]) {
    assert.throws(() => validateTrainingDefaults({ ...shared, byMemberCategory: { RESERVE: { ...reserve, smallDurationMinutes: invalid } } }));
  }
  assert.throws(() => validateTrainingDefaults({ ...shared, largeTime:'21:00' }), /大训练.*当天/);
  const oldSubmission = validateTrainingDefaults(legacy);
  retainTrainingPeriods(oldSubmission, { ...shared, smallDurationMinutes: 45, largeDurationMinutes: 125 });
  assert.equal(oldSubmission.smallDurationMinutes, 45);
  assert.equal(oldSubmission.largeDurationMinutes, 125);
  assert.throws(() => retainTrainingPeriods({ ...legacy, largeTime: '23:00' }, shared), /大训练.*当天/);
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

test('独立训练安排按两类身份选择，缺少独立配置时沿用共用值', () => {
  const base = defaultTrainingInfo();
  const reserve = { smallTime: '07:15', largeTime: '08:30', location: ' 南操场 ', weekdays: [2, 4] };
  const defaults = validateTrainingDefaults({ ...base, byMemberCategory: { RESERVE: reserve } });
  assert.deepEqual(trainingScheduleFor(defaults, 'RESERVE'), { ...reserve, location: '南操场' });
  assert.equal(trainingScheduleFor(defaults, 'FORMAL').smallTime, base.smallTime);
  assert.equal(trainingScheduleFor(defaults).location, base.location);
  assert.ok(trainingMemberMatchesCategory('reserve_first', 'RESERVE'));
  assert.ok(trainingMemberMatchesCategory('reserve_second', 'RESERVE'));
  assert.ok(!trainingMemberMatchesCategory('retained', 'FORMAL'));
  for (const profiles of [{ OTHER: reserve }, { FORMAL: { ...reserve, weekdays: [] } }, { RESERVE: { smallTime: '07:15' } }, null]) {
    assert.throws(() => validateTrainingDefaults({ ...base, byMemberCategory: profiles }));
  }
});

test('旧版默认周末大训，显式设置后按身份和星期独立选择训练类型', () => {
  const legacy = defaultTrainingInfo();
  assert.deepEqual([0, 6, 3].map(day => defaultTrainingPeriod(legacy, day)), ['WEEKEND', 'WEEKEND', 'WEEKDAY']);
  const profile = { smallTime: '16:15', largeTime: '15:30', location: '操场', weekdays: [3, 6, 0] };
  const defaults = validateTrainingDefaults({
    ...legacy, largeWeekdays: [3],
    byMemberCategory: { RESERVE: { ...profile, largeWeekdays: [0, 6] }, FORMAL: { ...profile, largeWeekdays: [] } },
  });
  for (const [day, shared, reserve, formal] of [
    [0, 'WEEKDAY', 'WEEKEND', 'WEEKDAY'],
    [3, 'WEEKEND', 'WEEKDAY', 'WEEKDAY'],
    [6, 'WEEKDAY', 'WEEKEND', 'WEEKDAY'],
  ] as const) {
    assert.equal(defaultTrainingPeriod(defaults, day), shared);
    assert.equal(defaultTrainingPeriod(trainingScheduleFor(defaults, 'RESERVE'), day), reserve);
    assert.equal(defaultTrainingPeriod(trainingScheduleFor(defaults, 'FORMAL'), day), formal);
  }
  const edited = { ...profile, weekdays: [3, 6] };
  retainTrainingPeriods(edited, defaults.byMemberCategory?.RESERVE);
  assert.deepEqual(edited, { ...profile, weekdays: [3, 6], largeWeekdays: [6] });
  const formal = trainingScheduleFor(defaults, 'FORMAL');
  retainTrainingPeriods(formal, defaults);
  assert.deepEqual(formal.largeWeekdays, []);
});

test('共用和独立大训练日只能选已启用的星期，拒绝重复项、非法值和未知字段', () => {
  const defaults = defaultTrainingInfo();
  const profile = { smallTime: '07:15', largeTime: '08:30', location: '南操场', weekdays: defaults.weekdays };
  for (const largeWeekdays of [null, {}, 0, '0', ['0'], [0, 0], [7], [-1], [1], [0.5]]) {
    assert.throws(() => validateTrainingDefaults({ ...defaults, largeWeekdays }));
    assert.throws(() => validateTrainingDefaults({ ...defaults, byMemberCategory: { FORMAL: { ...profile, largeWeekdays } } }));
  }
  assert.throws(() => validateTrainingDefaults({ ...defaults, byMemberCategory: { RESERVE: { ...profile, other: true } } }));
});
