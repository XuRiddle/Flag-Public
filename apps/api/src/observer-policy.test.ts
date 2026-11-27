import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthorizationService } from './authorization';
import { organizationProfileError } from './organization-policy';
import { transitionProfileError } from './semester-transition-policy';
import { OBSERVER_CAPABILITIES } from './observer-policy';
import type { DatabaseService } from './database.service';
import type { AuthUser } from './types';

test('参观者的范围授权也不能追加管理能力', async () => {
  const service = new AuthorizationService({ query: () => { throw new Error('不能读取并合并额外授权'); } } as unknown as DatabaseService);
  const user = { id: 'visitor', role: 'observer', capabilities: ['member.manage'] } as AuthUser;
  assert.deepEqual(await service.getGlobalCapabilities(user.id,user.role), [...OBSERVER_CAPABILITIES]);
  assert.equal(await service.hasCapability(user,'member.manage',{type:'SEMESTER',id:'semester'}),false);
  assert.equal(await service.hasCapability(user,'member.read.managed',{type:'SEMESTER',id:'semester'}),true);
});

test('参观账号不能带有在役身份、组别或职务', () => {
  assert.equal(organizationProfileError('observer','retired',null,[]),null);
  assert.ok(organizationProfileError('observer','formal','LOGISTICS',['LOGISTICS_LEAD']));
  assert.ok(organizationProfileError('observer','retained','PRESIDIUM',['CAPTAIN']));
});

test('新增组内身份在换届时继续校验组别和互斥规则', () => {
  for (const [dutyGroup,lead,member] of [['LOGISTICS','LOGISTICS_LEAD','LOGISTICS_MEMBER'],['PUBLICITY','PUBLICITY_LEAD','PUBLICITY_MEMBER']] as const) {
    for (const position of [lead,member]) {
      assert.equal(transitionProfileError({role:'member',memberType:'formal',dutyGroup,positionCodes:[position],isActive:true}),null);
      assert.ok(organizationProfileError('member','formal','TRAINING',[position]));
      assert.ok(organizationProfileError('member','reserve_first',dutyGroup,[position]));
    }
    assert.match(organizationProfileError('member','formal',dutyGroup,[lead,member]) ?? '',/不能同时/);
  }
});
