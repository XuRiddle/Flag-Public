const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const read = (file) => readFileSync(path.join(__dirname, '../src', file), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));
const navigation = {};
vm.runInNewContext(ts.transpileModule(read('asset-navigation.ts'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: navigation });

function script(file) {
  const full = read(file).replaceAll('import.meta.env', '({ DEV: false })');
  const source = file.endsWith('.vue') ? full.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1] : full;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node))
    .map((node) => node.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

test('旧物资快捷链接保留参数与锚点，借用、归还分流且不会重复重定向', () => {
  for (const [query, destination] of [
    [{ apply: 'uniform' }, '/asset-borrow'],
    [{ action: 'requests' }, '/asset-borrow'],
    [{ action: 'issue' }, '/asset-borrow'],
    [{ action: 'returns' }, '/asset-return'],
    [{ loanStatus: 'OVERDUE' }, '/asset-return'],
    [{ loanStatus: 'overdue' }, '/asset-return'],
    [{ loanStatus: 'ALL' }, '/asset-return'],
    [{ action: 'returns', loanStatus: 'OVERDUE', tags: ['a', 'b'] }, '/asset-return'],
  ]) {
    const result = navigation.legacyAssetRedirect('/assets', query, '#record');
    assert.deepEqual(plain(result), { path: destination, query, hash: '#record', replace: true });
    assert.equal(navigation.legacyAssetRedirect(destination, query, '#record'), null);
    assert.deepEqual(plain(navigation.legacyAssetRedirect('/assets/', query, '')),
      { path: destination, query, hash: '', replace: true });
  }
  for (const query of [{}, { action: 'stock' }, { action: 'consume' }]) {
    assert.equal(navigation.legacyAssetRedirect('/assets', query, ''), null);
  }
});

test('三个物资路由分别创建页面实例，参观者不能通过新页面或旧快捷链接进入借还', () => {
  let routes, guard, options;
  const session = { user: { role: 'member' } };
  const context = vm.createContext({
    ...navigation, session, hasToken: () => true, hasCapability: () => false,
    systemSettingsPages: [], legacySystemSettingsRedirect: () => null,
    teamManagementPages: [], teamManagementPath: '/team-management',
    visitorPaths: new Set(['/']), canViewScores: () => false, attendanceWorkspaceCapabilities: [],
    App: {}, AppShell: {}, AssetsView: {},
    defineComponent: (definition) => definition, h: (component, props) => ({ component, props }),
    createWebHistory: () => {}, createRouter: (config) => {
      options = config; routes = config.routes[2].children;
      return { beforeEach: (handler) => { guard = handler; } };
    }, createApp: () => ({ use() { return this; }, mount() {} }), refreshSession: async () => {},
  });
  const main = read('main.ts');
  const imports = ts.createSourceFile('main.ts', main, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const node of imports.statements.filter(ts.isImportDeclaration)) {
    if (node.importClause?.name && !(node.importClause.name.text in context)) context[node.importClause.name.text] = {};
  }
  vm.runInContext(script('main.ts'), context);
  const pages = routes.filter((record) => ['assets', 'asset-borrow', 'asset-return'].includes(record.name));
  assert.deepEqual(plain(pages.map((record) => record.component.setup()().props.page)), ['summary', 'borrow', 'return']);
  assert.equal(new Set(pages.map((record) => record.component)).size, 3);
  for (const record of pages) {
    const to = { ...record, path: '/' + record.path, query: {}, hash: '', meta: {} };
    assert.equal(guard(to), true);
    assert.deepEqual(plain(options.scrollBehavior(to, {}, null)), { top: 0 });
    session.user.role = 'observer';
    assert.deepEqual(plain(guard(to)), { name: 'dashboard' });
    session.user.role = 'member';
  }
  session.user.role = 'observer';
  assert.deepEqual(plain(guard({ path: '/assets', query: { apply: 'uniform' }, meta: {} })), { name: 'dashboard' });
});

function pageFixture(page, query = {}) {
  const route = vue.reactive({ query });
  const mounted = [], unmounted = [], calls = [], timers = new Map();
  let timerId = 0, failEndpoint = '';
  const scope = vue.effectScope();
  const permissions = {
    canProposeCategory: true, canReviewCategory: true, canManageCatalog: true,
    canManageStock: true, canViewMovements: true, canDirectIssue: true,
  };
  const context = vm.createContext({
    ...vue, ...navigation, Error, Date, Set, Map, Math, JSON, Object,
    defineProps: () => ({ page }), withDefaults: (props, defaults) => ({ ...defaults, ...props }),
    useRoute: () => route, isObserver: vue.ref(false), session: { user: { username: 'member' } },
    onMounted: (callback) => mounted.push(callback), onBeforeUnmount: (callback) => unmounted.push(callback),
    ApiError: class ApiError extends Error {},
    api: async (endpoint) => {
      calls.push(endpoint);
      if (endpoint === failEndpoint) throw new Error('模拟网络错误');
      return endpoint === '/assets/permissions' ? permissions : [];
    },
    window: {
      setTimeout: (callback) => { timers.set(++timerId, callback); return timerId; },
      clearTimeout: (id) => timers.delete(id), setInterval: () => ++timerId, clearInterval: () => {},
    },
  });
  scope.run(() => vm.runInContext(`${script('views/AssetsView.vue')}\nthis.subject = {
    load, applyRouteAction, loanStatus, showRequestForm, showLoanForm, showMaintenance,
    showBorrowHistory, showReturnHistory, error, loading, loadFailed, toggleDispatchProcessing,
  };`, context));
  return { ...context.subject, route, calls, timers,
    mount: async () => { for (const callback of mounted) await callback(); },
    fail: (endpoint) => { failEndpoint = endpoint; },
    unmount: () => { for (const callback of unmounted) callback(); scope.stop(); },
  };
}

for (const [page, endpoints] of [
  ['summary', ['/assets', '/assets/stock-movements?limit=80', '/assets/category-proposals', '/assets/archived-categories']],
  ['borrow', ['/assets', '/assets/loan-requests']],
  ['return', ['/assets/loans', '/assets/return-requests']],
]) {
  test(`${page} 只加载所属业务数据，重试清除加载错误`, async (t) => {
    const state = pageFixture(page); t.after(state.unmount);
    state.fail(endpoints[0]); await state.load();
    assert.equal(state.error.value, '模拟网络错误');
    assert.equal(state.loadFailed.value, true);
    state.fail(''); state.calls.length = 0; await state.load();
    assert.equal(state.error.value, ''); assert.equal(state.loading.value, false);
    assert.equal(state.loadFailed.value, false);
    assert.deepEqual(state.calls, ['/assets/permissions', ...endpoints]);
  });
}

test('当前借用页的快捷参数可打开申请或历史，切换页会撤销未生效出库', async (t) => {
  const state = pageFixture('borrow', { apply: 'uniform' }); t.after(state.unmount);
  await state.mount(); assert.equal(state.showRequestForm.value, true);
  state.route.query = { history: 'borrow' }; await vue.nextTick();
  assert.equal(state.showBorrowHistory.value, true);
  state.toggleDispatchProcessing({ id: 'request' }); assert.equal(state.timers.size, 1);
  const before = state.calls.length; state.unmount();
  assert.equal(state.timers.size, 0); assert.equal(state.calls.length, before);
});

test('归还页支持逾期筛选与历史入口，其他页不能触发归还历史或库存维护', async (t) => {
  const state = pageFixture('return', { loanStatus: 'OVERDUE', history: 'return', action: 'stock' });
  t.after(state.unmount); await state.mount();
  assert.equal(state.loanStatus.value, 'OVERDUE'); assert.equal(state.showReturnHistory.value, true);
  assert.equal(state.showMaintenance.value, false);
  state.route.query = {}; await vue.nextTick(); assert.equal(state.loanStatus.value, 'ALL');
  const summary = pageFixture('summary', { apply: 'uniform', history: 'return', action: 'stock' });
  t.after(summary.unmount); await summary.mount();
  assert.equal(summary.showMaintenance.value, true);
  assert.equal(summary.showRequestForm.value, false); assert.equal(summary.showReturnHistory.value, false);
});
