const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the real Vue handlers with the two distinct prompt outcomes:
// Cancel (null), and OK with no optional review text ('').
const handlers = [
  ['LeavesView.vue', 'review', { id: 'leave' }, '/leaves/leave/review'],
  ['LeavesView.vue', 'reviewCancellation', { cancellationRequestId: 'cancel' }, '/leaves/cancellation-requests/cancel/review'],
  ['AssetsView.vue', 'reviewCategoryProposal', { id: 'proposal', name: '新类别' }, '/assets/category-proposals/proposal/review'],
];
function handler(file, name, answer) {
  const source = readFileSync(path.join(__dirname, '../src/views', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, `Missing handler: ${name}`);
  const code = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [];
  const context = vm.createContext({
    window: { prompt: () => answer },
    api: async (...args) => { calls.push(args); return { message: '审批完成' }; },
    notice: { value: '' }, error: { value: '' }, load: async () => {},
  });
  vm.runInContext(`${code}\nthis.run = ${name};`, context);
  return { run: context.run, calls, context };
}

for (const [file, name, record, endpoint] of handlers) {
  test(`${name}: 取消批准或驳回弹窗都不提交`, async () => {
    for (const status of ['APPROVED', 'REJECTED']) {
      const subject = handler(file, name, null);
      await subject.run(record, status);
      assert.equal(subject.calls.length, 0);
      assert.equal(subject.context.notice.value, '');
    }
  });
  test(`${name}: 点击确定允许空审批意见，驳回必须有理由`, async () => {
    const approve = handler(file, name, '');
    await approve.run(record, 'APPROVED');
    assert.equal(approve.calls.length, 1);
    assert.equal(approve.calls[0][0], endpoint);
    assert.equal(JSON.parse(approve.calls[0][1].body).status, 'APPROVED');
    const reject = handler(file, name, '  ');
    await reject.run(record, 'REJECTED');
    assert.equal(reject.calls.length, 0);
  });
  test(`${name}: 有理由的驳回只提交一次且保留说明`, async () => {
    const subject = handler(file, name, '  资料需要补充  ');
    await subject.run(record, 'REJECTED');
    assert.equal(subject.calls.length, 1);
    assert.deepEqual(JSON.parse(subject.calls[0][1].body), { status: 'REJECTED', reviewNote: '资料需要补充' });
  });
}
