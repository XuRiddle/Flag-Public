const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const source = readFileSync(path.join(__dirname, '../src/components/AssetRenameControl.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AssetRenameControl.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const script = ts.transpileModule(ast.statements.filter(node => !ts.isImportDeclaration(node))
  .map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function fixture(extra = {}) {
  const props = vue.reactive({ kind: 'category', id: 'category-id', name: '原名称', disabled: false, ...extra });
  const calls = [], events = [], unmounted = [], scope = vue.effectScope();
  const context = vm.createContext({
    ...vue, Error, JSON, defineProps: () => props, defineEmits: () => (...event) => events.push(event),
    onBeforeUnmount: callback => unmounted.push(callback),
    api: (endpoint, options) => new Promise((resolve, reject) => calls.push({ endpoint, options, resolve, reject })),
  });
  scope.run(() => vm.runInContext(`${script}\nthis.subject = { open, cancel, save, draft, editing, saving, error };`, context));
  return { ...context.subject, props, calls, events, stop: () => { unmounted.forEach(callback => callback()); scope.stop(); } };
}

for (const kind of ['category', 'variant']) {
  test(`${kind} 重命名提交原名称校验，去除首尾空格且只更新名称`, async t => {
    const state = fixture({ kind }); t.after(state.stop);
    await state.open(); state.draft.value = ' 新名称 ';
    const pending = state.save();
    assert.equal(state.calls[0].endpoint, kind === 'category' ? '/assets/categories/category-id/name' : '/assets/variants/category-id');
    assert.deepEqual(JSON.parse(state.calls[0].options.body), kind === 'category'
      ? { name: '新名称', expectedName: '原名称' } : { label: '新名称', expectedLabel: '原名称' });
    await state.save(); assert.equal(state.calls.length, 1);
    state.calls[0].resolve({ message: '已更新' }); await pending;
    assert.equal(state.editing.value, false); assert.equal(state.saving.value, false);
    assert.deepEqual(state.events, [['saved', '已更新']]);
  });
}

test('空白、未改名、超长、取消和禁用状态均不提交', async t => {
  const state = fixture(); t.after(state.stop);
  await state.open();
  for (const draft of [' ', '原名称', ' 原名称 ', '名'.repeat(81)]) {
    state.draft.value = draft; await state.save();
  }
  state.draft.value = '新名称'; state.props.disabled = true; await state.save();
  state.props.disabled = false; await state.cancel(); await state.save();
  assert.equal(state.calls.length, 0);
  state.props.disabled = true; await state.open(); assert.equal(state.editing.value, false);
});

test('名称冲突显示错误并保留输入，重试仍使用编辑开始时的原名称', async t => {
  const state = fixture(); t.after(state.stop);
  await state.open(); state.draft.value = '重复名称';
  const failed = state.save(); state.calls[0].reject(new Error('名称已经存在')); await failed;
  assert.equal(state.error.value, '名称已经存在'); assert.equal(state.editing.value, true);
  assert.equal(state.draft.value, '重复名称'); assert.equal(state.events.length, 0);
  state.props.name = '他人已更新名称'; state.draft.value = '调整后的名称';
  const retry = state.save();
  assert.equal(JSON.parse(state.calls[1].options.body).expectedName, '原名称');
  state.calls[1].resolve({ message: '已更新' }); await retry;
});

test('切换物资和离开页面后，旧保存结果不污染当前名称与提示', async t => {
  for (const leave of ['switch', 'unmount']) {
    const state = fixture(); t.after(state.stop);
    await state.open(); state.draft.value = '旧上下文改名'; const pending = state.save();
    if (leave === 'switch') { state.props.id = 'another-category'; state.props.name = '另一物资'; await vue.nextTick(); }
    else state.stop();
    state.calls[0].resolve({ message: '旧物资已更新' }); await pending;
    assert.equal(state.events.length, 0);
    if (leave === 'switch') { await state.open(); assert.equal(state.draft.value, '另一物资'); }
  }
});
