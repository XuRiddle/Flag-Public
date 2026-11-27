const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function script(filename) {
  const source = readFileSync(path.join(__dirname, '../src', filename), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node))
    .map((node) => node.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
async function flush() { await vue.nextTick(); await new Promise(setImmediate); }

function fixture(extra = {}) {
  const props = vue.reactive({ categoryId: 'category', variantId: 'variant', label: '175/96', ready: true, disabled: false, ...extra });
  const calls = [], events = [], unmounted = [], scope = vue.effectScope();
  const context = vm.createContext({
    ...vue, Error, JSON, defineProps: () => props,
    defineEmits: () => (...event) => events.push(event), onBeforeUnmount: (callback) => unmounted.push(callback),
    api: (endpoint, options) => new Promise((resolve, reject) => calls.push({ endpoint, options, resolve, reject })),
  });
  scope.run(() => vm.runInContext(`${script('components/AssetVariantBorrowStatus.vue')}\nthis.subject = {
    save, draft, savedStatus, saving, error, categoryBlocksResume,
  };`, context));
  return { ...context.subject, props, calls, events, stop: () => { unmounted.forEach((callback) => callback()); scope.stop(); } };
}

for (const [initial, selected, action] of [
  [undefined, 'PAUSED', 'PAUSE'],
  [{ mode: 'PAUSED', resumeMode: 'RESTRICTED' }, 'ENABLED', 'RESUME'],
]) {
  test(`${action} 只提交当前规格，通过预览版本保存且不重写范围与个人例外`, async (t) => {
    const state = fixture({ policy: initial }); t.after(state.stop);
    state.draft.value = selected;
    const pending = state.save();
    const input = { action, targets: [{ categoryId: 'category', variantId: 'variant' }] };
    assert.equal(state.calls[0].endpoint, '/assets/borrow-policies/batch/preview');
    assert.deepEqual(JSON.parse(state.calls[0].options.body), input);
    state.calls[0].resolve({ revision: 'revision-one', changedPolicyCount: 1 }); await flush();
    assert.equal(state.calls[1].endpoint, '/assets/borrow-policies/batch');
    assert.deepEqual(JSON.parse(state.calls[1].options.body), { ...input, expectedRevision: 'revision-one' });
    state.calls[1].resolve({ changedCount: 1 }); await pending;
    assert.equal(state.events[0][0], 'saved'); assert.equal(state.saving.value, false);
  });
}

test('未加载、父页面忙、状态未变和类别级暂停不能触发保存', async (t) => {
  for (const extra of [{ ready: false }, { disabled: true }, {}]) {
    const state = fixture(extra); t.after(state.stop);
    if (!state.props.ready || state.props.disabled) state.draft.value = 'PAUSED';
    await state.save(); assert.equal(state.calls.length, 0);
  }
  for (const policy of [undefined, { mode: 'PAUSED', resumeMode: 'INHERIT' }]) {
    const state = fixture({ policy, categoryPolicy: { mode: 'PAUSED', resumeMode: 'OPEN' } }); t.after(state.stop);
    assert.equal(state.savedStatus.value, 'PAUSED'); assert.equal(state.categoryBlocksResume.value, true);
    state.draft.value = 'ENABLED'; await state.save(); assert.equal(state.calls.length, 0);
  }
  const override = fixture({ policy: { mode: 'PAUSED', resumeMode: 'RESTRICTED' }, categoryPolicy: { mode: 'PAUSED', resumeMode: 'OPEN' } });
  t.after(override.stop); assert.equal(override.categoryBlocksResume.value, false);
});

test('预览或保存失败显示错误，重试重新预览且不会复用旧版本', async (t) => {
  const state = fixture(); t.after(state.stop); state.draft.value = 'PAUSED';
  const failedPreview = state.save(); state.calls[0].reject(new Error('预览失败')); await failedPreview;
  assert.equal(state.calls.length, 1); assert.equal(state.error.value, '预览失败');
  const failedSave = state.save(); state.calls[1].resolve({ revision: 'old', changedPolicyCount: 1 }); await flush();
  state.calls[2].reject(new Error('借用规则已变化')); await failedSave;
  assert.equal(state.error.value, '借用规则已变化'); assert.ok(!state.events.some((event) => event[0] === 'saved'));
  const retry = state.save(); state.calls[3].resolve({ revision: 'new', changedPolicyCount: 1 }); await flush();
  assert.equal(JSON.parse(state.calls[4].options.body).expectedRevision, 'new');
  state.calls[4].resolve({ changedCount: 1 }); await retry;
  assert.equal(state.error.value, ''); assert.ok(state.events.some((event) => event[0] === 'saved'));
});

test('预览期间重复保存只有一次请求；关闭明细或换规格后旧预览不能写入', async (t) => {
  const state = fixture(); t.after(state.stop); state.draft.value = 'PAUSED';
  const pending = state.save(); await state.save(); assert.equal(state.calls.length, 1);
  state.props.variantId = 'other'; await flush();
  state.calls[0].resolve({ revision: 'stale', changedPolicyCount: 1 }); await pending;
  assert.equal(state.calls.length, 1); assert.equal(state.events.length, 0);
  const closed = fixture(); t.after(closed.stop); closed.draft.value = 'PAUSED';
  const beforeClose = closed.save(); closed.stop();
  closed.calls[0].resolve({ revision: 'closed', changedPolicyCount: 1 }); await beforeClose;
  assert.equal(closed.calls.length, 1); assert.equal(closed.events.length, 0);
});

test('已提交的保存在父页面刷新期间完成仍通知更新，关闭后的响应不更新页面', async (t) => {
  for (const close of [false, true]) {
    const state = fixture(); t.after(state.stop); state.draft.value = 'PAUSED';
    const pending = state.save();
    state.calls[0].resolve({ revision: 'current', changedPolicyCount: 1 }); await flush();
    state.props.disabled = true; state.props.ready = false;
    if (close) state.stop();
    state.calls[1].resolve({ changedCount: 1 }); await pending;
    assert.equal(state.events.some((event) => event[0] === 'saved'), !close);
  }
});

test('规则已由其他人设置到目标状态时只刷新，普通数据刷新保留未保存选择', async (t) => {
  const state = fixture({ policy: { mode: 'RESTRICTED', resumeMode: 'RESTRICTED' } }); t.after(state.stop);
  state.draft.value = 'PAUSED';
  state.props.ready = false; state.props.policy = { mode: 'RESTRICTED', resumeMode: 'RESTRICTED' };
  await flush(); state.props.ready = true; assert.equal(state.draft.value, 'PAUSED');
  const pending = state.save(); state.calls[0].resolve({ revision: 'current', changedPolicyCount: 0 }); await pending;
  assert.equal(state.calls.length, 1); assert.equal(state.events[0][0], 'saved');
});

function drawerFixture() {
  const calls = [], unmounted = [], scope = vue.effectScope();
  const context = vm.createContext({
    ...vue, Error, Date, JSON, Object, Set, Map, Math,
    defineProps: () => ({ page: 'summary' }), withDefaults: (props, defaults) => ({ ...defaults, ...props }),
    assetPages: [{ page: 'summary' }], useRoute: () => ({ query: {} }), isObserver: vue.ref(false), session: { user: {} },
    onMounted: () => {}, onBeforeUnmount: (callback) => unmounted.push(callback),
    window: { clearTimeout: () => {}, clearInterval: () => {} }, ApiError: class ApiError extends Error {},
    api: (endpoint) => new Promise((resolve, reject) => calls.push({ endpoint, resolve, reject })),
  });
  scope.run(() => vm.runInContext(`${script('views/AssetsView.vue')}\nthis.subject = {
    categories, permissions, selectedCategoryId, inlineBorrowPolicies, inlineBorrowPoliciesReady,
    inlineBorrowPoliciesError, inlineBorrowPoliciesLoading, loadInlineBorrowPolicies, handleVariantBorrowStatusSaved, previewNotice,
  };`, context));
  const state = context.subject;
  state.categories.value = ['a', 'b', 'consumable'].map((id) => ({ id, trackingMode: id === 'consumable' ? 'CONSUMABLE' : 'SIZE_QUANTITY', variants: [] }));
  state.permissions.value.canManageBorrowPolicy = true;
  return { ...state, calls, context, stop: () => { unmounted.forEach((callback) => callback()); scope.stop(); } };
}

test('连续规格保存的刷新按顺序完成，第二次保存后重新读取全部明细', async (t) => {
  const state = drawerFixture(); t.after(state.stop);
  state.context.refreshCalls = [];
  vm.runInContext('load = () => new Promise((resolve) => refreshCalls.push(resolve));', state.context);
  state.handleVariantBorrowStatusSaved('规格 A 已暂停');
  state.handleVariantBorrowStatusSaved('规格 B 已启用');
  assert.equal(state.context.refreshCalls.length, 1);
  state.context.refreshCalls[0](); await flush();
  assert.equal(state.context.refreshCalls.length, 2);
  state.context.refreshCalls[1](); await flush();
  assert.equal(state.previewNotice.value, '规格 B 已启用');
  state.handleVariantBorrowStatusSaved('规格 C 已暂停');
  assert.equal(state.context.refreshCalls.length, 3);
  state.context.refreshCalls[2](); await flush();
});

test('明细只共享一次规则读取，切换类别或关闭后忽略旧响应，不给消耗品读取借用规则', async (t) => {
  const state = drawerFixture(); t.after(state.stop);
  state.selectedCategoryId.value = 'a'; await flush(); assert.equal(state.calls.length, 1);
  state.selectedCategoryId.value = 'b'; await flush();
  state.calls[0].resolve({ policies: [{ categoryId: 'a', variantId: null, mode: 'PAUSED' }] }); await flush();
  assert.equal(state.inlineBorrowPoliciesReady.value, false);
  state.calls[1].resolve({ policies: [{ categoryId: 'b', variantId: null, mode: 'OPEN' }] }); await flush();
  assert.equal(state.inlineBorrowPoliciesReady.value, true);
  assert.equal(state.inlineBorrowPolicies.value[0].categoryId, 'b');
  state.selectedCategoryId.value = 'a'; await flush();
  state.selectedCategoryId.value = null; await flush();
  state.calls[2].resolve({ policies: [] }); await flush(); assert.equal(state.inlineBorrowPoliciesReady.value, false);
  state.selectedCategoryId.value = 'consumable'; await flush(); assert.equal(state.calls.length, 3);
});

test('规则读取失败保留明细并禁止保存，重试成功后恢复；无权限不请求规则', async (t) => {
  const state = drawerFixture(); t.after(state.stop);
  state.selectedCategoryId.value = 'a'; await flush(); state.calls[0].reject(new Error('读取失败')); await flush();
  assert.equal(state.inlineBorrowPoliciesError.value, '读取失败'); assert.equal(state.inlineBorrowPoliciesReady.value, false);
  const retry = state.loadInlineBorrowPolicies(); state.calls[1].resolve({ policies: [] }); await retry;
  assert.equal(state.inlineBorrowPoliciesError.value, ''); assert.equal(state.inlineBorrowPoliciesReady.value, true);
  state.permissions.value.canManageBorrowPolicy = false;
  state.selectedCategoryId.value = 'b'; await flush();
  assert.equal(state.calls.length, 2); assert.equal(state.inlineBorrowPoliciesReady.value, false);
});
