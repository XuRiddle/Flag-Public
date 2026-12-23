import assert from 'node:assert/strict';
import test from 'node:test';
import {
  nextSemesterSuggestion,
  transitionKind,
  transitionProfileError,
  transitionSummary,
} from './semester-transition-policy';

test('普通创建和向导跨年建议均跟随原学期，日期不与延长学期重叠', () => {
  const spring = nextSemesterSuggestion('2026-2027学年秋季学期','2026-12-31',35);
  assert.deepEqual(spring, {name:'2026-2027学年春季学期',startsOn:'2027-02-20',endsOn:'2027-07-15',baseHours:35});
  assert.deepEqual(nextSemesterSuggestion('2026-2027学年秋季学期','2027-01-28',35),spring);
  assert.equal(nextSemesterSuggestion(spring.name,'2027-08-23',35).startsOn,'2027-08-24');
});

test('动态部门下可兼任跨组职务，职务不强制变更基础账号', () => {
  assert.equal(transitionProfileError({
    memberType: 'formal', role: 'member', dutyGroup: null, primaryDepartmentId: 'custom',
    positionCodes: ['CAPTAIN','CUSTOM'], isActive: true,
  }),null);
});

test('换届动作能区分晋升、降职、留任和退队', () => {
  assert.equal(transitionKind('reserve_first', 'reserve_second', true), 'CONTINUE');
  assert.equal(transitionKind('formal', 'reserve_second', true), 'DEMOTE');
  assert.equal(transitionKind('formal', 'retained', true), 'RETAIN');
  assert.equal(transitionKind('formal', 'retired', false), 'RETIRE');
  assert.equal(transitionKind('formal', 'formal', true), 'CONTINUE');
});

test('正式役组别和关键岗位继续执行组织权限约束', () => {
  assert.match(
    transitionProfileError({ memberType: 'formal', role: 'member', dutyGroup: null, positionCodes: [], isActive: true }) ?? '',
    /必须选择/,
  );
  assert.match(
    transitionProfileError({ memberType: 'formal', role: 'member', dutyGroup: 'TRAINING', positionCodes: ['CAPTAIN'], isActive: true }) ?? '',
    /系统管理员级账号/,
  );
  assert.equal(
    transitionProfileError({ memberType: 'formal', role: 'leader', dutyGroup: 'LOGISTICS', positionCodes: ['LOGISTICS_LEAD'], isActive: true }),
    null,
  );
});

test('退队会停用账号、清空岗位并降为普通角色', () => {
  assert.match(
    transitionProfileError({ memberType: 'retired', role: 'admin', dutyGroup: null, positionCodes: [], isActive: false }) ?? '',
    /普通队员角色/,
  );
  assert.match(
    transitionProfileError({ memberType: 'retired', role: 'member', dutyGroup: null, positionCodes: ['SABER_BEARER'], isActive: false }) ?? '',
    /不能分配下一学期岗位/,
  );
  assert.equal(
    transitionProfileError({ memberType: 'retired', role: 'member', dutyGroup: null, positionCodes: [], isActive: false }),
    null,
  );
});

test('换届摘要统计角色和岗位的新增与卸任', () => {
  assert.deepEqual(
    transitionSummary([
      {
        sourceMemberType: 'reserve_second', sourceRole: 'member', sourcePositionCodes: [],
        target: { memberType: 'formal', role: 'leader', dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'], isActive: true },
      },
      {
        sourceMemberType: 'formal', sourceRole: 'admin', sourcePositionCodes: ['CAPTAIN'],
        target: { memberType: 'retired', role: 'member', dutyGroup: null, positionCodes: [], isActive: false },
      },
    ]),
    {
      CONTINUE: 0, PROMOTE: 1, DEMOTE: 0, RETAIN: 0, RETIRE: 1,
      roleChanges: 2, positionAssignments: 1, positionRemovals: 1, total: 2,
    },
  );
});
