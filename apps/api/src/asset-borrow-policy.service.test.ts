import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBorrowEligibility, type BorrowRule } from './asset-borrow-policy.service';

const formal = { memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'], specialAccess: false };
const restricted: BorrowRule = {
  mode: 'RESTRICTED', allowedMemberTypes: [], allowedDutyGroups: ['LOGISTICS'], allowedPositionCodes: [],
};

test('现有开放规则允许在队成员，离队或参观者不能成为借用人', () => {
  assert.deepEqual(decideBorrowEligibility(formal, { mode: 'OPEN', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [] }, null),
    { allowed: true, reason: 'ALLOWED' });
  assert.equal(decideBorrowEligibility(null, { mode: 'OPEN', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [] }, null).reason,
    'NO_ACTIVE_MEMBERSHIP');
});

test('指定身份和组别可以借用，个人例外优先于范围规则', () => {
  assert.equal(decideBorrowEligibility(formal, restricted, null).reason, 'RESTRICTED');
  assert.equal(decideBorrowEligibility(formal, restricted, 'ALLOW').allowed, true);
  assert.equal(decideBorrowEligibility({ memberType: 'formal', dutyGroup: 'LOGISTICS', positionCodes: [], specialAccess: false }, restricted, 'DENY').reason,
    'PERSON_DENIED');
  assert.equal(decideBorrowEligibility({ memberType: 'reserve_first', dutyGroup: null, positionCodes: [], specialAccess: false },
    { mode: 'RESTRICTED', allowedMemberTypes: ['reserve_first'], allowedDutyGroups: [], allowedPositionCodes: [] }, null).allowed, true);
});

test('仅选择刀手职务时，同属训练组的分队长不能借用', () => {
  const saberOnly: BorrowRule = {
    mode: 'RESTRICTED', allowedMemberTypes: [], allowedDutyGroups: [],
    allowedPositionCodes: ['SABER_BEARER'],
  };
  assert.equal(decideBorrowEligibility(formal, saberOnly, null).allowed, true);
  assert.equal(decideBorrowEligibility({ ...formal, positionCodes: ['SQUAD_CAPTAIN'] }, saberOnly, null).reason,
    'RESTRICTED');
  assert.equal(decideBorrowEligibility({ ...formal, positionCodes: [] }, saberOnly, 'ALLOW').allowed, true);
});

test('暂停、消耗品和停用规格不能通过个人允许例外绕过', () => {
  assert.equal(decideBorrowEligibility(formal,
    { mode: 'PAUSED', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [] }, 'ALLOW').reason, 'PAUSED');
  assert.equal(decideBorrowEligibility(formal, restricted, 'ALLOW', true, true).reason, 'CONSUMABLE');
  assert.equal(decideBorrowEligibility(formal, restricted, 'ALLOW', false).reason, 'INACTIVE');
});

test('有效特殊授权覆盖范围、暂停和个人禁止，但不覆盖停用物资与消耗品', () => {
  const granted = { ...formal, specialAccess: true };
  const paused: BorrowRule = {
    mode: 'PAUSED', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [],
  };
  assert.equal(decideBorrowEligibility(granted, restricted, 'DENY').allowed, true);
  assert.equal(decideBorrowEligibility(granted, paused, null).allowed, true);
  assert.equal(decideBorrowEligibility(granted, paused, null, false).reason, 'INACTIVE');
  assert.equal(decideBorrowEligibility(granted, paused, null, true, true).reason, 'CONSUMABLE');
  assert.equal(decideBorrowEligibility(null, paused, null).reason, 'NO_ACTIVE_MEMBERSHIP');
});
