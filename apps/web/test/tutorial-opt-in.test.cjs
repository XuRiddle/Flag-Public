const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const source = readFileSync(path.join(__dirname, '../src/components/TutorialOverlay.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('TutorialOverlay.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const script = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node))
  .map((node) => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

async function flush() { await vue.nextTick(); await new Promise(setImmediate); }

function fixture({ mustChangePassword = false, finished = false, navigationStep = false, deferPreparation = false, deferNavigation = false, tutorialSteps } = {}) {
  const modules = ['BASICS', 'SELF_SERVICE'].map((code) => ({ code, version: 1, title: code,
    status: finished ? 'COMPLETED' : null }));
  // Also cover an older API still requesting auto-start during a staged release.
  const response = { modules, pendingModules: finished ? [] : modules, shouldAutoStart: true };
  const session = vue.reactive({ user: { mustChangePassword } });
  const calls = [], routes = [], mounted = [], unmounted = [], intervals = new Map(), rootClasses = new Set(), navigationEvents = [];
  const route = vue.reactive({ path: '/' }), scope = vue.effectScope();
  const preparationWaits = [], navigationWaits = [], targetListeners = [];
  const target = { classList: { add() {}, remove() {} }, scrollIntoView() {}, addEventListener: (name) => targetListeners.push(name), removeEventListener() {},
    getBoundingClientRect: () => ({ top: 100, left: 250, right: 390, bottom: 150, width: 140, height: 50 }) };
  const context = vm.createContext({
    ...vue, Error, JSON, session, refreshSession: async () => {},
    useRoute: () => route, useRouter: () => ({ push: async (next) => { routes.push(next); if (deferNavigation) await new Promise(resolve=>navigationWaits.push(resolve)); route.path = next; } }),
    onMounted: (callback) => mounted.push(callback), onBeforeUnmount: (callback) => unmounted.push(callback), defineExpose: () => {},
    defineEmits: () => (_event, visible) => navigationEvents.push(visible),
    tutorialSteps: tutorialSteps ?? ((codes) => codes.map((moduleCode, index) => ({ moduleCode, route: index ? '/account' : '/', selector: navigationStep && index ? '[data-tutorial="nav-inbox"]' : '.target', title: moduleCode }))),
    api: async (endpoint, options) => { calls.push({ endpoint, options }); return endpoint === '/tutorial/context' ? response : { finished: 1 }; },
    document: { querySelectorAll: () => [target], documentElement: { classList: {
      add: (name) => rootClasses.add(name), remove: (name) => rootClasses.delete(name),
    } } },
    window: { innerWidth: 1366, innerHeight: 900, addEventListener() {}, removeEventListener() {},
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), setTimeout: (callback, delay) => { if (deferPreparation && delay === 180) preparationWaits.push(callback); else callback(); return 1; },
      setInterval: (callback) => { intervals.set(1, callback); return 1; }, clearInterval: (id) => intervals.delete(id) },
  });
  scope.run(() => vm.runInContext(`${script}\nthis.subject = { active, steps, index, startManual, advance, skipTutorial, loadContext };`, context));
  return { ...context.subject, calls, routes, response, session, rootClasses, intervals, navigationEvents, preparationWaits, navigationWaits, targetListeners,
    mount: () => mounted.forEach((callback) => callback()),
    stop: () => { unmounted.forEach((callback) => callback()); scope.stop(); } };
}

test('新账号首次进入、定时检查、路由权限刷新及改密结束均不自动启动教程', async (t) => {
  const state = fixture(); t.after(state.stop);
  state.mount(); await flush();
  await state.loadContext();
  state.intervals.get(1)(); await flush();
  state.session.user.mustChangePassword = true; await flush();
  state.session.user.mustChangePassword = false; await flush();
  assert.ok(state.calls.filter((call) => call.endpoint === '/tutorial/context').length >= 4);
  assert.equal(state.active.value, false);
  assert.equal(state.rootClasses.has('tutorial-running'), false);
  assert.deepEqual(state.routes, []);
  assert.ok(state.calls.every((call) => !call.options));
});

test('手动教程进入导航步骤前请求展开侧栏，退出时释放导航覆盖状态', async (t) => {
  const state=fixture({navigationStep:true});t.after(state.stop);state.mount();await flush();
  await state.startManual();assert.equal(state.navigationEvents.at(-1),false);
  await state.advance();assert.equal(state.navigationEvents.at(-1),true);
  await state.skipTutorial();assert.equal(state.navigationEvents.at(-1),false);assert.equal(state.active.value,false);
});

test('教程目标等待滚动动画时提前跳过，旧准备过程不会再绑定已清除的目标', async (t) => {
  const state=fixture({deferPreparation:true});t.after(state.stop);
  const opening=state.startManual();await flush();assert.equal(state.preparationWaits.length,1);
  await state.skipTutorial();state.preparationWaits[0]();await opening;
  assert.equal(state.active.value,false);assert.deepEqual(state.targetListeners,[]);assert.equal(state.rootClasses.has('tutorial-running'),false);
});
test('教程等待定位期间卸载，迟到的准备响应不重新绑定目标或恢复滚动遮罩', async () => {
  const state=fixture({deferPreparation:true});const opening=state.startManual();await flush();assert.equal(state.preparationWaits.length,1);
  state.stop();state.preparationWaits[0]();await opening;
  assert.deepEqual(state.targetListeners,[]);assert.equal(state.active.value,false);assert.equal(state.rootClasses.has('tutorial-running'),false);
});

test('教程等待跨页导航时跳过，迟到的页面响应不能重新展开导航抽屉', async (t) => {
  const state=fixture({navigationStep:true,deferNavigation:true});t.after(state.stop);await state.startManual();
  const advancing=state.advance();await flush();assert.equal(state.navigationWaits.length,1);
  await state.skipTutorial();state.navigationWaits[0]();await advancing;
  assert.equal(state.active.value,false);assert.equal(state.navigationEvents.at(-1),false);assert.ok(state.navigationEvents.every(visible=>!visible));
});

test('点击手动入口正常开始、下一步与完成，并且完成后不被待办重新自动拉起', async (t) => {
  const state = fixture(); t.after(state.stop);
  state.mount(); await flush(); await state.startManual();
  assert.equal(state.active.value, true);
  assert.equal(state.rootClasses.has('tutorial-running'), true);
  assert.deepEqual(state.steps.value.map((step) => step.moduleCode), ['BASICS', 'SELF_SERVICE']);
  await state.advance();
  assert.equal(state.index.value, 1); assert.deepEqual(state.routes, ['/account']);
  await state.advance();
  assert.equal(state.active.value, false); assert.equal(state.rootClasses.has('tutorial-running'), false);
  assert.deepEqual(state.calls.filter((call) => call.endpoint === '/tutorial/complete')
    .map((call) => JSON.parse(call.options.body).moduleCodes), [['BASICS'], ['SELF_SERVICE']]);
});

test('基础教程回到用户手册高亮重播按钮，再次触发启动不会重置当前步骤', async (t) => {
  const catalog = {};
  const source = readFileSync(path.join(__dirname, '../src/tutorial-catalog.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: catalog });
  const state = fixture({ tutorialSteps: catalog.tutorialSteps }); t.after(state.stop);
  await state.startManual();
  const replayIndex = state.steps.value.findIndex((step) => step.selector === '[data-tutorial="tutorial-restart"]');
  assert.ok(replayIndex > 0);
  for (let i = 0; i < replayIndex; i++) await state.advance();
  assert.equal(state.routes.at(-1), '/manual');
  const calls = state.calls.length;
  await state.startManual();
  assert.equal(state.calls.length, calls);
  assert.equal(state.index.value, replayIndex);
  await state.advance();
  assert.equal(state.routes.at(-1), '/account');
});

test('已完成的账号仍可重播，跳过保存进度后再次点击入口从头开始', async (t) => {
  const state = fixture({ finished: true }); t.after(state.stop);
  state.mount(); await flush(); assert.equal(state.active.value, false);
  await state.startManual(); assert.equal(state.steps.value.length, 2);
  await state.skipTutorial(); assert.equal(state.active.value, false);
  const skipped = state.calls.find((call) => call.endpoint === '/tutorial/skip');
  assert.deepEqual(JSON.parse(skipped.options.body).moduleCodes, ['BASICS', 'SELF_SERVICE']);
  await state.startManual();
  assert.equal(state.active.value, true); assert.equal(state.index.value, 0);
});
