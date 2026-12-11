const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function dialog(filename, names, extraProps = {}) {
  const source = readFileSync(path.join(__dirname, '../src/components', filename), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const script = ast.statements.filter((node) => !ts.isImportDeclaration(node))
    .map((node) => node.getText(ast)).join('\n');
  const code = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const props = vue.reactive({ open: false, ...extraProps });
  const calls = [], events = [];
  const context = vm.createContext({
    ...vue, Error, Date, Intl, JSON,
    defineProps: () => props, defineEmits: () => (...event) => events.push(event),
    onBeforeUnmount: () => {},
    groupPositions: { TRAINING: ['SABER_BEARER'] }, registrationPositionLabels: { SABER_BEARER: '刀手' },
    registrationGroupLabels: { TRAINING: '训练组', LOGISTICS: '后勤组', PUBLICITY: '活动宣教组', PRESIDIUM: '主席团' },
    organizationDirectory: vue.ref(null), loadOrganizationDirectory: async () => null,
    api(endpoint, options) {
      return new Promise((resolve, reject) => calls.push({ endpoint, options, resolve, reject }));
    },
  });
  const scope = vue.effectScope();
  scope.run(() => vm.runInContext(`${code}\nthis.subjectUnderTest = { ${names.join(', ')} };`, context));
  return { ...context.subjectUnderTest, props, calls, events, stop: () => scope.stop() };
}

async function flush() { await vue.nextTick(); await new Promise(setImmediate); }
const grantContext = { semester: { id: 'semester', name: '当前学期' }, members: [], grants: [] };
const category = { id: 'category', name: '指挥刀', trackingMode: 'INDIVIDUAL', variants: [] };
const policyContext = { policies: [], members: [] };

test('从库存详情打开权限窗口时预选对应类别和规格，再从顶部进入时清空规格选择', async (t) => {
  const selectedCategory = { ...category, id: 'second', variants: [{ id: 'variant', label: '170/88', isActive: true }] };
  const state = dialog('AssetBorrowPolicyModal.vue', ['selectedCategoryId', 'selectedVariantId', 'form'],
    { categories: [category, selectedCategory], initialCategoryId: 'second', initialVariantId: 'variant' }); t.after(state.stop);
  state.props.open = true; await flush(); state.calls[0].resolve(policyContext); await flush();
  assert.equal(state.selectedCategoryId.value, 'second'); assert.equal(state.selectedVariantId.value, 'variant'); assert.equal(state.form.mode, 'INHERIT');
  state.props.open = false; await flush(); state.props.initialCategoryId = ''; state.props.initialVariantId = null;
  state.props.open = true; await flush(); state.calls[1].resolve(policyContext); await flush();
  assert.equal(state.selectedCategoryId.value, 'category'); assert.equal(state.selectedVariantId.value, '');
});

test('批量借用设置勾选类别会合并规格目标，旧预览无法确认保存，失败后须重新预览', async (t) => {
  const state = dialog('AssetBorrowBatchPolicyModal.vue', ['toggle', 'payload', 'submit', 'action', 'currentPreview', 'selected'], { categories: [category] }); t.after(state.stop);
  state.props.open = true; await flush(); state.calls[0].resolve(policyContext); await flush();
  state.toggle('category/variant', true); state.toggle('category/', true);
  assert.deepEqual(JSON.parse(JSON.stringify(state.payload())), { action: 'PAUSE', targets: [{ categoryId: 'category', variantId: null }] });
  const old = state.submit(); state.action.value = 'RESUME'; await flush();
  state.calls[1].resolve({ revision: 'old', targets: [] }); await old; assert.equal(state.currentPreview.value, null);
  const preview = state.submit(); state.calls[2].resolve({ revision: 'current', targets: [] }); await preview;
  const save = state.submit(); assert.equal(state.calls[3].endpoint, '/assets/borrow-policies/batch');
  assert.equal(JSON.parse(state.calls[3].options.body).expectedRevision, 'current');
  state.calls[3].reject(new Error('借用规则已变化')); await save; assert.equal(state.currentPreview.value, null);
  assert.equal(state.selected.value.length, 1);
});

test('特殊授权默认全队及含首尾的七天，改变开始日期同步移动默认结束日期', async (t) => {
  const state = dialog('AssetBorrowSpecialAccessModal.vue', ['subject', 'duration', 'startsOn', 'endsOn', 'updateStartDate']);
  t.after(state.stop);
  state.props.open = true; await flush();
  assert.equal(state.subject.value, 'ALL');
  assert.equal(state.duration.value, 'SEVEN_DAYS');
  assert.equal(Date.parse(state.endsOn.value) - Date.parse(state.startsOn.value), 6 * 86400000);
  state.startsOn.value = '2030-02-26'; state.updateStartDate();
  assert.equal(state.endsOn.value, '2030-03-04');
  state.duration.value = 'CUSTOM'; state.startsOn.value = '2030-02-27'; state.updateStartDate();
  assert.equal(state.endsOn.value, '2030-03-04');
  state.calls[0].resolve(grantContext); await flush();
});

for (const [filename, publicNames, response, extraProps] of [
  ['AssetBorrowPolicyModal.vue', ['loading', 'loaded', 'policies', 'previewPolicy', 'currentPreview'], policyContext, { categories: [category] }],
  ['AssetBorrowSpecialAccessModal.vue', ['loading', 'context', 'currentPreview'], grantContext, {}],
]) {
  test(`${filename} 关闭重开后忽略旧加载响应，加载失败不使用旧权限`, async (t) => {
    const state = dialog(filename, publicNames, extraProps); t.after(state.stop);
    state.props.open = true; await flush();
    const old = state.calls[0];
    state.props.open = false; await flush();
    state.props.open = true; await flush();
    assert.equal(state.calls.length, 2);
    old.resolve(response); await flush();
    assert.equal(state.loading.value, true);
    if (state.context) assert.equal(state.context.value, null);
    if (state.loaded) assert.equal(state.loaded.value, false);
    state.calls[1].reject(new Error('模拟网络错误')); await flush();
    assert.equal(state.loading.value, false);
    assert.equal(state.currentPreview.value, null);
    if (state.loaded) {
      assert.equal(state.loaded.value, false);
      await state.previewPolicy();
      assert.equal(state.calls.length, 2, '没有成功加载规则时不能生成可保存的预览');
    }
  });
}

test('修改特殊授权对象或关闭重开弹窗，旧预览不能变为保存权限', async (t) => {
  const state = dialog('AssetBorrowSpecialAccessModal.vue', ['subject', 'userId', 'submit', 'currentPreview', 'busy']);
  t.after(state.stop);
  state.props.open = true; await flush(); state.calls[0].resolve(grantContext); await flush();
  const pending = state.submit();
  state.subject.value = 'USER'; state.userId.value = 'member'; await flush();
  state.calls[1].resolve({ memberCount: 7, categoryCount: 8 }); await pending;
  assert.equal(state.currentPreview.value, null); assert.equal(state.busy.value, '');
  const next = state.submit();
  state.props.open = false; await flush(); state.props.open = true; await flush();
  state.calls[2].resolve({ memberCount: 1, categoryCount: 8 }); await next;
  assert.equal(state.currentPreview.value, null);
  state.calls[3].resolve(grantContext); await flush();
});

test('保存旧窗口的特殊授权不会覆盖新窗口中正在填写的日期', async (t) => {
  const state = dialog('AssetBorrowSpecialAccessModal.vue', ['submit', 'startsOn', 'endsOn', 'duration']);
  t.after(state.stop);
  state.props.open = true; await flush(); state.calls[0].resolve(grantContext); await flush();
  const preview = state.submit(); state.calls[1].resolve({ memberCount: 7, categoryCount: 8 }); await preview;
  const save = state.submit();
  state.props.open = false; await flush(); state.props.open = true; await flush();
  state.calls[3].resolve(grantContext); await flush();
  state.duration.value = 'CUSTOM'; state.startsOn.value = '2030-01-01'; state.endsOn.value = '2030-01-02'; await flush();
  state.calls[2].resolve({ message: '授权已保存' }); await save;
  assert.equal(state.startsOn.value, '2030-01-01'); assert.equal(state.endsOn.value, '2030-01-02');
  assert.equal(state.calls.length, 4);
});

test('申请列表按本人申请资格开放非礼服，消耗品仍不进入借用申请', async (t) => {
  const state = dialog('UniformLoanRequestModal.vue', ['requestCategories', 'choices', 'hasEligibleVariant']);
  t.after(state.stop);
  const inventory = (special) => [
    { id: 'uniform', trackingMode: 'SIZE_QUANTITY', overviewGroup: '礼服', variants: [{ id: 'u', isActive: true, availableQuantity: 2, borrowEligibility: { allowed: true, canRequest: true } }] },
    { id: 'saber', trackingMode: 'INDIVIDUAL', overviewGroup: null, variants: [{ id: 's', isActive: true, availableQuantity: 1, borrowEligibility: { allowed: true, canRequest: special } }] },
    { id: 'consumable', trackingMode: 'CONSUMABLE', overviewGroup: null, variants: [{ id: 'c', isActive: true, availableQuantity: 2, borrowEligibility: { allowed: false, canRequest: false } }] },
  ];
  state.props.open = true; await flush(); state.calls[0].resolve(inventory(false)); await flush();
  assert.deepEqual(Array.from(state.requestCategories.value, (item) => item.id), ['uniform']);
  state.props.open = false; await flush(); state.props.open = true; await flush();
  state.calls[1].resolve(inventory(true)); await flush();
  assert.deepEqual(Array.from(state.choices.value, (item) => item.categoryId), ['uniform', 'saber']);
  assert.equal(state.hasEligibleVariant.value, true);
});
