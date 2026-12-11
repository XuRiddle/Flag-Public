import assert from 'node:assert/strict';
import test from 'node:test';
import { registrationCategory, registrationProfileError, registrationRevisionError } from './registration-policy';

test('公开申报不等于管理授权；高级职位必须经管理员确认账号级别', () => {
  const profile = { memberType: 'retained' as const, dutyGroup: 'PRESIDIUM' as const, positionCodes: ['CAPTAIN' as const] };
  assert.equal(registrationProfileError(profile), null);
  assert.match(registrationProfileError(profile, 'member') ?? '', /系统管理员/);
  assert.equal(registrationProfileError(profile, 'admin'), null);
});

test('后勤组组长、刀手和分队长必须满足现有身份与组别约束', () => {
  assert.match(registrationProfileError({ memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: ['LOGISTICS_LEAD'] }) ?? '', /后勤组/);
  assert.match(registrationProfileError({ memberType: 'reserve_first', dutyGroup: null, positionCodes: ['SABER_BEARER'] }) ?? '', /正式役/);
  assert.match(registrationProfileError({ memberType: 'formal', dutyGroup: 'LOGISTICS', positionCodes: ['SQUAD_CAPTAIN'] }) ?? '', /训练组/);
  assert.equal(registrationProfileError({ memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: ['SQUAD_CAPTAIN', 'SABER_BEARER'] }), null);
});

test('已经通过的申请和旧版本均不可重放，退回申请可在最新版本上重提', () => {
  assert.match(registrationRevisionError('APPROVED', 2, 2) ?? '', /已通过/);
  assert.match(registrationRevisionError('PENDING', 3, 2) ?? '', /刷新/);
  assert.equal(registrationRevisionError('REJECTED', 3, 3), null);
});

test('主席团按组别或任一主席团职务识别，不能借正式役或预备役身份绕过分类', () => {
  for (const memberType of ['formal', 'retained', 'reserve_first', 'reserve_second'] as const) {
    assert.equal(registrationCategory({ memberType, dutyGroup: 'PRESIDIUM', positionCodes: [] }), 'PRESIDIUM');
    for (const code of ['CAPTAIN', 'COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR'] as const) {
      assert.equal(registrationCategory({ memberType, positionCodes: [code] }), 'PRESIDIUM');
    }
  }
  for (const memberType of ['formal', 'retained'] as const) {
    assert.equal(registrationCategory({ memberType, dutyGroup: 'TRAINING', positionCodes: [] }), 'FORMAL');
  }
  for (const memberType of ['reserve_first', 'reserve_second'] as const) {
    assert.equal(registrationCategory({ memberType, positionCodes: [] }), 'RESERVE');
  }
});

test('动态注册使用已选择主部门，不按职务名称提升技术账号类别',()=>{
  const primaryDepartmentId='10000000-0000-4000-8000-000000000001';
  assert.equal(registrationProfileError({memberType:'formal',dutyGroup:null,positionCodes:['P_NEW_DEPARTMENT_JOB'],primaryDepartmentId},'member'),null);
  assert.equal(registrationProfileError({memberType:'retained',dutyGroup:'PRESIDIUM',positionCodes:['CAPTAIN'],primaryDepartmentId},'member'),null);
});
