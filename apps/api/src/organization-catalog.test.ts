import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { DatabaseService } from './database.service';
import { CreateOrganizationPositionDto, UpdateOrganizationDepartmentDto } from './organization-catalog.dto';
import { OrganizationCatalogService, validateOrganizationDepartmentTree } from './organization-catalog.service';
import type { OrganizationDepartment, OrganizationCatalogPosition, OrganizationPositionGrant } from './organization-catalog.types';
import type { AuthUser } from './types';

const TEAM = '10000000-0000-4000-8000-000000000001';
const TRAINING = '10000000-0000-4000-8000-000000000002';
const LOGISTICS = '10000000-0000-4000-8000-000000000003';
const DEV = '20000000-0000-4000-8000-000000000001';
const USER = '20000000-0000-4000-8000-000000000002';
const actor = (developer = true): AuthUser => ({ id: DEV, username: 'fixture', displayName: '测试开发者', role: 'admin', memberType: 'formal', orgUnit: null, capabilities: [], systemAccessLevel: developer ? 'DEVELOPER' : 'TEAM' });
const grant: OrganizationPositionGrant = { capabilityCode: 'member.read.managed', scopeType: 'DEPARTMENT' };
const department = (id: string, code: string, name: string, parentId: string | null): OrganizationDepartment => ({ id, code, name, parentId, description: '', sortOrder: 0, isActive: true, isBuiltin: true, legacyDutyGroup: null, activeMemberCount: 0, activePositionCount: 0, childCount: 0 });

function fixture() {
  let revision = 1;
  let departments = [department(TEAM, 'TEAM', '国旗护卫队', null), department(TRAINING, 'TRAINING', '训练组', TEAM), department(LOGISTICS, 'LOGISTICS', '后勤组', TEAM)];
  let positions: OrganizationCatalogPosition[] = [{ code: 'LOGISTICS_MEMBER', departmentId: LOGISTICS, name: '后勤组组员', description: '', sortOrder: 0, isActive: true, isBuiltin: true, grants: [], activeMemberCount: 0, openAppointmentCount: 0 }];
  let grants: Array<OrganizationPositionGrant & { positionCode: string }> = [{ positionCode: 'LOGISTICS_MEMBER', ...grant }];
  let assignments = [{ id: 'assignment-one', userId: USER, positionCode: 'LOGISTICS_MEMBER', departmentId: LOGISTICS, positionNameSnapshot: '后勤组组员', ended: false }];
  let memberCounts: Record<string, number> = {};
  let audits: unknown[] = [];
  let auditFails = false, transactions = 0;
  let pending = Promise.resolve();
  const capabilities = [
    { code: 'member.read.managed', name: '查看范围队员', description: '成员读取' },
    { code: 'inventory.read', name: '查看库存', description: '库存读取' },
    { code: 'audit.read', name: '系统日志', description: '开发者日志' },
  ];
  const positionRows = () => positions.map(position => {
    const open = assignments.filter(assignment => assignment.positionCode === position.code && !assignment.ended);
    return { ...position, activeMemberCount: new Set(open.map(assignment => assignment.userId)).size, openAppointmentCount: open.length };
  });
  const departmentRows = () => departments.map(node => ({ ...node, activeMemberCount: memberCounts[node.id] ?? 0, activePositionCount: positions.filter(position => position.departmentId === node.id && position.isActive).length, childCount: departments.filter(child => child.parentId === node.id && child.isActive).length }));
  const duplicate = () => Object.assign(new Error('fixture duplicate'), { code: '23505' });
  async function query(sql: string, params: unknown[] = []) {
    if (sql.startsWith('SELECT revision FROM organization_schema_state')) return { rows: [{ revision }] };
    if (sql.includes('FROM organization_departments ORDER BY id FOR UPDATE')) return { rows: structuredClone(departmentRows()) };
    if (sql.includes('FROM organization_departments department ORDER BY')) return { rows: structuredClone(departmentRows()) };
    if (sql.includes('FROM organization_positions position ORDER BY')) return { rows: structuredClone(positionRows()) };
    if (sql.includes('FROM organization_positions WHERE code=$1 FOR UPDATE')) return { rows: structuredClone(positionRows().filter(position => position.code === params[0])) };
    if (sql.startsWith('SELECT position_code AS')) return { rows: structuredClone([...grants].sort((a, b) => a.capabilityCode.localeCompare(b.capabilityCode))) };
    if (sql.startsWith('SELECT code,name,description FROM capability_catalog')) return { rows: structuredClone(capabilities) };
    if (sql.startsWith('SELECT code FROM capability_catalog WHERE')) return { rows: capabilities.filter(option => (params[0] as string[]).includes(option.code)).map(({ code }) => ({ code })) };
    if (sql.startsWith('INSERT INTO organization_departments')) {
      if (params[6] && departments.some(node => node.isActive && node.parentId === params[1] && node.name.toLowerCase() === String(params[3]).toLowerCase())) throw duplicate();
      departments.push({ ...department(params[0] as string, params[2] as string, params[3] as string, params[1] as string | null), description: params[4] as string, sortOrder: params[5] as number, isActive: params[6] as boolean, isBuiltin: false });
      return { rows: [] };
    }
    if (sql.startsWith('UPDATE organization_departments SET')) {
      const node = departments.find(node => node.id === params[0])!;
      if (params[5] && departments.some(other => other.id !== node.id && other.isActive && other.parentId === params[1] && other.name.toLowerCase() === String(params[2]).toLowerCase())) throw duplicate();
      Object.assign(node, { parentId: params[1], name: params[2], description: params[3], sortOrder: params[4], isActive: params[5] });
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO organization_positions')) {
      if (params[5] && positions.some(position => position.isActive && position.departmentId === params[1] && position.name.toLowerCase() === String(params[2]).toLowerCase())) throw duplicate();
      positions.push({ code: params[0] as string, departmentId: params[1] as string, name: params[2] as string, description: params[3] as string, sortOrder: params[4] as number, isActive: params[5] as boolean, isBuiltin: false, grants: [], activeMemberCount: 0, openAppointmentCount: 0 });
      return { rows: [] };
    }
    if (sql.startsWith('UPDATE organization_positions SET')) {
      const position = positions.find(position => position.code === params[0])!;
      Object.assign(position, { departmentId: params[1], name: params[2], description: params[3], sortOrder: params[4], isActive: params[5] });
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM organization_position_grants')) { grants = grants.filter(grant => grant.positionCode !== params[0]); return { rows: [] }; }
    if (sql.startsWith('INSERT INTO organization_position_grants')) { grants.push({ positionCode: params[0] as string, capabilityCode: params[1] as string, scopeType: params[2] as OrganizationPositionGrant['scopeType'] }); return { rows: [] }; }
    if (sql.startsWith('UPDATE member_position_assignments assignment')) {
      const ended = assignments.filter(assignment => assignment.positionCode === params[0] && !assignment.ended);
      ended.forEach(assignment => { assignment.ended = true; });
      return { rows: ended.map(({ id }) => ({ id })) };
    }
    if (sql.startsWith('UPDATE organization_schema_state')) { revision++; return { rows: [{ revision }] }; }
    if (sql.startsWith('INSERT INTO audit_logs')) {
      if (auditFails) throw new Error('fixture audit failure');
      audits.push(JSON.parse(params[4] as string)); return { rows: [] };
    }
    throw new Error('Unexpected catalog fixture query: ' + sql);
  }
  const db = { query, async transaction(callback: (client: unknown) => Promise<unknown>) {
    transactions++;
    let release!: () => void; const permit = new Promise<void>(resolve => { release = resolve; });
    const previous = pending; pending = previous.then(() => permit); await previous;
    const before = structuredClone({ revision, departments, positions, grants, assignments, memberCounts, audits });
    try { return await callback({ query }); }
    catch (error) { ({ revision, departments, positions, grants, assignments, memberCounts, audits } = before); throw error; }
    finally { release(); }
  } } as unknown as DatabaseService;
  return { service: new OrganizationCatalogService(db),
    get revision() { return revision; }, get assignments() { return assignments; }, get audits() { return audits; }, get transactions() { return transactions; },
    members(departmentId: string, count: number) { memberCounts[departmentId] = count; },
    auditFailure() { auditFails = true; },
  };
}

test('组织目录公开投影不含成员计数或权限，登录目录包含已停用项目的历史名称', async () => {
  const f = fixture(); const catalog = await f.service.getCatalog(); const publicCatalog = await f.service.getPublicCatalog();
  assert.equal(catalog.maxDepartmentDepth, 12);
  assert.equal(catalog.positions[0].activeMemberCount, 1);
  assert.ok(catalog.capabilityOptions.every(option => option.code !== 'audit.read'));
  assert.ok(catalog.capabilityOptions.find(option => option.code === 'member.read.managed')?.scopeTypes.includes('DEPARTMENT'));
  assert.deepEqual(Object.keys(publicCatalog).sort(), ['departments', 'positions', 'revision']);
  assert.deepEqual(Object.keys(publicCatalog.positions[0]).sort(), ['code', 'departmentId', 'description', 'name', 'sortOrder']);
  assert.equal(JSON.stringify(publicCatalog).includes('capability'), false);
});

test('只有开发者能定义架构，未知字段和无效版本在进入事务前拒绝', async () => {
  const f = fixture();
  await assert.rejects(f.service.createDepartment(actor(false), { expectedRevision: 1, name: '技术部' }), (error: any) => error.getStatus() === 403);
  await assert.rejects(f.service.createDepartment(actor(), { expectedRevision: 1, name: '技术部', code: 'OVERRIDE' } as any), (error: any) => error.getStatus() === 400);
  await assert.rejects(f.service.createDepartment(actor(), { expectedRevision: 0, name: '技术部' }), (error: any) => error.getStatus() === 400);
  assert.equal(f.transactions, 0);
});

test('多级部门拒绝循环、无效父和超过12级的整个子树', async () => {
  assert.doesNotThrow(() => validateOrganizationDepartmentTree([{ id: 'a', parentId: null }, { id: 'b', parentId: 'a' }]));
  assert.throws(() => validateOrganizationDepartmentTree([{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }]));
  assert.throws(() => validateOrganizationDepartmentTree([{ id: 'a', parentId: 'missing' }]));
  assert.throws(() => validateOrganizationDepartmentTree(Array.from({ length: 13 }, (_, i) => ({ id: String(i), parentId: i ? String(i-1) : null }))));
  const f = fixture();
  await assert.rejects(f.service.updateDepartment(actor(), TEAM, { expectedRevision: 1, parentId: TRAINING }), (error: any) => error.getStatus() === 400);
  const first = await f.service.createDepartment(actor(), { expectedRevision: 1, name: '新部门', parentId: TRAINING });
  await assert.rejects(f.service.updateDepartment(actor(), TRAINING, { expectedRevision: 2, parentId: first.createdDepartmentId }), (error: any) => error.getStatus() === 400);
});

test('同父部门名称唯一，不同部门可有同名职务；稳定code由服务器生成', async () => {
  const f = fixture();
  await f.service.createDepartment(actor(), { expectedRevision: 1, name: '技术部', parentId: TEAM });
  await assert.rejects(f.service.createDepartment(actor(), { expectedRevision: 2, name: '技术部', parentId: TEAM }), (error: any) => error.getStatus() === 409);
  const a = await f.service.createPosition(actor(), { expectedRevision: 2, name: '组长', departmentId: TRAINING, grants: [grant] });
  const b = await f.service.createPosition(actor(), { expectedRevision: 3, name: '组长', departmentId: LOGISTICS, grants: [] });
  assert.match(a.createdPositionCode!, /^P_[A-F0-9]{32}$/);
  assert.notEqual(a.createdPositionCode, b.createdPositionCode);
  await assert.rejects(f.service.createPosition(actor(), { expectedRevision: 4, name: '组长', departmentId: TRAINING, grants: [] }), (error: any) => error.getStatus() === 409);
  assert.equal(f.revision, 4);
});

test('并发旧版本不能覆盖目录，审计失败同时回滚目录和版本', async () => {
  const f = fixture();
  const changes = await Promise.allSettled(['甲部门', '乙部门'].map(name => f.service.createDepartment(actor(), { expectedRevision: 1, name, parentId: TEAM })));
  assert.equal(changes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(changes.filter(result => result.status === 'rejected').length, 1);
  assert.equal(f.revision, 2);
  f.auditFailure();
  await assert.rejects(f.service.createDepartment(actor(), { expectedRevision: 2, name: '回滚部门' }), /fixture audit failure/);
  assert.equal(f.revision, 2);
  assert.equal((await f.service.getCatalog()).departments.some(node => node.name === '回滚部门'), false);
});

test('部门停用展示占用数量，根部门始终保留，岗位显式撤任后可停用且不删除历史', async () => {
  const f = fixture();
  f.members(TRAINING, 2);
  await assert.rejects(f.service.updateDepartment(actor(), TRAINING, { expectedRevision: 1, isActive: false }), (error: any) => error.getStatus() === 409 && error.getResponse().activeMemberCount === 2);
  await assert.rejects(f.service.updateDepartment(actor(), TEAM, { expectedRevision: 1, isActive: false }), (error: any) => error.getStatus() === 400);
  await assert.rejects(f.service.updatePosition(actor(), 'LOGISTICS_MEMBER', { expectedRevision: 1, isActive: false }), (error: any) => error.getStatus() === 409 && error.getResponse().requiresEndAppointments);
  await assert.rejects(f.service.updatePosition(actor(), 'LOGISTICS_MEMBER', { expectedRevision: 1, departmentId: TRAINING }), (error: any) => error.getStatus() === 409);
  const catalog = await f.service.updatePosition(actor(), 'LOGISTICS_MEMBER', { expectedRevision: 1, isActive: false, endAppointments: true });
  assert.equal(catalog.positions[0].isActive, false);
  assert.equal(catalog.positions[0].activeMemberCount, 0);
  assert.equal(f.assignments.length, 1);
  assert.equal(f.assignments[0].ended, true);
  assert.equal(f.assignments[0].positionNameSnapshot, '后勤组组员');
  assert.equal((await f.service.getPublicCatalog()).positions.length, 0);
});

test('未知功能、不支持的范围和重复授权被拒绝，同值更新不递增版本', async () => {
  const f = fixture();
  for (const grants of [[{ capabilityCode: 'inventory.read', scopeType: 'DEPARTMENT' }], [{ capabilityCode: 'audit.read', scopeType: 'GLOBAL' }], [grant, grant], [{ ...grant, extra: true }]]) {
    await assert.rejects(f.service.createPosition(actor(), { expectedRevision: 1, name: '非法职务', departmentId: TRAINING, grants } as any), (error: any) => error.getStatus() === 400);
  }
  const saved = await f.service.updatePosition(actor(), 'LOGISTICS_MEMBER', { expectedRevision: 1, name: '后勤组组员', grants: [grant] });
  assert.equal(saved.revision, 1);
  assert.equal(f.audits.length, 0);
});

test('组织DTO拒绝null布尔、非整数排序和嵌套未知字段，明确null上级可创建根节点', async () => {
  const invalid = plainToInstance(CreateOrganizationPositionDto, { expectedRevision: 1, name: '职务', departmentId: TRAINING, isActive: null, sortOrder: .5, grants: [{ ...grant, unexpected: true }] });
  assert.ok((await validate(invalid, { whitelist: true, forbidNonWhitelisted: true })).length > 0);
  const nullParent = plainToInstance(UpdateOrganizationDepartmentDto, { expectedRevision: 1, parentId: null });
  assert.equal((await validate(nullParent, { whitelist: true, forbidNonWhitelisted: true })).length, 0);
});
