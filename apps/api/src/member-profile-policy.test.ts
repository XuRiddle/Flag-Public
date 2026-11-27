import assert from 'node:assert/strict';
import test from 'node:test';
import { reserveTypeForSemester, twoYearsAfter } from './member-profile-policy';
import { organizationProfileError } from './organization-policy';

test('默认两年期限保持月日，闰日使用目标月份最后一天',()=>{
  assert.equal(twoYearsAfter('2026-09-01'),'2028-09-01');
  assert.equal(twoYearsAfter('2024-02-29'),'2026-02-28');
  assert.equal(twoYearsAfter('2026-12-31'),'2028-12-31');
});
test('统一预备役身份仍按入队学期计分，未知日期保留已有系数类型',()=>{
  assert.equal(reserveTypeForSemester('reserve_first','2026-09-01','2026-08-24'),'reserve_first');
  assert.equal(reserveTypeForSemester('reserve_first','2026-09-01','2027-02-15'),'reserve_second');
  assert.equal(reserveTypeForSemester('reserve_first','2027-02-15','2027-02-01'),'reserve_first');
  assert.equal(reserveTypeForSemester('reserve_first','2027-01-02','2027-02-01'),'reserve_second');
  assert.equal(reserveTypeForSemester('reserve_second',null,'2026-08-24'),'reserve_second');
  assert.equal(reserveTypeForSemester('formal','2026-09-01','2027-02-01'),'formal');
});
test('四个主席团岗位均需选择主席团并由管理员审批，跨组职务会被拒绝',()=>{
  for (const code of ['CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR'] as const) {
    assert.equal(organizationProfileError('admin','retained','PRESIDIUM',[code]),null);
    assert.match(organizationProfileError('member','retained','PRESIDIUM',[code]) ?? '',/系统管理员/);
    assert.match(organizationProfileError('admin','formal','TRAINING',[code]) ?? '',/主席团/);
  }
  assert.match(organizationProfileError('member','formal','PUBLICITY',['SABER_BEARER']) ?? '',/训练组/);
  assert.match(organizationProfileError('member','retained','TRAINING',['SQUAD_CAPTAIN']) ?? '',/正式役/);
});
