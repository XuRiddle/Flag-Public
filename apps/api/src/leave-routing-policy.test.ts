import assert from 'node:assert/strict';
import test from 'node:test';
import { canReviewRoutedLeave, leaveRoutingLabel, organizationLeaveRoutingType } from './leave-routing-policy';

test('预备役请假交由所在分队的全部分队长审批', () => {
  assert.equal(organizationLeaveRoutingType('reserve_first', false), 'SQUAD_CAPTAINS');
  assert.equal(organizationLeaveRoutingType('reserve_second', false), 'SQUAD_CAPTAINS');
});

test('正式役交由刀手，刀手本人交由其他刀手或指挥层审批', () => {
  assert.equal(organizationLeaveRoutingType('formal', false), 'SABER_BEARERS');
  assert.equal(organizationLeaveRoutingType('formal', true), 'SABER_PEERS_OR_COMMAND');
  assert.equal(organizationLeaveRoutingType('retained', false), null);
});

test('申请人不能审批自己的请假，系统管理员也不例外', () => {
  assert.equal(canReviewRoutedLeave(false, true, false), true);
  assert.equal(canReviewRoutedLeave(true, false, false), true);
  assert.equal(canReviewRoutedLeave(true, true, true), false);
});

test('备赛训练的独立审批路由显示主席团级别', () => {
  assert.equal(leaveRoutingLabel('COMPETITION_PRESIDIUM'), '主席团级别账号');
});

test('未加入分队的两类预备役交由刀手，只有刀手资格才能审批', () => {
  for (const type of ['reserve_first', 'reserve_second'] as const) {
    assert.equal(organizationLeaveRoutingType(type, false, false), 'UNASSIGNED_RESERVE_SABERS');
    assert.equal(organizationLeaveRoutingType(type, false, true), 'SQUAD_CAPTAINS');
  }
  assert.equal(canReviewRoutedLeave(true, false, false, 'UNASSIGNED_RESERVE_SABERS'), false);
  assert.equal(canReviewRoutedLeave(false, true, false, 'UNASSIGNED_RESERVE_SABERS'), true);
  assert.equal(canReviewRoutedLeave(true, true, true, 'UNASSIGNED_RESERVE_SABERS'), false);
});
