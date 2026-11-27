const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const source = readFileSync(path.join(__dirname, '../src/views/AssetsView.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AssetsView.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = new Set([
  'startProcessingClock', 'stopProcessingClockIfIdle', 'toggleNoteProcessing',
  'cancelCatalogDeletion', 'closeMaintenance', 'toggleCatalogDeletion', 'completeCatalogDeletion',
]);
const selected = ast.statements.filter((node) => ts.isFunctionDeclaration(node) && names.has(node.name?.text));
assert.equal(selected.length, names.size);
const code = ts.transpileModule(selected.map((node) => node.getText(ast)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup() {
  const timeouts = new Map();
  const calls = [];
  let nextId = 0;
  const categories = vue.ref([{ id: 'category-a', variants: [{ id: 'variant-a', totalQuantity: 1, availableQuantity: 1 }] }]);
  const categoryToArchiveId = vue.ref('category-a');
  const variantToArchiveId = vue.ref('variant-a');
  const pendingCatalogDeletion = vue.ref(null);
  const processingNotes = {};
  const context = vm.createContext({
    categories, categoryToArchiveId, variantToArchiveId, pendingCatalogDeletion,
    deletableVariants: vue.computed(() => categories.value[0].variants.map((item) => ({ ...item, categoryId: 'category-a' }))),
    processingNotes, pendingCategorySettings: vue.ref(null), processingDispatches: {}, processingReturn: vue.ref(null),
    processingClock: vue.ref(0), saving: vue.ref(false), error: vue.ref(''), notice: vue.ref(''),
    showMaintenance: vue.ref(true), Date: { now: () => 1000 }, Object, Math,
    window: {
      setTimeout(fn, ms) { const id = ++nextId; timeouts.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timeouts.delete(id); },
      setInterval() { return ++nextId; },
      clearInterval() {},
    },
    api: async (endpoint, options) => { calls.push({ endpoint, method: options.method }); return { message: '已删除' }; },
    load: async () => {}, completeVariantNote: async () => {},
  });
  vm.runInContext(`let processingClockId; ${code}\nthis.subject = {toggleCatalogDeletion, cancelCatalogDeletion, closeMaintenance, toggleNoteProcessing};`, context);
  return { ...context.subject, categories, categoryToArchiveId, variantToArchiveId, pendingCatalogDeletion, processingNotes, timeouts, calls, error: context.error };
}

test('库存不为零时拒绝启动删除；3 秒内撤销不调用接口', () => {
  const state = setup();
  state.toggleCatalogDeletion('category');
  assert.match(state.error.value, /库存清零/);
  assert.equal(state.timeouts.size, 0);
  state.categories.value[0].variants[0].totalQuantity = 0;
  state.categories.value[0].variants[0].availableQuantity = 0;
  state.toggleCatalogDeletion('category');
  assert.equal([...state.timeouts.values()][0].ms, 3000);
  assert.equal(state.calls.length, 0);
  state.toggleCatalogDeletion('category');
  assert.equal(state.timeouts.size, 0);
  assert.equal(state.calls.length, 0);
});

test('删除规格等待 3 秒才提交；切换选择或关闭窗口会撤销待删操作', async () => {
  const state = setup();
  state.categories.value[0].variants[0].totalQuantity = 0;
  state.categories.value[0].variants[0].availableQuantity = 0;
  state.toggleCatalogDeletion('variant');
  state.variantToArchiveId.value = 'other';
  state.cancelCatalogDeletion('variant');
  assert.equal(state.timeouts.size, 0);
  state.variantToArchiveId.value = 'variant-a';
  state.toggleCatalogDeletion('variant');
  state.closeMaintenance();
  assert.equal(state.timeouts.size, 0);
  state.toggleCatalogDeletion('variant');
  const [{ fn, ms }] = state.timeouts.values();
  assert.equal(ms, 3000);
  assert.equal(state.calls.length, 0);
  fn();
  await new Promise(setImmediate);
  assert.deepEqual(state.calls, [{ endpoint: '/assets/variants/variant-a', method: 'DELETE' }]);
  assert.equal(state.pendingCatalogDeletion.value, null);
});

test('共享备注删除与处理都等待 3 秒，期间可撤销', () => {
  const state = setup();
  state.toggleNoteProcessing({ id: 'note-a' }, 'delete');
  assert.equal([...state.timeouts.values()][0].ms, 3000);
  state.toggleNoteProcessing({ id: 'note-a' }, 'delete');
  assert.equal(state.timeouts.size, 0);
  state.toggleNoteProcessing({ id: 'note-a' }, 'resolve');
  assert.equal([...state.timeouts.values()][0].ms, 3000);
  state.toggleNoteProcessing({ id: 'note-a' }, 'resolve');
  assert.equal(state.timeouts.size, 0);
});
