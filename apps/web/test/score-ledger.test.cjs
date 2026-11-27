const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function setup(respond = async () => [], canManage = true, confirmed = true) {
  const source = readFileSync(path.join(__dirname, '../src/components/ScoreLedgerDialog.vue'), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('ScoreLedgerDialog.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [], emitted = [], mounted = [], unmount = [], scrolls = [];
  class Element { focus(options) { this.focusOptions = options; } }
  const trigger = new Element();
  const document = { activeElement: trigger, documentElement: { style: { overflow: 'auto' } }, body: { style: { overflow: '' } } };
  const nativeDialog = { opened: false, showModal() { this.opened = true; }, close() { this.opened = false; } };
  const context = vm.createContext({ ref: vue.ref, Error, HTMLElement: Element, document,
    window: { confirm: () => confirmed, scrollX: 0, scrollY: 860, scrollTo: (...args) => scrolls.push(args) },
    defineProps: () => ({ member: { id: 'member-a', displayName: '验收队员', username: 'demo-a' }, canManage }),
    defineEmits: () => (...args) => emitted.push(args), onMounted: fn => mounted.push(fn), onBeforeUnmount: fn => unmount.push(fn),
    api: async (endpoint, options) => { calls.push({ endpoint, method: options?.method ?? 'GET' }); return respond(endpoint, options); },
  });
  vm.runInContext(`${code}\nthis.subject = { dialog, events, loading, error, notice, reversingId, loadEvents, reverseEvent, canReverse, eventStatus, formatPoints, close };`, context);
  context.subject.dialog.value = nativeDialog;
  return { ...context.subject, calls, emitted, mounted, unmount, document, trigger, scrolls, nativeDialog };
}

const record = (overrides = {}) => ({ id: 'event-1', eventType: 'ABSENT', points: -3, description: '日常训练：旷训', sourceType: 'attendance', occurredOn: '2026-09-23', policyVersion: null, createdByName: null, reversed: false, ...overrides });

test('正负分值、预扣、正式入账与历史冲销分别显示，不假定基础分或制度版本', () => {
  const state = setup();
  assert.equal(state.eventStatus(record({ isPending: true })), '预扣 · 未入账');
  assert.equal(state.eventStatus(record()), '正式扣分 · 已入账');
  assert.equal(state.eventStatus(record({ points: 2.5 })), '正式加分 · 已入账');
  assert.equal(state.eventStatus(record({ points: 2.5, isPending: true })), '预加 · 未入账');
  assert.equal(state.eventStatus(record({ points: 0 })), '已入账');
  assert.equal(state.eventStatus(record({ reversed: true })), '已冲销');
  assert.equal(state.eventStatus(record({ points: 3, eventType: 'MANUAL_REVERSAL' })), '冲销 · 已入账');
  assert.equal(state.formatPoints(-3), '-3');
  assert.equal(state.formatPoints(2.5), '+2.5');
  assert.equal(state.formatPoints(0), '0');
});

test('重新加载后旧请求的结果或错误不会覆盖当前流水', async () => {
  const replies = [];
  const state = setup(() => new Promise((resolve, reject) => replies.push({ resolve, reject })));
  const first = state.loadEvents(), second = state.loadEvents();
  replies[1].resolve([record({ id: 'latest' })]); await second;
  replies[0].reject(new Error('过期请求失败')); await first;
  assert.equal(state.events.value[0].id, 'latest');
  assert.equal(state.error.value, '');
  assert.equal(state.loading.value, false);
});

test('加载失败清除旧流水，重试可恢复，服务端原因与原始分值保持不变', async () => {
  let attempt = 0;
  const expected = record({ points: -2.5, description: '日常训练：事假（批准记录）', isPending: true });
  const state = setup(async () => { if (++attempt === 1) throw new Error('读取失败'); return [expected]; });
  state.events.value = [record({ id: 'stale' })];
  await state.loadEvents();
  assert.equal(state.events.value.length, 0);
  assert.equal(state.error.value, '读取失败');
  await state.loadEvents();
  assert.equal(state.error.value, '');
  assert.equal(state.events.value[0].description, expected.description);
  assert.equal(state.events.value[0].points, -2.5);
});

test('打开锁定背景，关闭恢复焦点和滚动位置，并忽略关闭后到达的结果', async () => {
  let reply;
  const state = setup(() => new Promise(resolve => { reply = resolve; }));
  state.mounted.forEach(fn => fn());
  assert.equal(state.nativeDialog.opened, true);
  assert.equal(state.document.body.style.overflow, 'hidden');
  assert.equal(state.calls[0].endpoint, '/scoring/members/member-a/events');
  state.unmount.forEach(fn => fn());
  reply([record()]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.events.value.length, 0);
  assert.equal(state.nativeDialog.opened, false);
  assert.equal(state.document.documentElement.style.overflow, 'auto');
  assert.equal(state.document.body.style.overflow, '');
  assert.equal(state.trigger.focusOptions.preventScroll, true);
  assert.deepEqual(state.scrolls, [[0, 860]]);
});

test('预扣、自动记录、已冲销记录及无管理权限不能从弹窗撤销，取消确认不提交', async () => {
  const manual = record({ sourceType: 'manual_deduction' });
  const state = setup();
  for (const event of [record(), { ...manual, isPending: true }, { ...manual, reversed: true }, { ...manual, eventType: 'MANUAL_REVERSAL' }]) await state.reverseEvent(event);
  assert.equal(state.calls.length, 0);
  const denied = setup(undefined, false); await denied.reverseEvent(manual); assert.equal(denied.calls.length, 0);
  const cancelled = setup(undefined, true, false); await cancelled.reverseEvent(manual); assert.equal(cancelled.calls.length, 0);
});

test('重复点击撤销只提交一次，成功后刷新流水并通知汇总更新', async () => {
  let finish;
  const state = setup((endpoint, options) => options?.method === 'POST'
    ? new Promise(resolve => { finish = resolve; })
    : [record({ reversed: true })]);
  const manual = record({ sourceType: 'manual_deduction' });
  const pending = state.reverseEvent(manual);
  await state.reverseEvent(manual);
  state.close();
  assert.equal(state.calls.length, 1);
  assert.equal(state.emitted.length, 0);
  finish({ message: '计分已撤销' }); await pending;
  assert.deepEqual(state.calls.map(call => call.method), ['POST', 'GET']);
  assert.equal(state.events.value[0].reversed, true);
  assert.equal(state.reversingId.value, '');
  assert.deepEqual(state.emitted, [['changed', '计分已撤销']]);
  state.close(); assert.deepEqual(state.emitted[1], ['close']);
});
