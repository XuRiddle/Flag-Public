import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dutyGroupFromOrganizationUnit,
  organizationProfileError,
  organizationUnitLabel,
} from './organization-policy';

test('组别独立于在队身份，正式役仍需确定所属组别', () => {
  assert.match(organizationProfileError('member','formal',null,[]) ?? '',/必须选择/);
  for (const type of ['reserve_first','reserve_second','formal','retained'] as const)
    for (const group of ['TRAINING','LOGISTICS','PUBLICITY','PRESIDIUM'] as const)
      assert.equal(organizationProfileError('member',type,group,[]),null);
});

test('刀手和后勤组组长任命遵循身份与组别限制', () => {
  assert.match(
    organizationProfileError('member', 'reserve_second', null, ['SABER_BEARER']) ?? '',
    /刀手/,
  );
  assert.match(
    organizationProfileError('leader', 'formal', 'TRAINING', ['LOGISTICS_LEAD']) ?? '',
    /后勤组组长/,
  );
  assert.equal(
    organizationProfileError('leader', 'formal', 'LOGISTICS', ['LOGISTICS_LEAD']),
    null,
  );
});

test('大队长和教练员必须绑定系统管理员级账号', () => {
  assert.match(
    organizationProfileError('leader', 'formal', 'TRAINING', ['CAPTAIN']) ?? '',
    /系统管理员级账号/,
  );
  assert.equal(organizationProfileError('admin', 'retained', 'PRESIDIUM', ['COACH']), null);
});

test('结构化组别会同步生成兼容旧页面的组织名称', () => {
  assert.equal(organizationUnitLabel('formal', 'PUBLICITY', '训练组'), '活动宣教组');
  assert.equal(organizationUnitLabel('reserve_first', null, '训练组'), '预备役');
  assert.equal(organizationUnitLabel('retained', null, '主席团'), '主席团');
});

test('旧版组织文字可以安全转换为结构化正式役组别', () => {
  assert.equal(dutyGroupFromOrganizationUnit('训练组'), 'TRAINING');
  assert.equal(dutyGroupFromOrganizationUnit('活动组'), 'PUBLICITY');
  assert.equal(dutyGroupFromOrganizationUnit('预备役'), null);
});

test('明确动态主部门后允许自定义及跨部门兼任，但不推导管理员或放开退队参观保护', () => {
  const department='10000000-0000-4000-8000-000000000001';
  assert.equal(organizationProfileError('member','formal',null,['P_TECH_SUPPORT'],department),null);
  assert.equal(organizationProfileError('member','formal','TRAINING',['LOGISTICS_MEMBER','PUBLICITY_LEAD'],department),null);
  assert.equal(organizationProfileError('member','retained','PRESIDIUM',['CAPTAIN'],department),null);
  assert.match(organizationProfileError('member','retired',null,['P_TECH_SUPPORT'],department)??'',/退队/);
  assert.match(organizationProfileError('observer','retired',null,['P_TECH_SUPPORT'],department)??'',/参观者/);
});
