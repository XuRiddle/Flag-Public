const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '../src/views/AssetsView.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AssetsView.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = ['selectAdjustmentCategory', 'adjustStock'];
const handlers = names.map((name) => {
  const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, `${name} handler missing`);
  return ts.transpileModule(declaration.getText(ast), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}).join('\n');

test('切换类别后须重新选规格，其他减少只提交当前类别内的规格', async () => {
  const calls = [];
  const context = vm.createContext({
    adjustForm: { categoryId: 'category-b', variantId: 'variant-a', action: 'OTHER', direction: 'OUT', quantity: 2, reason: '误入库更正' },
    adjustmentVariants: { value: [{ id: 'variant-b' }] },
    saving: { value: false }, error: { value: '' }, notice: { value: '' },
    api: async (...args) => { calls.push(args); return { message: '已登记' }; },
    load: async () => {},
  });
  vm.runInContext(`${handlers}\nthis.selectCategory = selectAdjustmentCategory; this.submit = adjustStock;`, context);
  await context.submit();
  assert.equal(calls.length, 0);
  context.selectCategory();
  assert.equal(context.adjustForm.variantId, '');
  context.adjustForm.variantId = 'variant-b';
  await context.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/assets/variants/variant-b/adjust');
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    action: 'OTHER_OUT', quantity: 2, reason: '误入库更正',
  });
  assert.equal(context.adjustForm.categoryId, '');
  assert.equal(context.adjustForm.variantId, '');
});
