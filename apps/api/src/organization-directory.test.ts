import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseService } from './database.service';
import {
  assertOrganizationSelectionDelegable, resolveOrganizationSelection,
  type DirectoryDepartment, type OrganizationSelection,
} from './organization-directory';
import type { AuthUser } from './types';

const departments: DirectoryDepartment[] = [
  { id: 'team', parentId: null, code: 'TEAM', name: '国旗护卫队', isActive: true, legacyDutyGroup: null },
  { id: 'training', parentId: 'team', code: 'TRAINING', name: '训练组', isActive: true, legacyDutyGroup: 'TRAINING' },
  { id: 'custom', parentId: 'training', code: 'D_UNIT', name: '训练保障', isActive: true, legacyDutyGroup: null },
];
const custom = { code: 'P_CUSTOM', departmentId: 'custom', name: '保障负责人', isActive: true };
const permanent = { code: 'TEAM_ADMIN', departmentId: 'team', name: '队务管理员', isActive: true };

function runner(query: (sql: string, params: unknown[]) => object[]) {
  return { query: async (sql: string, params: unknown[] = []) => ({ rows: query(sql,params) }) } as unknown as Pick<DatabaseService, 'query'>;
}

test('旧资料保存保留自定义主部门与兼任，新表单明确清空时仍保留长期任职', async () => {
  const client = runner((sql, params) => {
    if (sql.includes('organization_schema_state')) return [{ revision: 1 }];
    if (sql.includes('FROM organization_departments')) return departments;
    if (sql.includes('FROM member_department_memberships')) return [{ department_id: 'custom', is_primary: true }];
    if (sql.includes('FROM member_position_assignments')) return [
      { position_code: custom.code, semester_id: 'term' }, { position_code: permanent.code, semester_id: null },
    ];
    if (sql.includes('FROM organization_positions')) return [custom, permanent].filter(position => (params[0] as string[]).includes(position.code));
    throw new Error(sql);
  });
  const options = { semesterId: 'term', userId: 'member' };
  const prior = await resolveOrganizationSelection(client, { memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: [] }, options);
  assert.equal(prior.primaryDepartmentId, 'custom');
  assert.deepEqual(prior.positionCodes, [custom.code, permanent.code]);
  const edited = await resolveOrganizationSelection(client, { memberType: 'formal', primaryDepartmentId: 'training', positionCodes: [] }, options);
  assert.equal(edited.primaryDepartmentId, 'training');
  assert.deepEqual(edited.positionCodes, [permanent.code]);
});

test('部门管理者不能借撤任或恢复在役身份改变超出本人管理范围的授权', async () => {
  const actor: AuthUser = {
    id: 'manager', username: 'fixture', displayName: '测试管理者', role: 'member', orgUnit: '训练保障', memberType: 'formal',
    capabilities: ['organization.structure.manage', 'attendance.manage'], globalCapabilities: [],
    organizationGrants: [
      { positionCode: 'P_MANAGER', positionName: '部门负责人', departmentId: 'custom', capabilityCode: 'organization.structure.manage', scopeType: 'DEPARTMENT' },
      { positionCode: 'P_MANAGER', positionName: '部门负责人', departmentId: 'custom', capabilityCode: 'attendance.manage', scopeType: 'DEPARTMENT' },
    ],
  };
  const selection: OrganizationSelection = {
    primaryDepartmentId: 'custom', dutyGroup: 'TRAINING', orgUnit: '训练保障', positionCodes: [], departmentIds: ['custom'], departments, positions: [],
    previousDepartmentIds: ['custom'], previousPositionCodes: [custom.code], previousPrimaryDepartmentId: 'custom',
  };
  let scope = 'GLOBAL';
  const client = runner((sql, params) => {
    if (sql.includes('organization_position_allows')) return [{ allowed: true }];
    if (sql.includes('organization_position_grants')) {
      assert.deepEqual(params[0], [custom.code]);
      return [{ capability_code: 'attendance.manage', scope_type: scope, department_id: 'custom' }];
    }
    if (sql.includes('FROM organization_positions')) return [{ department_id: 'custom' }];
    throw new Error(sql);
  });
  await assert.rejects(assertOrganizationSelectionDelegable(client, actor, 'term', selection, 'member'), /不能任免/);
  await assert.rejects(assertOrganizationSelectionDelegable(client, actor, 'term', {
    ...selection, positionCodes: [custom.code], positions: [custom],
  }, 'member', 'organization.structure.manage', { recheckRetainedPositions: true }), /不能任免/);
  scope = 'DEPARTMENT';
  await assert.doesNotReject(assertOrganizationSelectionDelegable(client, actor, 'term', selection, 'member'));
});
