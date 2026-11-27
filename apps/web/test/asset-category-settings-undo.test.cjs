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
  'startProcessingClock', 'stopProcessingClockIfIdle', 'categorySettingsChanged',
  'categorySettingsSeconds', 'cancelPendingCategorySettings', 'toggleCategorySettings',
  'completeCategorySettings', 'closeCategoryPreview',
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
  const category = {
    id: 'category-a', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
    fitEnabled: false, overviewGroup: null,
  };
  const pendingCategorySettings = vue.ref(null);
  const selectedCategoryId = vue.ref(category.id);
  const categorySettingsForm = vue.reactive({
    trackingMode: 'CONSUMABLE', allowPartialReturn: false, fitEnabled: true, overviewGroup: '',
  });
  const context = vm.createContext({
    pendingCategorySettings, selectedCategoryId, categorySettingsForm,
    selectedCategory: vue.computed(() => selectedCategoryId.value ? category : null),
    categorySettingsOpen: vue.ref(true), previewError: vue.ref(''), previewNotice: vue.ref(''),
    processingNotes: {}, pendingCatalogDeletion: vue.ref(null), processingDispatches: {},
    processingReturn: vue.ref(null), processingClock: vue.ref(1000), saving: vue.ref(false),
    Date: { now: () => 1000 }, Object, Math, JSON,
    window: {
      setTimeout(fn, ms) { const id = ++nextId; timeouts.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timeouts.delete(id); },
      setInterval() { return ++nextId; },
      clearInterval() {},
    },
    api: async (endpoint, options) => {
      calls.push({ endpoint, method: options.method, payload: JSON.parse(options.body) });
      return { message: '物资管理类型已更新' };
    },
    load: async () => {},
  });
  vm.runInContext(`let processingClockId; ${code}\nthis.subject = { toggleCategorySettings, categorySettingsSeconds, closeCategoryPreview };`, context);
  return { ...context.subject, timeouts, calls, pendingCategorySettings, selectedCategoryId, previewNotice: context.previewNotice };
}

test('修改管理类型等待 5 秒提交，期间可撤销', async () => {
  const state = setup();
  state.toggleCategorySettings();
  assert.equal([...state.timeouts.values()][0].ms, 5000);
  assert.equal(state.categorySettingsSeconds(), 5);
  assert.equal(state.calls.length, 0);
  state.toggleCategorySettings();
  assert.equal(state.timeouts.size, 0);
  assert.equal(state.calls.length, 0);
  assert.match(state.previewNotice.value, /已撤销/);

  state.toggleCategorySettings();
  const [{ fn }] = state.timeouts.values();
  fn();
  await new Promise(setImmediate);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].endpoint, '/assets/categories/category-a');
  assert.deepEqual(state.calls[0].payload, {
    trackingMode: 'CONSUMABLE', allowPartialReturn: false,
    fitEnabled: true, overviewGroup: null,
  });
});

test('关闭库存详情会撤销尚未提交的管理类型修改', () => {
  const state = setup();
  state.toggleCategorySettings();
  state.closeCategoryPreview();
  assert.equal(state.timeouts.size, 0);
  assert.equal(state.pendingCategorySettings.value, null);
  assert.equal(state.selectedCategoryId.value, null);
  assert.equal(state.calls.length, 0);
});
