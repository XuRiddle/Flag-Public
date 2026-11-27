import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { calculateVolunteer, defaultVolunteerPolicy, policyAttendancePoints, policyLeavePoints, snapshotLeavePoints, validateVolunteerPolicy } from './volunteer-policy';
import { canDeductMember, type DeductionMember } from './deduction-policy';

test('新制度默认沿用现行预备役阶段系数和扣分分值', () => {
  const policy = defaultVolunteerPolicy();
  assert.equal(calculateVolunteer(policy, 'reserve_first', null, -10).volunteerHours, 18);
  assert.equal(calculateVolunteer(policy, 'reserve_second', null, -10).volunteerHours, 20);
  assert.equal(policyAttendancePoints(policy, 'reserve_first', 'UNEXCUSED_LATE'), -6);
  assert.equal(policyAttendancePoints(policy, 'formal', 'ABSENT'), -6);
  assert.equal(policyLeavePoints(policy, 'reserve_second', 'WEEKEND', 'PRIVATE'), -6);
  assert.equal(policyLeavePoints(policy, 'formal', 'WEEKDAY', 'SICK'), 0);
});

test('转入任务的请假使用任务异常分值，病假及身份不回退训练规则，零分规则仍有效', () => {
  const rule={version:'published-task',taskPenalty:3,penalty:{reserve:6,other:4},sickPenalty:{reserve:0,other:0}};
  for(const type of ['PUBLIC','PRIVATE','SICK','PERSONAL']) {
    assert.equal(snapshotLeavePoints(rule,'reserve_first',type),-3);
    assert.equal(snapshotLeavePoints(rule,'formal',type),-3);
  }
  assert.equal(snapshotLeavePoints({...rule,taskPenalty:0},'reserve_first','PRIVATE'),0);
});
test('基础满分、书院满时长、双系数、精度和封顶均参与计算', () => {
  const policy = defaultVolunteerPolicy(30);
  policy.baseScore = 200; policy.decimals = 2;
  policy.colleges['第一书院'] = { fullHours: 40, multiplier: 0.8 };
  const result = calculateVolunteer(policy, 'formal', '第一书院', -100);
  assert.equal(result.score, 100); assert.equal(result.volunteerHours, 24);
  assert.equal(result.baseHours, 40); assert.equal(result.coefficient, 1.2);
  assert.equal(calculateVolunteer(policy, 'formal', '第一书院', 200).volunteerHours, 40);
  policy.capAtFullHours = false;
  assert.equal(calculateVolunteer(policy, 'formal', '第一书院', 200).volunteerHours, 96);
  assert.equal(calculateVolunteer(policy, 'formal', null, -100).volunteerHours, 22.5);
  assert.equal(calculateVolunteer(policy, 'formal', null, -300).score, 0);
});
test('固定时长是明确的可配置选项，0 小时覆盖不能错误回退全队值', () => {
  const policy = defaultVolunteerPolicy();
  assert.equal(calculateVolunteer(policy, 'retained', null, -100).volunteerHours, 20);
  policy.fixedHours.retained = false;
  assert.equal(calculateVolunteer(policy, 'retained', null, -100).volunteerHours, 0);
  policy.colleges['第六书院'].fullHours = 0;
  assert.equal(calculateVolunteer(policy, 'formal', '第六书院', 100).volunteerHours, 0);
});
test('制度拒绝字符串、空值、负数、溢出、多余字段和过长小数', () => {
  const valid = defaultVolunteerPolicy(); assert.deepEqual(validateVolunteerPolicy(valid), valid);
  for (const value of ['100', null, -1, NaN, Infinity, 100.001]) assert.throws(() => validateVolunteerPolicy({ ...valid, baseScore: value }));
  assert.throws(() => validateVolunteerPolicy({ ...valid, override: true }));
  assert.throws(() => validateVolunteerPolicy({ ...valid, colleges: {} }));
  assert.throws(() => validateVolunteerPolicy({ ...valid, decimals: 0.5 }));
});

const member = (id: string, extra: Partial<DeductionMember> = {}): DeductionMember => ({ id, role: 'member', memberType: 'formal', dutyGroup: 'TRAINING', positions: [], squadIds: [], managedSquadIds: [], ...extra });
test('扣分遵守下级范围，主席团不互扣、不扣本人，刀手不能扣其他刀手或跨组', () => {
  const admin = member('admin', { role: 'admin', dutyGroup: 'PRESIDIUM' });
  const saber = member('saber', { positions: ['SABER_BEARER'] });
  const captain = member('captain', { positions: ['SQUAD_CAPTAIN'], managedSquadIds: ['squad-a'] });
  assert.ok(canDeductMember(admin, saber)); assert.ok(canDeductMember(admin, member('publicity', { dutyGroup: 'PUBLICITY' })));
  assert.ok(!canDeductMember(admin, admin)); assert.ok(!canDeductMember(admin, { ...admin, id: 'peer' }));
  assert.ok(canDeductMember(saber, captain)); assert.ok(!canDeductMember(saber, { ...saber, id: 'peer' }));
  assert.ok(!canDeductMember(saber, admin)); assert.ok(!canDeductMember(saber, member('logistics', { dutyGroup: 'LOGISTICS' })));
  assert.ok(!canDeductMember(member('regular'), captain));
});
test('分队长仅管理本人分队的预备役，后勤组长仅管理后勤下级，失去身份即失去权限', () => {
  const captain = member('captain', { positions: ['SQUAD_CAPTAIN'], managedSquadIds: ['a'] });
  const reserve = member('reserve', { memberType: 'reserve_second', squadIds: ['a'] });
  assert.ok(canDeductMember(captain, reserve));
  assert.ok(!canDeductMember(captain, { ...reserve, squadIds: ['b'] }));
  assert.ok(!canDeductMember(captain, { ...reserve, memberType: 'formal' }));
  assert.ok(!canDeductMember({ ...captain, memberType: 'retained' }, reserve));
  const lead = member('lead', { dutyGroup: 'LOGISTICS', positions: ['LOGISTICS_LEAD'] });
  assert.ok(canDeductMember(lead, member('log', { dutyGroup: 'LOGISTICS' })));
  assert.ok(!canDeductMember(lead, { ...lead, id: 'peer' }));
  assert.ok(!canDeductMember(lead, reserve));
});
