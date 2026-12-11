const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vue = require('vue');
function compile(file, modules = {}) {
  const output = {};
  const source = readFileSync(path.resolve(__dirname, '../src', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  new Function('exports', 'require', code)(output, name => modules[name] ?? compile(name.replace(/^\.\//, '') + '.ts', modules));
  return output;
}
function fixture(api) {
  const registration = compile('registration.ts');
  const directory = compile('organization-directory.ts', { vue, './api': { api }, './registration': registration });
  return { ...directory, registration };
}
const value = (revision = 1) => ({ revision, departments: [{ id: 'dept', parentId: null, code: 'D_OFFICE', name: '办公室', sortOrder: 0, legacyDutyGroup: null }], positions: [{ code: 'P_NEW', departmentId: 'dept', name: '协调员', description: '', sortOrder: 0 }] });

test('公开目录后能升级完整目录，响应标签在同一页面随目录更新', async () => {
  const requests = [];
  const state = fixture(endpoint => new Promise(resolve => requests.push({ endpoint, resolve })));
  const publicRead = state.loadOrganizationDirectory(true), privateRead = state.loadOrganizationDirectory(false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].endpoint, '/public/organization-catalog');
  requests[0].resolve(value()); await publicRead;
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(requests[1].endpoint, '/organization/catalog');
  requests[1].resolve({ ...value(), positions: [...value().positions, { code: 'P_OLD', departmentId: 'dept', name: '原协调员', sortOrder: 1, isActive: false }] });
  await privateRead;
  assert.equal(state.organizationDirectory.value.positions.find(p => p.code === 'P_OLD').isActive, false);
  const label = vue.computed(() => state.registration.registrationPositionLabels.P_NEW);
  assert.equal(label.value, '协调员');
  state.installOrganizationDirectory({ ...value(2), positions: [{ ...value().positions[0], name: '联络员' }] });
  assert.equal(label.value, '联络员');
});

test('同一失败读取的并发调用不会串行自动重试，明确重新读取可以恢复', async () => {
  let calls = 0, reject;
  const state = fixture(() => { calls++; return new Promise((_resolve, failure) => { reject = failure; }); });
  const first = state.loadOrganizationDirectory(), second = state.loadOrganizationDirectory();
  reject(Error('network down')); await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(state.organizationDirectory.value, null);
  assert.match(state.organizationDirectoryError.value, /network down/);
});

test('公开活动目录不会丢掉已有历史名称，也不会把停用职务重新开放', () => {
  const state = fixture(async () => value());
  state.installOrganizationDirectory({ ...value(), positions: [...value().positions, { code: 'P_OLD', departmentId: 'dept', name: '旧职务', sortOrder: 1, isActive: false }] });
  state.installOrganizationDirectory(value(2), true);
  assert.equal(state.registration.registrationPositionLabels.P_OLD, '旧职务');
  assert.equal(state.organizationDirectory.value.positions.find(p => p.code === 'P_OLD').isActive, false);
  assert.equal(state.registration.registrationPositionDisabled('P_OLD', { memberType: 'formal', dutyGroup: null, positionCodes: [] }), true);
});
