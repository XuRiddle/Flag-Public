import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assetPermissions,
  canActOnUniformRequest,
  canManageLoanRecord,
  canSelfProcessUniformRequest,
} from './asset-permissions-policy';
import type { AuthUser } from './types';

function user(role: AuthUser['role'], capabilities: AuthUser['capabilities']): AuthUser {
  return {
    id: 'user-id', username: 'test', displayName: '测试', role,
    memberType: 'formal', orgUnit: null, capabilities,
  };
}

test('后勤组可审批礼服，只有后勤组长能力可出库', () => {
  const logistics = user('member', [
    'asset.uniform.review',
    'asset.loan.return.manage',
    'asset.loan.read.managed',
    'asset.non_uniform.issue',
    'asset.non_uniform.consume',
    'asset.category.propose',
  ]);
  const lead = user('member', [
    'asset.uniform.review',
    'asset.uniform.dispatch',
    'asset.uniform.self_dispatch',
    'asset.loan.return.manage',
    'asset.catalog.manage',
    'asset.stock.manage',
    'asset.category.propose',
  ]);
  assert.equal(assetPermissions(logistics).canReviewUniform, true);
  assert.equal(assetPermissions(logistics).canManageReturns, false);
  assert.equal(assetPermissions(logistics).canDispatchUniform, false);
  assert.equal(assetPermissions(logistics).directIssueScope, 'NON_UNIFORM');
  assert.equal(assetPermissions(logistics).canManageCatalog, false);
  assert.equal(assetPermissions(logistics).canManageStock, false);
  assert.equal(assetPermissions(logistics).canProposeCategory, true);
  assert.equal(assetPermissions(logistics).canViewMovements, true);
  assert.equal(assetPermissions(user('member', ['asset.stock.manage', 'asset.catalog.manage', 'asset.category.propose'])).canManageStock, false);
  assert.equal(assetPermissions(lead).canManageCatalog, true);
  assert.equal(assetPermissions(lead).canManageStock, true);
  assert.equal(canManageLoanRecord(logistics, true, true), false);
  assert.equal(canManageLoanRecord(lead, false, true), true);
  assert.equal(assetPermissions(lead).canProposeCategory, false);
  assert.equal(canActOnUniformRequest(logistics, true, 'LOGISTICS_GROUP', 'review'), true);
  assert.equal(canActOnUniformRequest(logistics, true, 'LOGISTICS_GROUP', 'dispatch'), false);
  assert.equal(canActOnUniformRequest(lead, true, 'LOGISTICS_GROUP', 'dispatch'), true);
  assert.equal(assetPermissions(lead).directIssueScope, 'ALL');
});

test('活动宣教组只能直接借出和跟进本人经办的非礼服', () => {
  const publicity = user('member', ['asset.non_uniform.issue', 'asset.loan.return.manage']);
  assert.equal(assetPermissions(publicity).directIssueScope, 'NON_UNIFORM');
  assert.equal(canManageLoanRecord(publicity, true, false), true);
  assert.equal(canManageLoanRecord(publicity, false, false), false);
  assert.equal(canManageLoanRecord(publicity, true, true), false);
});

test('系统管理员拥有全部物资动作，停用的旧角色不再拥有审批权限', () => {
  const admin = user('admin', []);
  const oldLeader = user('leader', []);
  assert.equal(assetPermissions(admin).directIssueScope, 'ALL');
  assert.equal(assetPermissions(admin).canProposeCategory, false);
  assert.equal(canActOnUniformRequest(admin, false, 'LOGISTICS_GROUP', 'dispatch'), true);
  assert.equal(canActOnUniformRequest(oldLeader, true, 'LEGACY_RELATION', 'review'), false);
  assert.equal(canActOnUniformRequest(oldLeader, false, 'LEGACY_RELATION', 'review'), false);
});

test('只有主席团、刀手、后勤组组长等明确授权职务可以处理本人礼服申请', () => {
  const admin = user('admin', []);
  const saber = user('member', ['asset.uniform.self_dispatch']);
  const squadCaptain = user('member', ['organization.squad.manage']);
  assert.equal(canSelfProcessUniformRequest(admin), true);
  assert.equal(canSelfProcessUniformRequest(saber), true);
  assert.equal(canSelfProcessUniformRequest(squadCaptain), false);
});

test('刀手的本人礼服自办权限不扩展为非礼服审批或出库权限', () => {
  const saber = user('member', ['asset.uniform.self_dispatch']);
  const lead = user('member', ['asset.uniform.self_dispatch', 'asset.uniform.dispatch']);
  assert.equal(canSelfProcessUniformRequest(saber, true), false);
  assert.equal(canSelfProcessUniformRequest(lead, true), true);
  assert.equal(canSelfProcessUniformRequest(user('admin', []), true), true);
  assert.equal(canSelfProcessUniformRequest(user('observer', ['asset.uniform.self_dispatch', 'asset.uniform.dispatch']), true), false);
});
