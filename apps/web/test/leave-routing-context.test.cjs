const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
const source = readFileSync(path.join(__dirname, '../src/views/LeavesView.vue'), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('LeavesView.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const script = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const ordinary = { available: true, routingType: 'SQUAD_CAPTAINS', routingLabel: '所在分队的分队长', eligibleApproverNames: ['分队长'], isLegacyFallback: false };
const presidium = { available: true, routingType: 'COMPETITION_PRESIDIUM', routingLabel: '主席团级别账号', eligibleApproverNames: ['主席团'], isLegacyFallback: false };
const options = ['ordinary', 'group'].map((id) => ({ id, name: id, targetGroupId: id === 'group' ? 'group-id' : null, trainingPeriod: id === 'group' ? 'SPECIAL' : 'WEEKDAY', sessionDate: '2026-12-01' }));
async function flush() { await vue.nextTick(); await new Promise(setImmediate); }
function fixture(respond = async (endpoint) => endpoint.includes('trainingSessionId=group') ? presidium : ordinary, trainingChoices = options) {
  const calls = [], unmounted = [], scope = vue.effectScope();
  const context = vm.createContext({ ...vue, Date, Intl, Error, JSON, encodeURIComponent,
    onMounted() {}, onBeforeUnmount: (callback) => unmounted.push(callback),
    isObserver: vue.ref(false), session: vue.reactive({ user: { role: 'member', username: 'reserve001', capabilities: [] } }),
    displayAccountId: (value) => value, trainingPeriodLabels: {}, window: { clearInterval() {} },
    api: async (endpoint, config) => {
      calls.push({ endpoint, config });
      if (endpoint === '/leaves/training-options') return trainingChoices;
      if (endpoint === '/leaves' && !config) return [];
      return respond(endpoint, config);
    },
  });
  scope.run(() => vm.runInContext(`${script}\nthis.subject = { form, showForm, leaveFlow, trainingOptions, routingContext, routingLoading, formError, openLeaveForm, loadRouting, load, submit };`, context));
  return { ...context.subject, calls, stop: () => { unmounted.forEach((callback) => callback()); scope.stop(); } };
}
test('常规与备赛入口保留后端返回的历史开放训练供补交，不按日期再次隐藏', async () => {
  const state = fixture(undefined, options.map((item) => ({ ...item, sessionDate: '2020-01-01', scheduledAt: '2020-01-01T10:30:00+08:00' })));
  await state.openLeaveForm('REGULAR');
  assert.deepEqual(Array.from(state.trainingOptions.value, (item) => item.id), ['ordinary']);
  state.form.trainingSessionId = 'ordinary'; await flush();
  assert.equal(state.routingContext.value.available, true);
  await state.openLeaveForm('COMPETITION');
  assert.deepEqual(Array.from(state.trainingOptions.value, (item) => item.id), ['group']);
  state.form.trainingSessionId = 'group'; await flush();
  assert.equal(state.routingContext.value.routingType, 'COMPETITION_PRESIDIUM');
  state.stop();
});
test('选择备赛训练时按本场刷新主席团审批人，后台列表刷新不会覆盖表单路由', async (t) => {
  const state = fixture(); t.after(state.stop);
  await state.openLeaveForm('COMPETITION');
  state.form.trainingSessionId = 'group'; await flush();
  assert.equal(state.routingContext.value.routingType, 'COMPETITION_PRESIDIUM');
  assert.ok(state.calls.some((call) => call.endpoint === '/leaves/routing-context?trainingSessionId=group'));
  await state.load(true);
  assert.equal(state.routingContext.value.routingType, 'COMPETITION_PRESIDIUM');
  await state.openLeaveForm('REGULAR'); state.form.trainingSessionId = 'ordinary'; await flush();
  assert.equal(state.routingContext.value.routingType, 'SQUAD_CAPTAINS');
});
test('快速切换场次时忽略旧审批响应，读取期间不允许提交', async (t) => {
  const deferred = {};
  const state = fixture((endpoint) => endpoint.includes('trainingSessionId=') ? new Promise((resolve) => { deferred[endpoint.split('=').pop()] = resolve; }) : ordinary);
  t.after(state.stop); await state.openLeaveForm('COMPETITION');
  state.form.trainingSessionId = 'group'; await flush();
  assert.equal(state.routingLoading.value, true); assert.equal(state.routingContext.value, null);
  await state.submit(); assert.ok(state.calls.every((call) => !call.config));
  state.leaveFlow.value = 'REGULAR'; state.form.trainingSessionId = 'ordinary'; await flush();
  deferred.ordinary(ordinary); await flush();
  deferred.group(presidium); await flush();
  assert.equal(state.routingContext.value.routingType, 'SQUAD_CAPTAINS'); assert.equal(state.routingLoading.value, false);
});
test('后端禁止提交或路由读取失败时不提交，也不沿用上个场次审批人', async (t) => {
  let fail = false;
  const state = fixture(async (endpoint) => {
    if (endpoint.includes('trainingSessionId=group')) {
      if (fail) throw new Error('读取失败');
      return { ...presidium, available: false, eligibleApproverNames: [], blockingReason: '当前没有有效主席团' };
    }
    return ordinary;
  });
  t.after(state.stop); await state.openLeaveForm('COMPETITION');
  state.form.trainingSessionId = 'group'; await flush();
  assert.equal(state.routingContext.value.available, false); await state.submit();
  assert.ok(state.calls.every((call) => !call.config));
  fail = true; await state.loadRouting();
  assert.equal(state.routingContext.value, null); assert.equal(state.formError.value, '读取失败');
});

test('常规与备赛入口各自只显示对应场次，切换入口清除上一类选择', async (t) => {
  const state = fixture(); t.after(state.stop);
  await state.openLeaveForm('REGULAR');
  assert.deepEqual(Array.from(state.trainingOptions.value, item => item.id), ['ordinary']);
  state.form.trainingSessionId = 'ordinary'; await flush();
  await state.openLeaveForm('COMPETITION');
  assert.equal(state.leaveFlow.value, 'COMPETITION'); assert.equal(state.form.trainingSessionId, '');
  assert.deepEqual(Array.from(state.trainingOptions.value, item => item.id), ['group']);
  state.form.trainingSessionId = 'group'; await flush();
  assert.equal(state.routingContext.value.routingType, 'COMPETITION_PRESIDIUM');
});

test('预备役可按后端允许的无审批人路径提交，保留暂缺审批人的提示', async (t) => {
  const state = fixture(async (endpoint, config) => config ? { message: '请假申请已提交，等待配置有效审批人' }
    : { ...presidium, available: true, eligibleApproverNames: [], blockingReason: null });
  t.after(state.stop); await state.openLeaveForm('COMPETITION');
  state.form.trainingSessionId = 'group'; await flush(); state.form.reason = '因课程冲突请假';
  await state.submit();
  const posted = state.calls.find(call => call.config?.method === 'POST');
  assert.ok(posted); assert.equal(JSON.parse(posted.config.body).trainingSessionId, 'group');
});
