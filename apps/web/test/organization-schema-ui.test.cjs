const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function moduleFixture(api = async () => { throw Error('Unexpected request'); }, timers = {}) {
  const source = readFileSync(path.resolve(__dirname, '../src/organization-schema.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const output = {};
  new Function('exports', 'require', 'setTimeout', 'clearTimeout', compiled)(output, name => {
    assert.equal(name, './api'); return { api };
  }, timers.setTimeout ?? setTimeout, timers.clearTimeout ?? clearTimeout);
  return output;
}

const department = (id, parentId, name, sortOrder = 0) => ({ id, parentId, name, sortOrder, code: id, description: '', isActive: true, isBuiltin: false, legacyDutyGroup: null, activeMemberCount: 0, activePositionCount: 0, childCount: 0 });
const catalog = () => ({ revision: 4, maxDepartmentDepth: 12,
  departments: [department('root', null, '国旗队'), department('office', 'root', '办公室', 1), department('media', 'office', '新媒体部', 2), department('stock', 'root', '物资部', 3)],
  positions: [{ code: 'P_NEW', departmentId: 'media', name: '新媒体干事', description: '', sortOrder: 0, isActive: true, isBuiltin: false, activeMemberCount: 0, grants: [{ capabilityCode: 'asset.stock.manage', scopeType: 'DEPARTMENT' }] },
    { code: 'LEGACY_TEAM_ADMIN', departmentId: 'root', name: '队务管理员', description: '迁入原有权限', sortOrder: 1, isActive: true, isBuiltin: true, activeMemberCount: 1, grants: [{ capabilityCode: 'organization.structure.manage', scopeType: 'GLOBAL' }] }],
  capabilityOptions: [{ code: 'asset.stock.manage', name: '管理库存', description: '登记库存变化', group: '物资', scopeTypes: ['GLOBAL', 'DEPARTMENT', 'SUBTREE'] }, { code: 'organization.structure.manage', name: '管理成员任职', description: '维护成员归属与职务', group: '组织', scopeTypes: ['GLOBAL', 'DEPARTMENT', 'SUBTREE'] }],
});

test('动态部门可多级展开，父级候选能排除自身及子树，异常旧树不会无限递归', () => {
  const schema = moduleFixture(), value = catalog();
  assert.equal(schema.departmentPath(value, 'media'), '国旗队 / 办公室 / 新媒体部');
  assert.deepEqual([...schema.departmentDescendants(value, 'office')], ['office', 'media']);
  assert.deepEqual(schema.flattenDepartments(value).map(row => [row.department.id, row.depth]), [['root', 0], ['office', 1], ['media', 2], ['stock', 1]]);
  const loop = { departments: [department('a', 'b', '甲'), department('b', 'a', '乙')] };
  assert.equal(schema.flattenDepartments(loop).length, 2);
  assert.match(schema.departmentPath(loop, 'a'), /甲/);
});

test('目录支持任意新增职务名称且保留停用项，缺失/无版本的响应不能当保存结果', () => {
  const schema = moduleFixture(), value = catalog(); value.positions[0].isActive = false;
  assert.equal(schema.parseOrganizationCatalog(value), value);
  assert.equal(schema.positionDisplayName(value, 'P_NEW'), '新媒体干事');
  assert.equal(schema.positionDisplayName(value, 'LEGACY_TEAM_ADMIN'), '队务管理员');
  for (const invalid of [null, [], {}, { ...value, revision: 0 }, { ...value, departments: [{ id: 'a' }] }, { ...value, positions: [{ code: 'x' }] }]) assert.equal(schema.parseOrganizationCatalog(invalid), undefined);
});

test('组织写入超时结果待核对，关闭页面会取消所有读取', async () => {
  let expire;
  const schema = moduleFixture((_path, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })), { setTimeout: callback => { expire = callback; return 1; }, clearTimeout() {} });
  const group = schema.createOrganizationRequests();
  const writing = group.request('/developer/organization-schema/positions', { method: 'POST' });
  expire(); await assert.rejects(writing, error => schema.organizationConflict(error) && /结果待核对/.test(error.message));
  const reading = group.request('/organization/catalog');
  group.dispose(); await assert.rejects(reading, /aborted/);
  await assert.rejects(group.request('/organization/catalog'), /页面已关闭/);
});

function component(file, bindings, props, api = {}) {
  const text = readFileSync(path.resolve(__dirname, '../src/components', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file + '.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const source = ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(ast)).join('\n');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events = [], mounted = [], unmounted = [];
  const requests = { request: api.request ?? (async () => ({})), catalog: api.catalog ?? (async () => catalog()), dispose() {} };
  const helpers = moduleFixture();
  const context = vm.createContext({ ...helpers, computed: vue.computed, reactive: vue.reactive, ref: vue.ref, watch: vue.watch,
    defineProps: () => props, defineEmits: () => (...args) => events.push(args), onMounted: callback => mounted.push(callback), onBeforeUnmount: callback => unmounted.push(callback),
    createOrganizationRequests: () => requests, refreshSession: async () => {}, memberLabels: { formal: '正式役队员' },
  });
  vm.runInContext(compiled + `\nthis.subject={${bindings}};`, context);
  return { ...context.subject, events, async mount() { for (const callback of mounted) await callback(); }, unmount() { for (const callback of unmounted) callback(); } };
}

test('新增职务提交真实名称、所属部门和逐项范围，不生成或冒用系统身份', async () => {
  const calls = [], value = catalog();
  const state = component('OrgPositionEditor.vue', 'form,selected,save', { catalog: value, position: null, departmentId: 'media' }, {
    catalog: async (endpoint, options) => { calls.push({ endpoint, body: JSON.parse(options.body) }); return { ...value, revision: 5 }; },
  });
  state.form.name = '器材管理员'; state.selected.value = { 'asset.stock.manage': 'SUBTREE' };
  await state.save();
  assert.deepEqual(calls, [{ endpoint: '/developer/organization-schema/positions', body: { expectedRevision: 4, name: '器材管理员', departmentId: 'media', description: '', sortOrder: 0, grants: [{ capabilityCode: 'asset.stock.manage', scopeType: 'SUBTREE' }] } }]);
  assert.equal(state.events[0][0], 'saved'); state.unmount();
});

test('职务版本冲突保留草稿，明确重读后才可再保存；停用占用职务需显式结束任职', async () => {
  const value = catalog(), position = { ...value.positions[1] };
  const state = component('OrgPositionEditor.vue', 'form,selected,save,reload,conflicted,error', { catalog: value, position, departmentId: 'root' }, {
    catalog: async (_endpoint, options) => { if (options?.method) throw Object.assign(Error('conflict'), { status: 409 }); return { ...value, revision: 5 }; },
  });
  state.form.name = '统筹干事'; await state.save();
  assert.equal(state.conflicted.value, true); assert.equal(state.form.name, '统筹干事');
  await state.reload(); assert.equal(state.conflicted.value, false); assert.equal(state.form.name, '统筹干事');
  state.form.isActive = false; await state.save(); assert.match(state.error.value, /明确选择/); state.unmount();
});

test('成员跨部门兼任保留原队务管理员，关联部门自动加入且保存携带双版本', async () => {
  const value = catalog(), calls = [];
  const member = { id: 'm', displayName: '队员甲', username: 'fixture', memberType: 'formal', role: 'member', updatedAt: '2026-12-06T08:00:00.000Z', primaryDepartmentId: 'root', departmentIds: ['root'], positionCodes: ['LEGACY_TEAM_ADMIN'] };
  const appointments = { semester: { id: 's', name: '学期', status: 'ACTIVE' }, canManage: true, members: [member] };
  const state = component('OrgMemberAppointments.vue', 'data,form,open,togglePosition,save', { catalog: value }, {
    request: async (endpoint, options) => { if (options?.method) { calls.push({ endpoint, body: JSON.parse(options.body) }); return { message: '已保存' }; } return appointments; },
  });
  state.data.value = appointments; state.open(member); state.togglePosition('P_NEW', true);
  await state.save();
  assert.deepEqual(calls, [{ endpoint: '/organization/members/m/appointments', body: { primaryDepartmentId: 'root', departmentIds: ['root', 'media'], positionCodes: ['LEGACY_TEAM_ADMIN', 'P_NEW'], expectedUpdatedAt: member.updatedAt, expectedSchemaRevision: 4 } }]);
  state.unmount();
});
