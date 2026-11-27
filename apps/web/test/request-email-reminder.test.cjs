const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const ts = require('typescript');
const vue = require('vue');

const read = (file) => readFileSync(path.resolve(__dirname, '../src', file), 'utf8');
const source = read('components/RequestEmailReminder.vue');
const dateSource = read('date-display.ts').replace(/^export /gm, '');
class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
const previewResponse = {
  previewHash: 'a'.repeat(64), emailCount: 1, total: 2, coolingUntil: null,
  recipients: [{ displayName: '当前审批人', hasEmail: true }, { displayName: '未填邮箱', hasEmail: false }],
};
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await vue.nextTick(); }
function component(respond, overrides = {}) {
  const calls = [], hooks = {};
  const props = vue.reactive({ sourceType: 'LEAVE', sourceId: 'request-1', sourceStatus: 'PENDING', disabled: false, ...overrides });
  const route = vue.reactive({ fullPath: '/leaves' });
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const code = ts.transpileModule(`${dateSource}\n${script}\nglobalThis.state = { remind, pending, progress, seconds, busy, error, notice, notificationId, actionLabel };`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const scope = vue.effectScope();
  const sandbox = vm.createContext({ computed: vue.computed, ref: vue.ref, watch: vue.watch,
    defineProps: () => props, useRoute: () => route, notificationRequestId: randomUUID, ApiError, Error, Date,
    onMounted: (fn) => { hooks.mounted = fn; }, onBeforeUnmount: (fn) => { hooks.unmount = fn; },
    window: { addEventListener: (event, fn) => { hooks[event] = fn; }, removeEventListener: (event) => { delete hooks[event]; } },
    setTimeout, clearTimeout, setInterval, clearInterval,
    api: async (endpoint, options) => {
      const body = JSON.parse(options.body); calls.push({ endpoint, body }); return respond(endpoint, body);
    },
  });
  scope.run(() => vm.runInContext(code, sandbox));
  hooks.mounted();
  return { ...sandbox.state, props, route, hooks, calls, dispose: () => { hooks.unmount(); scope.stop(); } };
}
const submissions = (state) => state.calls.filter((call) => call.endpoint === '/notifications');
const respondNormally = (endpoint) => endpoint === '/notifications/preview' ? previewResponse : { id: 'notification-1', message: '邮件已进入发送队列' };

for (const sourceType of ['LEAVE', 'UNIFORM_REQUEST']) test(`${sourceType} 一键核对负责人，完整等待 3 秒且只提交一次`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = component(respondNormally, { sourceType }); t.after(state.dispose);
  await state.remind(); await state.remind(); // The second click undoes the first countdown.
  assert.equal(state.pending.value, false); assert.equal(submissions(state).length, 0);
  await state.remind();
  assert.deepEqual(state.calls[0].body, { sourceType, sourceId: 'request-1' });
  assert.equal(state.calls.filter((call) => call.endpoint === '/notifications/preview').length, 1);
  assert.match(state.notice.value, /当前审批人/); assert.match(state.notice.value, /1 人无有效邮箱/);
  t.mock.timers.tick(1500); assert.equal(state.seconds.value, 2); assert.ok(state.progress.value >= .49 && state.progress.value <= .51);
  t.mock.timers.tick(1499); assert.equal(submissions(state).length, 0);
  t.mock.timers.tick(1); assert.equal(submissions(state).length, 1);
  await flush(); assert.equal(state.notificationId.value, 'notification-1'); assert.match(state.notice.value, /发送队列/);
  await state.remind(); t.mock.timers.tick(6000); assert.equal(submissions(state).length, 1);
  const body = submissions(state)[0].body;
  assert.match(body.requestId, /^[a-f0-9-]{36}$/); assert.equal(body.previewHash, previewResponse.previewHash);
  assert.equal('recipientIds' in body, false); assert.equal('title' in body, false);
});

test('预览与提交期间重复点击不会创建并行请求或重新开始发送', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const waitingPreview = deferred(), waitingSend = deferred();
  const state = component((endpoint) => endpoint === '/notifications/preview' ? waitingPreview.promise : waitingSend.promise); t.after(state.dispose);
  const first = state.remind(); await state.remind(); assert.equal(state.calls.length, 1);
  t.mock.timers.tick(6000); assert.equal(submissions(state).length, 0);
  waitingPreview.resolve(previewResponse); await first;
  t.mock.timers.tick(3000); await state.remind(); assert.equal(submissions(state).length, 1); assert.equal(state.busy.value, true);
  waitingSend.resolve({ id: 'sent', message: '已提交' }); await flush(); assert.equal(state.busy.value, false);
});

test('撤销后再次点击重新等待完整 3 秒', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = component(respondNormally); t.after(state.dispose);
  await state.remind(); t.mock.timers.tick(2999); await state.remind();
  assert.match(state.notice.value, /已撤销/); t.mock.timers.tick(6000); assert.equal(submissions(state).length, 0);
  await state.remind(); t.mock.timers.tick(2999); assert.equal(submissions(state).length, 0);
  t.mock.timers.tick(1); await flush(); assert.equal(submissions(state).length, 1);
});

test('发送响应丢失后保留提交编号与预览，安全重试也提供 3 秒撤销', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  let attempts = 0;
  const state = component((endpoint) => {
    if (endpoint === '/notifications/preview') return previewResponse;
    if (++attempts === 1) throw new Error('网络连接中断');
    return { id: 'original', message: '已恢复先前的发送记录，没有重复发送' };
  }); t.after(state.dispose);
  await state.remind(); t.mock.timers.tick(3000); await flush(); assert.match(state.error.value, /网络连接中断/);
  await state.remind(); t.mock.timers.tick(2999); assert.equal(submissions(state).length, 1);
  t.mock.timers.tick(1); await flush();
  assert.deepEqual(submissions(state)[0].body, submissions(state)[1].body);
  assert.equal(state.notificationId.value, 'original'); assert.match(state.notice.value, /没有重复发送/);
});

test('审批关系或邮箱变化导致冲突时重新预览，保持重试幂等性', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  let previews = 0, sends = 0;
  const state = component((endpoint) => {
    if (endpoint === '/notifications/preview') return { ...previewResponse, previewHash: (++previews === 1 ? 'a' : 'b').repeat(64) };
    if (++sends === 1) throw new ApiError('事项状态已变化，请重新预览', 409);
    return { id: 'sent', message: '已提交' };
  }); t.after(state.dispose);
  await state.remind(); t.mock.timers.tick(3000); await flush();
  await state.remind(); t.mock.timers.tick(3000); await flush();
  assert.equal(previews, 2); assert.equal(submissions(state)[0].body.requestId, submissions(state)[1].body.requestId);
  assert.notEqual(submissions(state)[0].body.previewHash, submissions(state)[1].body.previewHash);
});

for (const failure of ['邮件服务尚未启用', '当前没有可接收催办的有效负责人', '所选收件人均未填写有效邮箱', '事项不存在或已经处理']) test(`${failure} 显示原因且不提交`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = component(() => { throw new Error(failure); }); t.after(state.dispose);
  await state.remind(); assert.match(state.error.value, new RegExp(failure)); assert.equal(state.busy.value, false);
  t.mock.timers.tick(6000); assert.equal(state.pending.value, false); assert.equal(submissions(state).length, 0);
});

test('服务端返回冷却时间时告知下次可发时间，不创建倒计时或提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = component(() => ({ ...previewResponse, coolingUntil: '2030-01-02T03:04:05Z' })); t.after(state.dispose);
  await state.remind(); assert.match(state.notice.value, /2030年1月2日 11:04:05/);
  t.mock.timers.tick(6000); assert.equal(state.pending.value, false); assert.equal(submissions(state).length, 0);
});

for (const change of ['route', 'pagehide', 'unmount', 'sourceStatus', 'sourceId', 'sourceType', 'disabled']) test(`${change} 立即取消未提交的发送并忽略迟到预览`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const mutate = (state) => {
    if (change === 'route') state.route.fullPath = '/asset-borrow';
    else if (change === 'pagehide') state.hooks.pagehide();
    else if (change === 'unmount') state.dispose();
    else state.props[change] = { sourceStatus: 'APPROVED', sourceId: 'another-request', sourceType: 'UNIFORM_REQUEST', disabled: true }[change];
  };
  const state = component(respondNormally); if (change !== 'unmount') t.after(state.dispose);
  await state.remind(); t.mock.timers.tick(2999); mutate(state);
  assert.equal(state.pending.value, false); t.mock.timers.tick(6000); assert.equal(submissions(state).length, 0);
  const late = deferred(), loading = component(() => late.promise); if (change !== 'unmount') t.after(loading.dispose);
  const request = loading.remind(); mutate(loading); late.resolve(previewResponse); await request;
  t.mock.timers.tick(6000); assert.equal(loading.pending.value, false); assert.equal(submissions(loading).length, 0);
  if (change === 'unmount') { await loading.remind(); assert.equal(loading.hooks.pagehide, undefined); }
});

test('借用批准后入口切换为出库催办，禁用时不会读取预览', async (t) => {
  const state = component(respondNormally, { sourceType: 'UNIFORM_REQUEST', sourceStatus: 'APPROVED', disabled: true }); t.after(state.dispose);
  assert.equal(state.actionLabel.value, '邮件催促出库'); await state.remind(); assert.equal(state.calls.length, 0);
  state.props.sourceStatus = 'PENDING'; assert.equal(state.actionLabel.value, '邮件催办');
});

test('两页只为本人待处理申请显示入口，历史和参观者没有行内发信入口', () => {
  const leaves = read('views/LeavesView.vue'), assets = read('views/AssetsView.vue');
  assert.match(leaves, /<RequestEmailReminder v-if="!isObserver && record\.username === session\.user\?\.username && record\.status === 'PENDING'" source-type="LEAVE"/);
  assert.match(assets, /<RequestEmailReminder v-if="!isObserver && request\.requesterUsername === session\.user\?\.username && !request\.eligibilityBlocked" source-type="UNIFORM_REQUEST"/);
  assert.equal(leaves.match(/<RequestEmailReminder/g).length, 1); assert.equal(assets.match(/<RequestEmailReminder/g).length, 1);
  assert.match(leaves, /:disabled="showLeaveHistory \|\| showForm"/);
  assert.match(assets, /:disabled="saving \|\| showBorrowHistory \|\| showRequestForm \|\| showRequestReview \|\| showLoanForm"/);
  assert.match(source, /:aria-label="pending \? '撤销邮件催办'/); assert.match(source, /role="alert"/); assert.match(source, /查看发送记录/);
});
