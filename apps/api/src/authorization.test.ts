import assert from 'node:assert/strict';
import test from 'node:test';
import {
  capabilityAllowedInScope,
  resolveCapabilityCodes,
  type CapabilityCode,
  type CapabilityOverride,
} from './authorization';

test('角色能力会保持原有授权，并合并用户级允许项', () => {
  const roleCapabilities: CapabilityCode[] = ['dashboard.read', 'inventory.read'];
  const overrides: CapabilityOverride[] = [
    { capabilityCode: 'asset.loan.review.assigned', effect: 'ALLOW' },
  ];

  assert.deepEqual(resolveCapabilityCodes(roleCapabilities, overrides), [
    'asset.loan.review.assigned',
    'dashboard.read',
    'inventory.read',
  ]);
});

test('范围权限同样执行拒绝优先，范围允许不能绕过全局拒绝', () => {
  const globalCapabilities: CapabilityCode[] = ['inventory.read'];
  const overrides: CapabilityOverride[] = [
    { capabilityCode: 'inventory.read', effect: 'DENY' },
    { capabilityCode: 'inventory.read', effect: 'ALLOW' },
  ];

  assert.equal(
    capabilityAllowedInScope(globalCapabilities, 'inventory.read', overrides),
    false,
  );
});

test('用户级拒绝优先于角色授权，避免角色权限绕过显式限制', () => {
  const roleCapabilities: CapabilityCode[] = [
    'dashboard.read',
    'inventory.read',
    'report.export',
  ];
  const overrides: CapabilityOverride[] = [
    { capabilityCode: 'report.export', effect: 'ALLOW' },
    { capabilityCode: 'report.export', effect: 'DENY' },
  ];

  assert.deepEqual(resolveCapabilityCodes(roleCapabilities, overrides), [
    'dashboard.read',
    'inventory.read',
  ]);
});
