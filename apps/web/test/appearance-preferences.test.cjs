const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
const dateSource = readFileSync(path.join(__dirname, '../src/date-display.ts'), 'utf8').replace(/^export /gm, '');

function fixture(stored = {}) {
  const values = new Map(Object.entries(stored));
  const calls = [];
  let status = 200;
  let reply = async () => ({ message: 'saved', uiTheme: 'dawn-formation', uiColorMode: 'dark' });
  const source = readFileSync(path.join(__dirname, '../src/api.ts'), 'utf8')
    .replace(/^import .*$/gm, '').replace('import.meta.env.VITE_API_BASE_URL', 'undefined');
  const code = ts.transpileModule(`${dateSource}\n${source}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const document = { documentElement: { dataset: {}, style: {} } };
  const context = vm.createContext({ exports: {}, ...vue, Headers, FormData, document,
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
    fetch: async (url, options) => { calls.push({ url, options }); return { ok: status < 400, status, json: () => reply(url) }; },
  });
  vm.runInContext(code, context);
  return { ...context.exports, document, values, calls, reply: callback => { reply = callback; }, status: value => { status = value; } };
}
const user = { id: 'a', role: 'member', uiTheme: 'dawn-formation', uiColorMode: 'dark' };
const storedUser = value => ({ 'flag-guard-user': JSON.stringify(value), 'flag-guard-token': 'demo-session' });

test('本机无效外观值安全恢复旧默认值', () => {
  const f = fixture({ 'flag-guard-ui-theme': 'invalid', 'flag-guard-ui-color-mode': 'invalid' });
  assert.equal(f.currentUiTheme(), 'crimson-documentary'); assert.equal(f.currentUiColorMode(), 'light');
  assert.equal(f.document.documentElement.style.colorScheme, 'light');
});
test('账号偏好覆盖该浏览器上一个账号的外观', () => {
  const f = fixture({ ...storedUser(user), 'flag-guard-ui-theme': 'minimal', 'flag-guard-ui-color-mode': 'light' });
  assert.equal(f.currentUiTheme(), 'dawn-formation'); assert.equal(f.currentUiColorMode(), 'dark');
});
test('登录前切换只保存本机，不请求账号接口', async () => {
  const f = fixture(); await f.updateAppearancePreference({ uiColorMode: 'dark' });
  assert.equal(f.calls.length, 0); assert.equal(f.values.get('flag-guard-ui-color-mode'), 'dark');
});
test('日夜切换即时预览且只提交变化维度，保存后释放忙碌状态', async () => {
  const f = fixture(storedUser({ ...user, uiColorMode: 'light' }));
  let finish; const response = new Promise(resolve => { finish = resolve; }); f.reply(() => response);
  const pending = f.updateAppearancePreference({ uiColorMode: 'dark' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(f.appearance.saving, true); assert.equal(f.document.documentElement.dataset.colorMode, 'dark');
  assert.deepEqual(JSON.parse(f.calls[0].options.body), { uiColorMode: 'dark' });
  finish({ message: 'saved', uiTheme: 'dawn-formation', uiColorMode: 'dark' }); await pending;
  assert.equal(f.session.user.uiColorMode, 'dark'); assert.equal(f.appearance.saving, false);
});
test('外观保存失败恢复界面和浏览器记忆，并保留原账号数据', async () => {
  const f = fixture(storedUser(user)); f.reply(async () => { throw new Error('network unavailable'); });
  await assert.rejects(f.updateAppearancePreference({ uiTheme: 'minimal', uiColorMode: 'light' }));
  assert.equal(f.currentUiTheme(), 'dawn-formation'); assert.equal(f.currentUiColorMode(), 'dark');
  assert.equal(f.values.get('flag-guard-ui-theme'), 'dawn-formation'); assert.equal(f.appearance.saving, false);
});
test('切换皮肤保留暗夜模式，不能同时提交第二项外观更新', async () => {
  const f = fixture(storedUser(user)); let finish;
  const response = new Promise(resolve => { finish = resolve; }); f.reply(() => response);
  const pending = f.updateUiThemePreference('minimal'); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.currentUiColorMode(), 'dark');
  await assert.rejects(f.updateAppearancePreference({ uiColorMode: 'light' }), /正在保存/);
  finish({ message: 'saved', uiTheme: 'minimal', uiColorMode: 'dark' }); await pending;
  assert.equal(f.currentUiTheme(), 'minimal');
});
test('旧外观请求在切换登录账号后返回，不能覆盖新账号', async () => {
  const f = fixture(storedUser(user)); let finish;
  const response = new Promise(resolve => { finish = resolve; }); f.reply(() => response);
  const pending = f.updateUiThemePreference('minimal'); await Promise.resolve(); await Promise.resolve();
  f.session.user = { ...user, id: 'b', uiTheme: 'crimson-documentary', uiColorMode: 'light' };
  f.applyUiTheme('crimson-documentary'); f.applyUiColorMode('light');
  finish({ message: 'saved', uiTheme: 'minimal', uiColorMode: 'dark' }); await pending;
  assert.equal(f.currentUiTheme(), 'crimson-documentary'); assert.equal(f.session.user.id, 'b');
});
test('登录服务端偏好为准，旧账号没有日夜字段时恢复白昼', async () => {
  const f = fixture({ 'flag-guard-ui-color-mode': 'dark' });
  f.reply(async () => ({ accessToken: 'demo-session', user: { ...user, uiColorMode: undefined }, mustChangePassword: false }));
  await f.login('demo-account', 'demo-password');
  assert.equal(f.currentUiColorMode(), 'light'); assert.equal(f.currentUiTheme(), 'dawn-formation');
});
test('较早发出的账号刷新不能覆盖刚保存的日夜偏好', async () => {
  const oldUser = { ...user, uiColorMode: 'light' };
  const f = fixture(storedUser(oldUser)); let finishRefresh;
  const response = new Promise(resolve => { finishRefresh = resolve; });
  f.reply(url => url.endsWith('/auth/me') ? response : Promise.resolve({ message: 'saved', uiTheme: 'dawn-formation', uiColorMode: 'dark' }));
  const refreshing = f.refreshSession(); await f.updateAppearancePreference({ uiColorMode: 'dark' });
  finishRefresh({ user: oldUser }); await refreshing;
  assert.equal(f.currentUiColorMode(), 'dark'); assert.equal(f.session.user.uiColorMode, 'dark');
  assert.equal(JSON.parse(f.values.get('flag-guard-user')).uiColorMode, 'dark');
});
test('保存期间登录失效时退出账号并恢复最后成功的外观', async () => {
  const f = fixture(storedUser(user)); f.status(401); f.reply(async () => ({ message: '登录已失效' }));
  await assert.rejects(f.updateAppearancePreference({ uiColorMode: 'light' }), /登录已失效/);
  assert.equal(f.session.user, null); assert.equal(f.currentUiColorMode(), 'dark');
  assert.equal(f.appearance.saving, false); assert.equal(f.values.has('flag-guard-token'), false);
});
test('旧外观请求的 401 响应不能退出刚登录的新账号', async () => {
  const f = fixture(storedUser(user)); f.status(401); let finish;
  const response = new Promise(resolve => { finish = resolve; }); f.reply(() => response);
  const pending = f.updateAppearancePreference({ uiColorMode: 'light' }); await Promise.resolve(); await Promise.resolve();
  f.session.user = { ...user, id: 'b', uiTheme: 'minimal' }; f.values.set('flag-guard-token', 'new-demo-session');
  f.applyUiTheme('minimal'); f.applyUiColorMode('dark'); finish({ message: '旧会话失效' });
  await assert.rejects(pending, /旧会话失效/);
  assert.equal(f.session.user.id, 'b'); assert.equal(f.values.get('flag-guard-token'), 'new-demo-session');
  assert.equal(f.currentUiTheme(), 'minimal'); assert.equal(f.currentUiColorMode(), 'dark');
});
