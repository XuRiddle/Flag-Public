const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const vue = require('vue');
function loadTs(filename, cache = new Map()) {
  if (cache.has(filename)) return cache.get(filename);
  const exports = {}; cache.set(filename, exports);
  new Function('exports', 'require', ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText)(exports, (name) => name.startsWith('.') ? loadTs(path.resolve(path.dirname(filename), `${name}.ts`), cache) : require(name));
  return exports;
}
const output = loadTs(path.resolve(__dirname, '../src/notifications.ts'));
test('定时发送按北京时间转换，并拒绝无效的日历值', () => {
  assert.equal(output.shanghaiMailSchedule('2026-12-13T07:30'), '2026-12-12T23:30:00.000Z');
  for (const value of ['', '2026-02-30T07:30', '2026-12-13T24:00', '2026-12-13T07:30Z']) assert.equal(output.shanghaiMailSchedule(value), null);
});
test('通知发送编号在 HTTP 环境也可使用，符合随机 UUID v4 格式且不重复', () => {
  const ids = Array.from({ length: 100 }, () => output.notificationRequestId());
  for (const id of ids) assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(new Set(ids).size, 100);
});
test('邮件状态准确区分服务器接受、失败和不确定，不把 SMTP 接受显示为已读', () => {
  assert.equal(output.emailStatusLabels.SUBMITTED, '已提交邮件服务器');
  assert.equal(output.emailStatusLabels.UNKNOWN, '发送结果不确定');
  assert.match(output.emailReasonLabels.SMTP_UNCERTAIN, /不自动重发/);
});

test('同一队员的多条请假按日期、场次、北京时间和请假类型区分', () => {
  const first = { id: 'first', sourceType: 'LEAVE', label: '队员甲的请假申请', details: {
    ownerName: '队员甲', date: '2026-10-18', scheduledAt: '2026-10-17T19:05:00Z',
    name: '备赛小组甲', trainingPeriod: 'SPECIAL', leaveType: 'SICK', status: 'PENDING', createdAt: '2026-10-17T18:04:41Z',
  } };
  const second = { ...first, id: 'second', details: { ...first.details, scheduledAt: '2026-10-18T10:30:00Z', name: '日常训练', trainingPeriod: 'WEEKEND', leaveType: 'PRIVATE' } };
  const firstLabel = output.reminderOptionLabel(first), secondLabel = output.reminderOptionLabel(second);
  assert.equal(firstLabel, '2026年10月18日 03:05 · 特殊训练 · 备赛小组甲 · 病假 · 队员甲');
  assert.equal(secondLabel, '2026年10月18日 18:30 · 大训练 · 日常训练 · 私假 · 队员甲');
  assert.notEqual(firstLabel, secondLabel);
  assert.equal(output.reminderSummaryFields(first).find((field) => field.label === '提交时间').value, '2026年10月18日 02:04:41');
});
test('旧未绑定场次请假仍显示日期和类型，不猜测同日训练时间', () => {
  const item = { sourceType: 'LEAVE', label: '旧请假', details: { ownerName: '队员甲', date: '2026-10-18', trainingPeriod: 'WEEKDAY', leaveType: 'PUBLIC' } };
  assert.equal(output.reminderOptionLabel(item), '2026年10月18日 · 小训练 · 公假 · 队员甲');
  assert.equal(output.reminderSummaryFields(item).find((field) => field.label === '场次日期').value, '2026年10月18日');
});
test('日期场次完全相同的选项再按提交时间区分，同一秒的申请使用稳定尾号', () => {
  const first = { id: 'aaaaaaaa-0000-4000-8000-111111111111', sourceType: 'LEAVE', label: '同名请假', details: { date: '2026-10-18', createdAt: '2026-10-17T18:00:00Z' } };
  const second = { ...first, id: 'bbbbbbbb-0000-4000-8000-111111111111', details: { ...first.details, createdAt: '2026-10-17T18:01:00Z' } };
  let labels = output.reminderOptionLabels([first, second]);
  assert.notEqual(labels.get(`LEAVE:${first.id}`), labels.get(`LEAVE:${second.id}`));
  assert.match(labels.get(`LEAVE:${first.id}`), /提交 2026年10月18日 02:00:00/);
  const identicalTime = { ...second, details: first.details };
  labels = output.reminderOptionLabels([first, identicalTime]);
  assert.notEqual(labels.get(`LEAVE:${first.id}`), labels.get(`LEAVE:${second.id}`));
  assert.match(labels.get(`LEAVE:${first.id}`), /申请号尾号/);
  assert.deepEqual(labels, output.reminderOptionLabels([identicalTime, first]));
});
test('借用、出库、归还审批和入库阶段清楚区分，长摘要只在选项缩略', () => {
  const details = { ownerName: '队员甲', status: 'PENDING', createdAt: '2026-10-17T18:00:00Z', purpose: '升旗任务', items: '礼服外套 175/92 ×1、帽子 58cm ×1、礼服衬衫 170/88 ×1、腰带 通用 ×1' };
  const item = { id: 'borrow', sourceType: 'UNIFORM_REQUEST', label: '借用申请', details };
  assert.match(output.reminderOptionLabel(item), /2026年10月18日 02:00 · 队员甲 · 待审批 · 升旗任务 · 礼服外套/);
  assert.match(output.reminderOptionLabel(item), /…$/);
  assert.equal(output.reminderSummaryFields(item).find((field) => field.label === '物资摘要').value, details.items);
  const approved = { ...item, details: { ...details, status: 'APPROVED' } };
  assert.equal(output.reminderStage(approved), '待出库');
  assert.equal(output.reminderStage({ ...approved, sourceType: 'RETURN_REQUEST' }), '待入库');
  assert.equal(output.reminderStage({ ...item, sourceType: 'LOAN', details: { ...details, status: 'OVERDUE' } }), '已逾期');
});
test('兼容旧接口与无效时间，场次提醒显示真实场次时间', () => {
  const legacy = { sourceType: 'LEAVE', label: '旧事项' };
  assert.equal(output.reminderOptionLabel(legacy), '旧事项');
  assert.deepEqual(output.reminderSummaryFields(legacy), [{ label: '事项', value: '旧事项' }]);
  const item = { sourceType: 'SESSION', label: '旧场次', details: { date: '2026-10-18', scheduledAt: 'invalid', name: '  场次\n甲 ', trainingPeriod: 'TASK' } };
  assert.equal(output.reminderOptionLabel(item), '2026年10月18日 · 任务 · 场次 甲');
  assert.equal(output.reminderOptionLabel({ ...legacy, details: {} }), '旧事项');
});

function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
function page(respond, query = {}) {
  const calls = [], hooks = {}, navigations = [];
  const route = vue.reactive({ query, fullPath: '/notifications' });
  const script = readFileSync(path.resolve(__dirname, '../src/views/NotificationsView.vue'), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const code = ts.transpileModule(`${script}\n globalThis.state={form,preview,items,detail,context,error,notice,busy,composer,historyOpen,openHistory,closeHistory,historyKeydown,reminders,route,buildPreview,send,sendPending,sendProgress,sendSeconds,loadList,openDetail,startComposer,availableReminders,reminderGroups,selectedReminder,deliveryRecipients,skippedRecipients,previewEmail,previewPanel,editorCopy,applyTemplate,addImages,imageError,selectedImages,submitSend,cancelScheduled};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const sandbox = vm.createContext({ ...output, computed: vue.computed, nextTick: vue.nextTick, reactive: vue.reactive, ref: vue.ref, watch: vue.watch,
    onMounted: (fn) => { hooks.mounted = fn; }, onBeforeUnmount: (fn) => { hooks.unmount = fn; },
    useRoute: () => route, useRouter: () => ({ replace: async (location) => { navigations.push(location); } }), Error, ApiError, Date, Set, crypto, FormData, URL,
    window: { confirm: () => true, dispatchEvent() {}, addEventListener: (event, fn) => { hooks[event] = fn; }, removeEventListener: (event) => { delete hooks[event]; } }, CustomEvent: class {},
    setTimeout, clearTimeout, setInterval: (fn, ms) => { if (ms === 30000) { hooks.timerCreated = true; hooks.poll = fn; return undefined; } return setInterval(fn, ms); }, clearInterval,
    api: async (endpoint, options) => {
      const body = options?.body;
      calls.push({ endpoint, body: typeof body === 'string' ? JSON.parse(body) : body });
      return respond(endpoint, options);
    },
  });
  vm.runInContext(code, sandbox);
  return { ...sandbox.state, calls, hooks, navigations };
}
const previewResponse = { previewHash: 'a'.repeat(64), title: '通知', body: '正文', total: 1, emailCount: 1, recipients: [], coolingUntil: null };
async function flushSend() { for (let i = 0; i < 5; i++) await Promise.resolve(); await vue.nextTick(); }
async function readyPreview(state) {
  state.context.value = { mailEnabled: true };
  state.composer.value = true;
  Object.assign(state.form, { title: '通知', body: '正文', recipientIds: ['member'] });
  await state.buildPreview();
}
const sentRequests = (state) => state.calls.filter((c) => c.endpoint === '/notifications');
test('编辑器读取调整后的图片上限，提交因上限降低被拒绝时保留图片并清除旧预览', async () => {
  let limits = { maxImageMiB: 4, maxTotalMiB: 5 };
  const state = page((endpoint) => {
    if (endpoint === '/notifications/image-settings') return { ...limits };
    if (endpoint === '/notifications') throw new ApiError('单张图片不能超过 3 MiB，请缩小或移除超限图片。', 422);
    return previewResponse;
  });
  await readyPreview(state);
  state.context.value.imageLimits = { maxImageMiB: 3, maxTotalMiB: 8 };
  const chooseImage = (name, size) => state.addImages({ target: {
    files: [new File([Buffer.alloc(size * 1024 * 1024)], name, { type: 'image/png' })], value: name,
  } });
  try {
    await chooseImage('集合地点.png', 4);
    assert.equal(state.imageError.value, '');
    assert.equal(state.selectedImages.value.length, 1);
    assert.equal(state.preview.value, null);
    assert.equal(state.context.value.imageLimits.maxImageMiB, 4);
    await chooseImage('路线.png', 2);
    assert.match(state.imageError.value, /合计不能超过 5 MiB/);
    assert.equal(state.selectedImages.value.length, 1);
    await state.buildPreview();
    const previewItems = state.calls.at(-1).body;
    assert.equal(previewItems.get('images').size, 4 * 1024 * 1024);
    assert.ok(state.preview.value);

    limits = { maxImageMiB: 3, maxTotalMiB: 5 };
    await state.submitSend();
    assert.equal(state.preview.value, null);
    assert.equal(state.selectedImages.value.length, 1);
    assert.equal(state.context.value.imageLimits.maxImageMiB, 3);
    assert.match(state.error.value, /请缩小或移除超限图片/);
  } finally {
    state.hooks.unmount();
  }
});
test('应用邮件模板保留收件人，编辑和切换邮件类型时草稿分别保留', async () => {
  const state = page(() => previewResponse);
  await readyPreview(state);
  state.applyTemplate({ title: '资料模板', body: '待补充资料说明' });
  assert.equal(state.preview.value, null);
  assert.deepEqual(Array.from(state.form.recipientIds), ['member']);
  state.form.body = '修改后的资料说明';
  await state.buildPreview();
  assert.equal(state.calls.at(-1).body.body, '修改后的资料说明');
  state.reminders.value = [{ id: 'training', sourceType: 'SESSION', label: '训练' }];
  state.startComposer('SESSION');
  state.form.reminder = 'SESSION:training';
  assert.equal(state.editorCopy.value.body, '');
  state.applyTemplate({ title: '训练集合', body: '按要求着装' });
  await state.buildPreview();
  assert.deepEqual(state.calls.at(-1).body, {
    sourceType: 'SESSION', sourceId: 'training', customTitle: '训练集合', supplement: '按要求着装',
  });
  state.editorCopy.value.body = '更正文案';
  assert.equal(state.preview.value, null);
  state.startComposer('NOTICE');
  assert.equal(state.editorCopy.value.body, '修改后的资料说明');
  state.startComposer('SESSION');
  assert.equal(state.editorCopy.value.body, '更正文案');
});
test('正文预览使用后台完整邮件内容，实际收件人与不会发送人员分别展示', () => {
  const state = page(() => previewResponse);
  const emailPreview = { subject: '真实邮件主题', text: '第一段。\n\n第二段。\n\n发布人：甲\n办理入口：https://flag.example.com', fromName: '队伍发件人', fromAddress: 'sender@example.com' };
  state.preview.value = { ...previewResponse, total: 2, emailPreview, recipients: [
    { id: 'valid', displayName: '队员甲', email: 'me***@example.com', hasEmail: true },
    { id: 'skipped', displayName: '队员乙', email: null, hasEmail: false },
  ] };
  assert.equal(state.previewEmail.value.text, emailPreview.text); assert.equal(state.previewEmail.value.subject, emailPreview.subject);
  assert.equal(state.previewEmail.value.fromAddress, emailPreview.fromAddress);
  assert.deepEqual(Array.from(state.deliveryRecipients.value, (member) => member.id), ['valid']);
  assert.deepEqual(Array.from(state.skippedRecipients.value, (member) => member.id), ['skipped']);
  state.form.body = '改动正文'; assert.equal(state.preview.value, null);
  assert.equal(state.deliveryRecipients.value.length, 0); assert.equal(state.skippedRecipients.value.length, 0);
});
test('旧预览接口兼容原始正文，收件名单为空时不展示虚假的收件对象', () => {
  const state = page(() => previewResponse); state.context.value = { from: 'sender@example.com' };
  state.preview.value = { ...previewResponse, body: '<b>纯文本正文</b>\n保留换行', emailCount: 0, total: 0 };
  assert.equal(state.previewEmail.value.text, '<b>纯文本正文</b>\n保留换行');
  assert.equal(state.previewEmail.value.fromAddress, 'sender@example.com'); assert.equal(state.deliveryRecipients.value.length, 0);
});
test('生成预览后聚焦正文区域，页面卸载后不再滚动或抢夺焦点', async () => {
  const state = page(() => previewResponse); const actions = [];
  state.previewPanel.value = { scrollIntoView: (options) => actions.push(['scroll', options.block]), focus: () => actions.push(['focus']) };
  await readyPreview(state); await vue.nextTick(); assert.deepEqual(actions, [['scroll', 'start'], ['focus']]);
  const late = deferred(), unmounted = page(() => late.promise);
  unmounted.context.value = { mailEnabled: true }; Object.assign(unmounted.form, { title: '主题', body: '正文', recipientIds: ['member'] });
  unmounted.previewPanel.value = { scrollIntoView: () => assert.fail('Unmounted preview scrolled'), focus: () => assert.fail('Unmounted preview focused') };
  const request = unmounted.buildPreview(); unmounted.hooks.unmount(); late.resolve(previewResponse); await request; await vue.nextTick();
});
test('事项分组后保留唯一来源编号，切换同一队员的请假同步摘要并清除旧发送预览', async () => {
  const state = page(() => previewResponse);
  state.context.value = { mailEnabled: true };
  state.reminders.value = [
    { id: 'first', sourceType: 'LEAVE', label: '同名申请', details: { date: '2026-10-18' } },
    { id: 'second', sourceType: 'LEAVE', label: '同名申请', details: { date: '2026-10-19' } },
    { id: 'borrow', sourceType: 'UNIFORM_REQUEST', label: '借用' },
    { id: 'session', sourceType: 'SESSION', label: '场次' },
  ];
  state.form.kind = 'REMINDER'; state.form.reminder = 'LEAVE:first'; await state.buildPreview();
  assert.deepEqual(Array.from(state.reminderGroups.value, (group) => [group.sourceType, group.items.length]), [['LEAVE', 2], ['UNIFORM_REQUEST', 1]]);
  assert.equal(state.selectedReminder.value.details.date, '2026-10-18'); assert.ok(state.preview.value);
  state.form.reminder = 'LEAVE:second'; assert.equal(state.selectedReminder.value.details.date, '2026-10-19'); assert.equal(state.preview.value, null);
  await state.buildPreview(); assert.equal(state.calls.at(-1).body.sourceId, 'second');
  assert.equal('details' in state.calls.at(-1).body, false);
  state.startComposer('SESSION'); assert.equal(state.selectedReminder.value, undefined);
  assert.deepEqual(Array.from(state.reminderGroups.value, (group) => group.sourceType), ['SESSION']);
});
test('修改已预览内容会清除确认状态，阻止发送旧预览', async () => {
  const state = page(() => previewResponse);
  state.context.value = { mailEnabled: true };
  Object.assign(state.form, { title: '通知', body: '正文', recipientIds: ['member'] }); await vue.nextTick();
  await state.buildPreview(); assert.ok(state.preview.value);
  state.form.body = '修改后的正文'; await vue.nextTick(); assert.equal(state.preview.value, null);
  await state.send(); assert.equal(state.calls.filter((c) => c.endpoint === '/notifications').length, 0);
});
test('网络中断保留提交编号，重试也等待撤销窗口，发送期间不会重复提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const pending = deferred(); let attempts = 0;
  const state = page((endpoint) => {
    if (endpoint === '/notifications/preview') return previewResponse;
    if (endpoint === '/notifications') { attempts++; if (attempts === 1) throw new Error('网络断开'); return pending.promise; }
    return { items: [], hasMore: false };
  });
  state.context.value = { mailEnabled: true };
  Object.assign(state.form, { title: '通知', body: '正文', recipientIds: ['member'] }); await vue.nextTick();
  await state.buildPreview(); state.send(); assert.equal(attempts, 0);
  t.mock.timers.tick(3000); await flushSend(); assert.ok(state.preview.value); assert.match(state.error.value, /网络断开/);
  state.send(); t.mock.timers.tick(2999); assert.equal(attempts, 1);
  t.mock.timers.tick(1); state.send(); assert.equal(attempts, 2);
  const submissions = state.calls.filter((c) => c.endpoint === '/notifications'); assert.deepEqual(submissions[0].body, submissions[1].body);
  pending.resolve({ id: 'notice', message: '已发布' }); await flushSend(); assert.equal(state.preview.value, null); assert.equal(state.busy.value, false);
});

for (const kind of ['NOTICE', 'REMINDER', 'SESSION']) test(`${kind} 邮件满 3 秒才提交一次，倒计时进度与剩余秒数同步`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = page((endpoint) => endpoint === '/notifications/preview' ? previewResponse : endpoint === '/notifications'
    ? { id: 'sent', message: '已提交' } : { items: [], hasMore: false });
  state.reminders.value = [{ id: 'source', sourceType: kind === 'SESSION' ? 'SESSION' : 'LEAVE', label: '来源' }];
  state.form.kind = kind; state.form.reminder = `${kind === 'SESSION' ? 'SESSION' : 'LEAVE'}:source`;
  await readyPreview(state);
  state.send(); assert.equal(sentRequests(state).length, 0); assert.equal(state.sendPending.value, true); assert.equal(state.sendSeconds.value, 3);
  t.mock.timers.tick(1500); assert.ok(state.sendProgress.value >= .49 && state.sendProgress.value <= .51); assert.equal(state.sendSeconds.value, 2);
  t.mock.timers.tick(1499); assert.equal(sentRequests(state).length, 0);
  t.mock.timers.tick(1); assert.equal(sentRequests(state).length, 1); assert.equal(state.sendPending.value, false);
  t.mock.timers.tick(6000); await flushSend(); assert.equal(sentRequests(state).length, 1); assert.equal(state.preview.value, null);
  assert.equal(state.composer.value, true); assert.equal(state.historyOpen.value, false);
  assert.equal(state.calls.some((c) => c.endpoint.includes('?box=sent')), false);
});

test('点击整个倒计时按钮撤销，保留预览，再次确认重新完整等待 3 秒', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = page(() => previewResponse); await readyPreview(state);
  state.send(); t.mock.timers.tick(2000); state.send();
  assert.equal(state.sendPending.value, false); assert.equal(state.sendProgress.value, 0); assert.ok(state.preview.value); assert.match(state.notice.value, /已撤销/);
  t.mock.timers.tick(200); state.send(); t.mock.timers.tick(2999); assert.equal(sentRequests(state).length, 0);
  state.send(); t.mock.timers.tick(6000); assert.equal(sentRequests(state).length, 0);
});

test('定时预约将确认的北京时间传给服务器，改时间会作废旧预览和倒计时', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.parse('2026-12-12T12:00:00+08:00') });
  const state = page((endpoint, options) => endpoint === '/notifications/preview'
    ? { ...previewResponse, scheduledAt: JSON.parse(options.body).scheduledAt }
    : { id: 'scheduled', message: '定时邮件已预约' });
  await readyPreview(state);
  state.form.sendMode = 'SCHEDULED';
  await state.buildPreview();
  assert.match(state.error.value, /计划发送时间/);
  state.form.scheduledLocal = '2026-12-13T07:30';
  await state.buildPreview();
  assert.equal(state.preview.value.scheduledAt, '2026-12-12T23:30:00.000Z');
  state.send();
  t.mock.timers.tick(2999);
  state.form.scheduledLocal = '2026-12-13T08:30';
  assert.equal(state.preview.value, null);
  t.mock.timers.tick(3000);
  assert.equal(sentRequests(state).length, 0);
  await state.buildPreview();
  state.send();
  t.mock.timers.tick(3000);
  await flushSend();
  assert.equal(sentRequests(state).length, 1);
  assert.equal(sentRequests(state)[0].body.scheduledAt, '2026-12-13T00:30:00.000Z');
  assert.match(state.notice.value, /已预约/);
});

test('从发送记录取消预约后刷新详情及列表', async () => {
  let cancelledAt = null;
  const state = page((endpoint) => {
    if (endpoint === '/notifications/scheduled/cancel') {
      cancelledAt = '2026-12-12T13:00:00+08:00';
      return { message: '定时邮件预约已取消' };
    }
    if (endpoint === '/notifications/scheduled') return { id: 'scheduled', canCancel: !cancelledAt, cancelledAt, recipients: [] };
    return { items: [{ id: 'scheduled', cancelledAt }], hasMore: false };
  }, { id: 'scheduled' });
  state.historyOpen.value = true;
  await state.openDetail('scheduled');
  await state.cancelScheduled();
  assert.ok(state.calls.some(({ endpoint }) => endpoint === '/notifications/scheduled/cancel'));
  assert.equal(state.detail.value.canCancel, false);
  assert.equal(state.items.value[0].cancelledAt, cancelledAt);
});

for (const field of ['title', 'body', 'recipientIds', 'reminder']) test(`修改 ${field} 立即撤销倒计时并使旧预览失效`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = page(() => previewResponse); await readyPreview(state); state.send();
  t.mock.timers.tick(2999); state.form[field] = field === 'recipientIds' ? ['other'] : '已修改';
  assert.equal(state.sendPending.value, false); assert.equal(state.preview.value, null);
  t.mock.timers.tick(6000); assert.equal(sentRequests(state).length, 0);
});

for (const exit of ['route', 'history', 'unmount', 'pagehide']) test(`${exit} 取消尚未提交的发送并清理定时器`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = page((endpoint) => endpoint === '/notifications/context'
    ? { canCompose: true, mailEnabled: true, members: [], groups: [] }
    : endpoint === '/notifications/remindable' ? [] : endpoint === '/notifications/preview' ? previewResponse : { items: [], hasMore: false });
  await state.hooks.mounted(); await readyPreview(state); state.send(); t.mock.timers.tick(1000);
  if (exit === 'route') state.route.fullPath = '/notifications?id=another';
  if (exit === 'history') state.openHistory();
  if (exit === 'unmount') state.hooks.unmount();
  if (exit === 'pagehide') state.hooks.pagehide();
  assert.equal(state.sendPending.value, false);
  t.mock.timers.tick(6000); assert.equal(sentRequests(state).length, 0); assert.equal(state.sendProgress.value, 0);
  if (exit === 'unmount') { state.send(); t.mock.timers.tick(3000); assert.equal(sentRequests(state).length, 0); assert.equal(state.hooks.pagehide, undefined); }
});

test('重新预览取消旧倒计时，邮件服务关闭或处于冷却期时不提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const state = page(() => previewResponse); await readyPreview(state); state.send();
  t.mock.timers.tick(1000); await state.buildPreview(); t.mock.timers.tick(3000);
  assert.equal(sentRequests(state).length, 0); assert.equal(state.sendPending.value, false);
  state.send(); state.context.value.mailEnabled = false; t.mock.timers.tick(3000);
  assert.equal(sentRequests(state).length, 0); assert.match(state.error.value, /邮件服务尚未启用/);
  state.context.value.mailEnabled = true; state.preview.value = { ...previewResponse, coolingUntil: '2030-01-01T00:00:00Z' }; state.send();
  t.mock.timers.tick(3000); assert.equal(sentRequests(state).length, 0); assert.equal(state.sendPending.value, false);
});
test('旧列表和旧详情响应不会覆盖较新的请求，离开页面后不再应用迟到响应', async () => {
  const a = deferred(), b = deferred(), c = deferred(), d = deferred(); let list = 0;
  const state = page((endpoint) => endpoint.startsWith('/notifications?') ? (++list === 1 ? a.promise : b.promise) : endpoint.endsWith('/older') ? c.promise : d.promise);
  const first = state.loadList(), second = state.loadList(); b.resolve({ items: [{ id: 'newer' }], hasMore: false }); await second;
  a.resolve({ items: [{ id: 'older' }], hasMore: false }); await first; assert.equal(state.items.value[0].id, 'newer');
  const older = state.openDetail('older'), newer = state.openDetail('newer'); d.resolve({ id: 'newer' }); await newer;
  c.resolve({ id: 'older' }); await older; assert.equal(state.detail.value.id, 'newer');
  const late = deferred(); const unmounted = page(() => late.promise); const loading = unmounted.openDetail('late');
  unmounted.hooks.unmount(); late.resolve({ id: 'late' }); await loading; assert.equal(unmounted.detail.value, null);
});
test('离开页面后初始化响应不会再写入状态或创建轮询定时器', async () => {
  const pending = deferred(); const state = page(() => pending.promise); const mounting = state.hooks.mounted();
  state.hooks.unmount(); pending.resolve({ canCompose: true, members: [] }); await mounting;
  assert.equal(state.context.value, null); assert.equal(state.hooks.timerCreated, undefined);
});

test('进入页面常驻邮件表单，发送记录只在点击后加载与轮询', async () => {
  const state = page((endpoint) => endpoint === '/notifications/context'
    ? { canCompose: true, mailEnabled: true, members: [], groups: [] }
    : endpoint === '/notifications/remindable' ? [] : endpoint === '/notifications/preview' ? previewResponse : { items: [], hasMore: false });
  await state.hooks.mounted();
  assert.equal(state.composer.value, true);
  assert.equal(state.form.kind, 'NOTICE');
  assert.equal(state.historyOpen.value, false);
  state.hooks.poll(); await flushSend();
  assert.equal(state.calls.some((c) => c.endpoint.includes('?box=sent')), false);
  Object.assign(state.form, { title: '邮件主题', body: '邮件正文', recipientIds: ['member'] }); await vue.nextTick();
  await state.buildPreview();
  const draft = state.calls.find((c) => c.endpoint === '/notifications/preview').body;
  assert.equal(draft.title, '邮件主题');
  assert.equal('urgent' in draft, false); assert.equal('email' in draft, false);
  state.openHistory(); await flushSend();
  assert.equal(state.historyOpen.value, true); assert.equal(state.composer.value, true);
  assert.ok(state.calls.some((c) => c.endpoint === '/notifications?box=sent&page=1'));
  const reads = state.calls.length; state.closeHistory(); state.hooks.poll(); await flushSend();
  assert.equal(state.calls.length, reads); assert.equal(state.composer.value, true);
});

test('查看并关闭发送记录保留当前邮件和预览，关闭后旧响应不能覆盖状态', async () => {
  const pendingList = deferred(), pendingDetail = deferred();
  const state = page((endpoint) => endpoint === '/notifications/preview' ? previewResponse : endpoint.includes('?box=sent') ? pendingList.promise : pendingDetail.promise);
  await readyPreview(state); const preview = state.preview.value;
  state.openHistory(); const reading = state.openDetail('old');
  state.closeHistory(); pendingList.resolve({ items: [{ id: 'old' }], hasMore: false }); pendingDetail.resolve({ id: 'old' });
  await reading; await flushSend();
  assert.equal(state.historyOpen.value, false); assert.equal(state.composer.value, true);
  assert.equal(state.form.title, '通知'); assert.equal(state.form.body, '正文'); assert.equal(state.preview.value, preview);
  assert.equal(state.detail.value, null); assert.equal(state.items.value.length, 0);
});

test('发送记录旧链接直接打开历史弹窗，关闭时不重置编辑器且保留其他参数', async () => {
  const state = page((endpoint) => endpoint === '/notifications/context' ? { canCompose: true, mailEnabled: true, members: [], groups: [] }
    : endpoint === '/notifications/remindable' ? [] : endpoint === '/notifications/old' ? { id: 'old', recipients: [] } : { items: [], hasMore: false }, { id: 'old', keep: 'yes' });
  await state.hooks.mounted(); await flushSend();
  assert.equal(state.composer.value, true); assert.equal(state.historyOpen.value, true); assert.equal(state.detail.value.id, 'old');
  assert.equal(state.navigations.length, 0);
  state.form.title = '继续编辑'; let prevented = false;
  state.historyKeydown({ key: 'Escape', preventDefault() { prevented = true; } }); await flushSend();
  assert.equal(prevented, true); assert.equal(state.historyOpen.value, false); assert.equal(state.form.title, '继续编辑');
  assert.equal(state.navigations[0].path, '/notifications'); assert.equal(state.navigations[0].query.keep, 'yes'); assert.equal('id' in state.navigations[0].query, false);
});

test('邮件服务未启用时阻止预览和发送，不回退为站内通知', async () => {
  const state = page(() => previewResponse);
  state.context.value = { mailEnabled: false };
  Object.assign(state.form, { title: '邮件主题', body: '邮件正文', recipientIds: ['member'] }); await vue.nextTick();
  await state.buildPreview(); await state.send();
  assert.equal(state.calls.length, 0); assert.match(state.error.value, /邮件服务尚未启用/);
});

test('有发布权限但无普通群发范围的人员可从场次链接直接预览提醒，收件人由后台确定', async () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const state = page((endpoint) => endpoint === '/notifications/context'
    ? {canCompose:false,canNotifySessions:true,mailEnabled:true,members:[],groups:[]}
    : endpoint.startsWith('/notifications/remindable') ? [{id,sourceType:'SESSION',label:'测试场次'}]
      : endpoint === '/notifications/preview' ? previewResponse : {items:[],hasMore:false}, {sourceType:'SESSION',sourceId:id});
  await state.hooks.mounted(); assert.equal(state.form.kind,'SESSION'); assert.equal(state.composer.value,true);
  assert.equal(state.form.reminder,`SESSION:${id}`);
  assert.ok(state.calls.some(c=>c.endpoint===`/notifications/remindable?sessionId=${id}`));
  state.form.dueAt='2020-01-01T12:00'; state.form.recipientIds=['不能自行指定'];
  await state.buildPreview();
  assert.deepEqual(state.calls.find(c=>c.endpoint==='/notifications/preview').body,{sourceType:'SESSION',sourceId:id});
});

test('场次提醒与审批催办分开选取来源，切换后清除不适用的旧选择', async () => {
  const state=page(()=>({items:[],hasMore:false}));
  state.reminders.value=[{id:'one',sourceType:'SESSION',label:'场次'},{id:'two',sourceType:'LEAVE',label:'请假'}];
  state.form.reminder='SESSION:one'; state.startComposer('SESSION');
  assert.deepEqual(Array.from(state.availableReminders.value,r=>r.id),['one']);
  state.startComposer('REMINDER'); assert.equal(state.form.reminder,'');
  assert.deepEqual(Array.from(state.availableReminders.value,r=>r.id),['two']);
});

test('无发布权限的账号不能从链接打开场次提醒表单', async () => {
  const state=page(endpoint=>endpoint==='/notifications/context'?{canCompose:false,canNotifySessions:false,members:[],groups:[]}
    :endpoint.startsWith('/notifications/remindable')?[]:{items:[],hasMore:false},{sourceType:'SESSION',sourceId:'one'});
  await state.hooks.mounted(); assert.equal(state.composer.value,false); assert.match(state.error.value,/没有发布训练和任务的权限/);
});

test('场次发送记录返回对应考勤，普通事项仍使用原有页面链接', () => {
  assert.equal(output.notificationSourceLink('SESSION','session-a'),'/attendance?sessionId=session-a');
  assert.equal(output.notificationSourceLink('LEAVE','leave-a'),'/leaves');
});
