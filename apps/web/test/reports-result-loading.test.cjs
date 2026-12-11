const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const component = readFileSync(path.join(__dirname, '../src/views/ReportsView.vue'), 'utf8');
const script = component.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
const code = ts.transpileModule(script + '\nthis.state={loadResults,selectedSemesterId,results,policy,loading,error};', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture(api) {
  const scope = vue.effectScope();
  const sandbox = vm.createContext({
    ...vue, Error, AbortController, api,
    watch: () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    session: { user: { role: 'admin', globalCapabilities: ['report.export'] } },
  });
  scope.run(() => vm.runInContext(code, sandbox));
  return { ...sandbox.state, stop: () => scope.stop() };
}

test('切换学期时清除旧结果和规则，读取失败后不显示另一学期规则', async (t) => {
  const view = fixture(async (url) => {
    if (url === '/semesters/a/results') return { semester: { id: 'a' } };
    if (url === '/scoring/config/a') return { config: { baseScore: 100 } };
    throw new Error('新学期读取失败');
  });
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  await view.loadResults();
  assert.equal(view.policy.value.baseScore, 100);
  view.selectedSemesterId.value = 'b';
  const loading = view.loadResults();
  assert.equal(view.results.value, null);
  assert.equal(view.policy.value, null);
  await loading;
  assert.equal(view.results.value, null);
  assert.equal(view.policy.value, null);
  assert.equal(view.error.value, '新学期读取失败');
});

test('旧学期的迟到错误不会清除当前已加载的结果或新请求加载状态', async (t) => {
  const pending = new Map();
  const view = fixture((url) => new Promise((resolve, reject) => pending.set(url, { resolve, reject })));
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  const old = view.loadResults();
  view.selectedSemesterId.value = 'b';
  const next = view.loadResults();
  pending.get('/semesters/a/results').reject(new Error('旧请求失败'));
  pending.get('/scoring/config/a').resolve({ config: { baseScore: 100 } });
  await old;
  assert.equal(view.loading.value, true);
  assert.equal(view.error.value, '');
  pending.get('/semesters/b/results').resolve({ semester: { id: 'b' } });
  pending.get('/scoring/config/b').resolve({ config: { baseScore: 120 } });
  await next;
  assert.equal(view.results.value.semester.id, 'b');
  assert.equal(view.policy.value.baseScore, 120);
});