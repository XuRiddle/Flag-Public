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
  let source = readFileSync(path.resolve(__dirname, '../src', filename), 'utf8')
    .replace('import.meta.env.VITE_API_BASE_URL', 'undefined');
  if (filename.endsWith('.vue')) {
    source = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
      + '\nexport { profile, draft, changed, settings, needsReload, error, canManage, canSave, load, save, discard };';
  }
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const output = {};
  new Function('exports', 'require', 'defineEmits', compiled)(output, name => {
    assert.ok(Object.hasOwn(modules, name));
    return modules[name];
  }, () => () => {});
  return output;
}

const { DEFAULT_CHRISTMAS_DECOR: defaults, DEFAULT_DECOR_PROFILES, parseChristmasDecor, parseDecorProfiles } = loadModule('christmas-decor.ts', { vue });
const viewAccess = loadModule('view-access.ts');

function initial() {
  const config = structuredClone(DEFAULT_DECOR_PROFILES);
  config.revision = 1;
  Object.assign(config.profiles['spring-festival'], { headerEnabled: true, overlayEnabled: true, density: 64 });
  return config;
}

function fixture(api, user = { systemAccessLevel: 'DEVELOPER' }) {
  const published = [];
  let mount;
  const decor = loadModule('christmas-decor.ts', { vue });
  const editor = loadModule('use-developer-settings.ts', {
    vue: { ...vue, onMounted: callback => { mount = callback; }, onBeforeUnmount: () => {} },
    './api': { api, ApiError, session: { user } },
    './view-access': viewAccess,
  });
  const output = loadModule('components/ChristmasDecorSettings.vue', {
    vue, '@tabler/icons-vue': {}, '../use-developer-settings': editor,
    '../christmas-decor': { ...decor, publishDecorProfiles(value) {
      decor.publishDecorProfiles(value);
      published.push({ ...decor.christmasDecor.value });
    } },
  });
  return { ...output, published, mount, decor };
}

test('职务获开发者设置权限时可以读取并保存，日志查看权限只开放日志页', async () => {
  const sent = [];
  const api = async (_path, options) => {
    if (options.method !== 'PATCH') return initial();
    const { expectedRevision, ...choices } = JSON.parse(options.body);
    sent.push(expectedRevision);
    return { ...choices, revision: expectedRevision + 1 };
  };
  const editor = fixture(api, { role: 'member', systemAccessLevel: 'TEAM', globalCapabilities: ['developer.settings.manage'] });
  await editor.mount();
  editor.profile.value.headerEnabled = !defaults.headerEnabled;
  assert.equal(editor.canSave.value, true);
  await editor.save();
  assert.deepEqual(sent, [1]);
  const reader = fixture(api, { role: 'member', systemAccessLevel: 'TEAM', globalCapabilities: ['audit.logs.read'] });
  await reader.mount();
  assert.equal(reader.canManage.value, false);
  assert.equal(reader.settings.value, null);
});

test('保存冲突后，两个主题均只合并本地改过的字段，未修改的主题选择跟随服务器', async () => {
  let current = initial();
  const sent = [];
  const state = fixture(async (endpoint, options) => {
    assert.equal(endpoint, '/developer/christmas-decor/profiles');
    if (options.method !== 'PATCH') return current;
    const { expectedRevision, ...changes } = JSON.parse(options.body);
    sent.push(expectedRevision);
    if (expectedRevision !== current.revision) throw new ApiError('Conflict', 409);
    current = { ...changes, revision: current.revision + 1 };
    return current;
  });
  await state.mount();
  state.profile.value.snowmenEnabled = true;
  state.draft.value.festival = 'spring-festival';
  state.profile.value.speed = 125;
  state.draft.value.festival = 'christmas';
  current.revision = 2;
  current.festival = 'spring-festival';
  current.profiles.christmas.footerEnabled = true;
  current.profiles['spring-festival'].density = 21;
  await state.save();
  assert.equal(state.needsReload.value, true);
  assert.equal(state.profile.value.snowmenEnabled, true);
  assert.equal(state.canSave.value, false);
  assert.deepEqual(state.published, []);
  await state.load();
  assert.equal(state.draft.value.festival, 'spring-festival');
  assert.equal(state.draft.value.profiles.christmas.snowmenEnabled, true);
  assert.equal(state.draft.value.profiles.christmas.footerEnabled, true);
  assert.equal(state.profile.value.speed, 125);
  assert.equal(state.profile.value.density, 21);
  assert.equal(state.canSave.value, true);
  await state.save();
  assert.deepEqual(sent, [1, 2]);
  assert.deepEqual(state.published, [{ ...initial().profiles['spring-festival'], festival: 'spring-festival', revision: 3, speed: 125, density: 21 }]);
});

test('旧服务不可用与保存响应丢失都不发布未经确认的装饰', async () => {
  const legacy = fixture(async () => { throw new ApiError('Not found', 404); });
  await legacy.mount();
  assert.match(legacy.error.value, /尚未提供/);
  assert.equal(legacy.canSave.value, false);

  let writes = 0;
  const unstable = fixture(async (_endpoint, options) => {
    if (options.method !== 'PATCH') return initial();
    writes++;
    throw new TypeError('Lost response');
  });
  await unstable.mount();
  unstable.profile.value.overlayEnabled = true;
  await unstable.save();
  assert.equal(unstable.profile.value.overlayEnabled, true);
  assert.equal(unstable.needsReload.value, true);
  assert.deepEqual(unstable.published, []);
  await unstable.save();
  assert.equal(writes, 1);
});

test('切换主题保留两份草稿，一次保存完整配置，只发布已确认的当前主题', async () => {
  let current = initial();
  const writes = [];
  const editor = fixture(async (endpoint, options) => {
    assert.equal(endpoint, '/developer/christmas-decor/profiles');
    if (options.method !== 'PATCH') return current;
    writes.push(JSON.parse(options.body));
    const { expectedRevision, ...choices } = JSON.parse(options.body);
    assert.equal(expectedRevision, current.revision);
    current = { ...choices, revision: current.revision + 1 };
    return current;
  });
  await editor.mount();
  assert.equal(editor.changed.value, false);
  editor.profile.value.density = 32;
  editor.profile.value.snowmenEnabled = true;
  editor.draft.value.festival = 'spring-festival';
  assert.equal(editor.profile.value.density, 64);
  assert.equal(editor.profile.value.snowmenEnabled, false);
  editor.profile.value.trimScale = 125;
  editor.draft.value.festival = 'christmas';
  assert.equal(editor.profile.value.density, 32);
  assert.equal(editor.profile.value.trimScale, 100);
  editor.draft.value.festival = 'spring-festival';
  assert.equal(editor.profile.value.trimScale, 125);
  assert.deepEqual(editor.settings.value, initial());
  assert.equal(editor.canSave.value, true);
  assert.equal(editor.decor.springOverlayActive.value, false);
  assert.deepEqual(writes, []);
  await editor.save();
  const profiles = initial().profiles;
  Object.assign(profiles.christmas, { density: 32, snowmenEnabled: true });
  profiles['spring-festival'].trimScale = 125;
  assert.deepEqual(writes, [{ expectedRevision: 1, festival: 'spring-festival', profiles }]);
  assert.deepEqual(editor.published, [{ revision: 2, festival: 'spring-festival', ...profiles['spring-festival'] }]);
  assert.equal(editor.changed.value, false);
  assert.equal(editor.decor.springOverlayActive.value, true);
  editor.draft.value.festival = 'christmas';
  assert.equal(editor.canSave.value, true);
  assert.equal(editor.decor.springOverlayActive.value, true);
  await editor.save();
  assert.deepEqual(writes[1], { expectedRevision: 2, festival: 'christmas', profiles });
  assert.deepEqual(editor.published[1], { revision: 3, festival: 'christmas', ...profiles.christmas });
  assert.equal(editor.decor.springOverlayActive.value, false);
});

test('重读保留编辑过的主题选择，放弃修改还原两份参数及当前主题', async () => {
  const editor = fixture(async () => initial());
  await editor.mount();
  editor.draft.value.festival = 'spring-festival';
  editor.profile.value.speed = 200;
  editor.draft.value.festival = 'christmas';
  assert.equal(editor.changed.value, true);
  editor.profile.value.lightsEnabled = false;
  editor.draft.value.festival = 'spring-festival';
  await editor.load();
  assert.equal(editor.draft.value.festival, 'spring-festival');
  assert.equal(editor.profile.value.speed, 200);
  editor.discard();
  assert.deepEqual(editor.draft.value, initial());
  assert.equal(editor.canSave.value, false);
  editor.profile.value.speed = 120;
  editor.discard();
  assert.deepEqual(editor.draft.value, initial());
  assert.deepEqual(editor.published, []);
});

test('开发者接口要求两个完整主题，拒绝缺失或越界的非当前配置', () => {
  assert.deepEqual(parseDecorProfiles(initial()), initial());
  assert.equal(parseDecorProfiles({ ...initial(), festival: 'unknown' }), undefined);
  assert.equal(parseDecorProfiles({ ...initial(), revision: 0 }), undefined);
  assert.equal(parseDecorProfiles({ ...initial(), profiles: { christmas: initial().profiles.christmas } }), undefined);
  for (const key of Object.keys(initial().profiles.christmas)) {
    const data = initial();
    delete data.profiles['spring-festival'][key];
    assert.equal(parseDecorProfiles(data), undefined);
  }
  const invalid = initial();
  invalid.profiles['spring-festival'].density = 101;
  assert.equal(parseDecorProfiles(invalid), undefined);
});

test('公开接口兼容旧版圣诞配置，新开关只接受布尔值，节日只接受已支持的选项', () => {
  const { snowmenEnabled: _snowmenEnabled, festival: _festival, ...legacy } = { ...defaults, revision: 1 };
  assert.deepEqual(parseChristmasDecor(legacy), legacy);
  for (const festival of [null, false, 'unknown', ['spring-festival']]) {
    assert.equal(parseChristmasDecor({ ...legacy, festival }), undefined);
  }
  assert.equal(parseChristmasDecor({ ...legacy, snowmenEnabled: null }), undefined);
  assert.equal(parseDecorProfiles(legacy), undefined);
});
