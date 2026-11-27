const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '../src/views/AssetsView.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AssetsView.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = new Set([
  'startProcessingClock', 'stopProcessingClockIfIdle', 'dispatchSeconds',
  'toggleDispatchProcessing', 'dispatchLoanRequest',
]);
const selected = ast.statements.filter((node) => ts.isFunctionDeclaration(node) && names.has(node.name?.text));
assert.equal(selected.length, names.size);
const code = ts.transpileModule(selected.map((node) => node.getText(ast)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup() {
  let now = 1000;
  let nextId = 0;
  const timeouts = new Map();
  const calls = [];
  const processingDispatches = {};
  const context = vm.createContext({
    processingDispatches, processingNotes: {}, pendingCatalogDeletion: { value: null },
    pendingCategorySettings: { value: null }, processingReturn: { value: null },
    processingClock: { value: now }, notice: { value: '' }, error: { value: '' },
    Date: { now: () => now }, Math, Object,
    window: {
      setTimeout(fn, ms) { const id = ++nextId; timeouts.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timeouts.delete(id); },
      setInterval() { return ++nextId; }, clearInterval() {},
    },
    api: async (endpoint, options) => { calls.push({ endpoint, method: options.method }); return { message: '已出库' }; },
    load: async () => {},
  });
  vm.runInContext(`let processingClockId; ${code}\nthis.subject = { toggleDispatchProcessing, dispatchSeconds };`, context);
  return { ...context.subject, timeouts, calls, setNow(value) { now = value; context.processingClock.value = value; } };
}

test('礼服出库等待 3 秒，期间撤销不请求 API', async () => {
  const state = setup();
  const request = { id: 'request-a' };
  state.toggleDispatchProcessing(request);
  assert.equal([...state.timeouts.values()][0].ms, 3000);
  assert.equal(state.dispatchSeconds(request.id), 3);
  state.toggleDispatchProcessing(request);
  assert.equal(state.timeouts.size, 0);
  assert.equal(state.calls.length, 0);

  state.toggleDispatchProcessing(request);
  state.setNow(4000);
  assert.equal(state.dispatchSeconds(request.id), 1);
  const [{ fn }] = state.timeouts.values();
  fn();
  await new Promise(setImmediate);
  assert.deepEqual(state.calls, [{ endpoint: '/assets/loan-requests/request-a/dispatch', method: 'PATCH' }]);
});
