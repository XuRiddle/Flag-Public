const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const preview = { revision: 'a'.repeat(64), leaveCount: 3, cancellationCount: 1, retainedCount: 0, semesters: [{ id: 'term-a', name: '测试学期', leaveCount: 3, retainedCount: 0 }] };
function component(respond) {
  const source = readFileSync(path.join(__dirname, '../src/components/LeaveHistoryCleanup.vue'), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('cleanup.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const props = vue.reactive({ semesters: [{ id: 'term-a', name: '测试学期', status: 'CLOSED' }, { id: 'term-b', name: '另一学期', status: 'CLOSED' }], selectedSemesterId: 'term-a' });
  const calls = [], downloads = [];
  const context = vm.createContext({
    computed: vue.computed, ref: vue.ref, watch: vue.watch, defineProps: () => props,
    URLSearchParams, Blob, Error, URL: { createObjectURL: () => 'blob:backup', revokeObjectURL: () => {} },
    document: { createElement: () => ({ click() { downloads.push(this.download); } }) },
    window: { setTimeout: (fn) => fn() },
    api: async (endpoint, options) => {
      calls.push({ endpoint, body: options?.body ? JSON.parse(options.body) : null });
      if (respond) return respond(endpoint, options);
      if (endpoint.includes('/preview')) return preview;
      if (endpoint.endsWith('/export')) return { exportId: 'receipt-a', exportedAt: '2026-09-14T00:00:00Z', preview, tables: {} };
      return { message: '清理完成' };
    },
  });
  vm.runInContext(`${code}\nthis.subject={scope,preview,exportId,backupSaved,confirmation,canDelete,error,message,loadPreview,downloadBackup,purge};`, context);
  return { ...context.subject, props, calls, downloads };
}

test('清理必须先预览和下载备份，再确认已保存并填写完整文字，成功后不能重复提交', async () => {
  const state = component();
  await state.purge();
  assert.equal(state.calls.length, 0);
  await state.loadPreview();
  state.backupSaved.value = true;
  state.confirmation.value = '删除已封账请假历史';
  await state.purge();
  assert.equal(state.calls.filter((call) => call.endpoint.endsWith('/purge')).length, 0);
  await state.downloadBackup();
  assert.equal(state.downloads.length, 1);
  assert.equal(state.backupSaved.value, false);
  state.confirmation.value = '删除已封账请假历史';
  await state.purge();
  assert.equal(state.calls.filter((call) => call.endpoint.endsWith('/purge')).length, 0);
  state.backupSaved.value = true;
  state.confirmation.value = '删除';
  await state.purge();
  assert.equal(state.calls.filter((call) => call.endpoint.endsWith('/purge')).length, 0);
  state.confirmation.value = '删除已封账请假历史';
  await state.purge();
  await state.purge();
  const deletions = state.calls.filter((call) => call.endpoint.endsWith('/purge'));
  assert.equal(deletions.length, 1);
  assert.equal(deletions[0].body.semesterId, 'term-a');
  assert.equal(deletions[0].body.exportId, 'receipt-a');
  assert.equal(state.preview.value, null);
});

test('切换清理范围或学期后不能沿用之前的备份和删除确认', async () => {
  for (const change of [(state) => { state.scope.value = 'all_closed'; }, (state) => { state.props.selectedSemesterId = 'term-b'; }]) {
    const state = component();
    await state.loadPreview();
    await state.downloadBackup();
    state.backupSaved.value = true;
    state.confirmation.value = '删除已封账请假历史';
    change(state);
    await vue.nextTick();
    await state.purge();
    assert.equal(state.exportId.value, '');
    assert.equal(state.preview.value, null);
    assert.equal(state.calls.filter((call) => call.endpoint.endsWith('/purge')).length, 0);
  }
});

test('过期预览响应不会覆盖新范围，备份失败不会启用删除', async () => {
  let complete;
  const state = component(() => new Promise((resolve) => { complete = resolve; }));
  const pending = state.loadPreview();
  state.scope.value = 'all_closed';
  await vue.nextTick();
  complete(preview);
  await pending;
  assert.equal(state.preview.value, null);
  const failed = component(async (endpoint) => {
    if (endpoint.includes('/preview')) return preview;
    throw new Error('备份连接失败');
  });
  await failed.loadPreview();
  await failed.downloadBackup();
  assert.equal(failed.error.value, '备份连接失败');
  assert.equal(failed.exportId.value, '');
  assert.equal(failed.downloads.length, 0);
});
