const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vue = require('vue');

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function loadModule(filename, modules = {}) {
  const source = readFileSync(path.resolve(__dirname, '../src', filename), 'utf8')
    .replace('import.meta.env.VITE_API_BASE_URL', 'undefined');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const output = {};
  new Function('exports', 'require', compiled)(output, name => {
    assert.ok(Object.hasOwn(modules, name));
    return modules[name];
  });
  return output;
}

const { DEFAULT_CHRISTMAS_DECOR: defaults, parseChristmasDecor } = loadModule('christmas-decor.ts', { vue });
const viewAccess = loadModule('view-access.ts');

function fixture(api, user = { systemAccessLevel: 'DEVELOPER' }) {
  const published = [];
  let mount;
  const { useDeveloperSettings } = loadModule('use-developer-settings.ts', {
    vue: { ...vue, onMounted: callback => { mount = callback; }, onBeforeUnmount: () => {} },
    './api': { api, ApiError, session: { user } },
    './view-access': viewAccess,
  });
  const output = useDeveloperSettings({
    endpoint: '/developer/christmas-decor', name: '节日装饰', defaults, parse: parseChristmasDecor,
    publish: value => { published.push(value); }, savedMessage: '已保存。',
  });
  return { ...output, published, mount };
}

test('职务获开发者设置权限时可以读取并保存，日志查看权限只开放日志页', async () => {
  const sent = [];
  const api = async (_path, options) => {
    if (options.method !== 'PATCH') return { ...defaults, revision: 1 };
    const { expectedRevision, ...choices } = JSON.parse(options.body);
    sent.push(expectedRevision);
    return { ...choices, revision: expectedRevision + 1 };
  };
  const editor = fixture(api, { role: 'member', systemAccessLevel: 'TEAM', globalCapabilities: ['developer.settings.manage'] });
  await editor.mount();
  editor.draft.value.headerEnabled = !defaults.headerEnabled;
  assert.equal(editor.canSave.value, true);
  await editor.save();
  assert.deepEqual(sent, [1]);
  const reader = fixture(api, { role: 'member', systemAccessLevel: 'TEAM', globalCapabilities: ['audit.logs.read'] });
  await reader.mount();
  assert.equal(reader.canManage.value, false);
  assert.equal(reader.settings.value, null);
});

test('圣诞装饰保存冲突保留草稿，重读合并新配置，只在确认保存后发布', async () => {
  let current = { ...defaults, revision: 1 };
  const sent = [];
  const state = fixture(async (endpoint, options) => {
    assert.equal(endpoint, '/developer/christmas-decor');
    if (options.method !== 'PATCH') return current;
    const { expectedRevision, ...changes } = JSON.parse(options.body);
    sent.push(expectedRevision);
    if (expectedRevision !== current.revision) throw new ApiError('Conflict', 409);
    current = { ...changes, revision: current.revision + 1 };
    return current;
  });
  await state.mount();
  state.draft.value.snowmenEnabled = true;
  current = { ...current, revision: 2, footerEnabled: true };
  await state.save();
  assert.equal(state.needsReload.value, true);
  assert.equal(state.draft.value.snowmenEnabled, true);
  assert.equal(state.canSave.value, false);
  assert.deepEqual(state.published, []);
  await state.load();
  assert.equal(state.draft.value.snowmenEnabled, true);
  assert.equal(state.draft.value.footerEnabled, true);
  assert.equal(state.canSave.value, true);
  await state.save();
  assert.deepEqual(sent, [1, 2]);
  assert.deepEqual(state.published, [{ ...defaults, revision: 3, snowmenEnabled: true, footerEnabled: true }]);
});

test('旧服务不可用与保存响应丢失都不发布未经确认的装饰', async () => {
  const legacy = fixture(async () => { throw new ApiError('Not found', 404); });
  await legacy.mount();
  assert.match(legacy.error.value, /尚未提供/);
  assert.equal(legacy.canSave.value, false);

  let writes = 0;
  const unstable = fixture(async (_endpoint, options) => {
    if (options.method !== 'PATCH') return { ...defaults, revision: 1 };
    writes++;
    throw new TypeError('Lost response');
  });
  await unstable.mount();
  unstable.draft.value.overlayEnabled = true;
  await unstable.save();
  assert.equal(unstable.draft.value.overlayEnabled, true);
  assert.equal(unstable.needsReload.value, true);
  assert.deepEqual(unstable.published, []);
  await unstable.save();
  assert.equal(writes, 1);
});

test('旧版圣诞配置仍可读写，新开关只接受布尔值', async () => {
  const { snowmenEnabled: _snowmenEnabled, ...legacy } = { ...defaults, revision: 1 };
  assert.deepEqual(parseChristmasDecor(legacy), legacy);
  assert.equal(parseChristmasDecor({ ...legacy, snowmenEnabled: null }), undefined);
  const state = fixture(async (_endpoint, options) => {
    if (options.method !== 'PATCH') return legacy;
    const { expectedRevision, ...choices } = JSON.parse(options.body);
    assert.equal(Object.hasOwn(choices, 'snowmenEnabled'), false);
    return { ...choices, revision: expectedRevision + 1 };
  });
  await state.mount();
  state.draft.value.headerEnabled = true;
  await state.save();
  assert.deepEqual(state.published, [{ ...legacy, revision: 2, headerEnabled: true }]);
});
