import assert from 'node:assert/strict';
import test from 'node:test';
import { canReviewJoinRequest, isReserveSquadCandidate } from './squad-membership-policy';

test('只有当前有效的预备役可以参加分队成员流转', () => {
  assert.equal(isReserveSquadCandidate('reserve_first', true), true);
  assert.equal(isReserveSquadCandidate('reserve_second', true), true);
  assert.equal(isReserveSquadCandidate('formal', true), false);
  assert.equal(isReserveSquadCandidate('reserve_first', false), false);
});

test('邀请由预备役本人确认，申请由对应分队管理者审批', () => {
  assert.equal(canReviewJoinRequest('INVITATION', true, false), true);
  assert.equal(canReviewJoinRequest('INVITATION', false, true), false);
  assert.equal(canReviewJoinRequest('APPLICATION', false, true), true);
  assert.equal(canReviewJoinRequest('APPLICATION', true, false), false);
});
