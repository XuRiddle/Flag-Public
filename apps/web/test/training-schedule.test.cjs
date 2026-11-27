const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
function loadTs(filename) {
  const exports = {};
  new Function('exports', 'require', ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText)(exports,
    (name) => name.startsWith('.') ? loadTs(path.resolve(path.dirname(filename), name + '.ts')) : require(name));
  return exports;
}
const access = loadTs(path.resolve(__dirname, '../src/view-access.ts'));
const schedule = loadTs(path.resolve(__dirname, '../src/training-schedule.ts'));
test('成员排期按实际发布能力隐藏，开发者级别例外，参观者和未登录账号不开放', () => {
  for (const role of ['member', 'leader', 'admin']) {
    assert.equal(access.canViewTrainingSchedule({ role, capabilities: [] }), true);
    assert.equal(access.canViewTrainingSchedule({ role, capabilities: ['attendance.manage'] }), false);
    assert.equal(access.canViewTrainingSchedule({ role, capabilities: ['attendance.manage'], systemAccessLevel: 'DEVELOPER' }), true);
  }
  assert.equal(access.canViewTrainingSchedule(null), false);
  assert.equal(access.canViewTrainingSchedule({ role: 'observer', systemAccessLevel: 'DEVELOPER' }), false);
  assert.equal(access.isSystemDeveloper({ displayName: '【开发者】', role: 'admin' }), false);
});
test('全队与本人、日期、类型及地点组织筛选组合使用，同日不同场次各自保留', () => {
  const items = [
    { id: 'a', name: '晨练', sessionType: 'TRAINING', sessionDate: '2026-11-01', isParticipant: true, targetGroupName: '市赛组' },
    { id: 'b', name: '晨练', sessionType: 'TRAINING', sessionDate: '2026-11-01', isParticipant: false, location: '体育场' },
    { id: 'c', name: '升旗任务', sessionType: 'TASK', sessionDate: '2026-11-02', isParticipant: true },
  ];
  const base = { from: '', to: '', type: '', mine: false, search: '' };
  assert.deepEqual(schedule.filterSchedule(items, base).map(x => x.id), ['a', 'b', 'c']);
  assert.deepEqual(schedule.filterSchedule(items, { ...base, mine: true }).map(x => x.id), ['a', 'c']);
  assert.deepEqual(schedule.filterSchedule(items, { ...base, from: '2026-11-02', type: 'TASK' }).map(x => x.id), ['c']);
  assert.deepEqual(schedule.filterSchedule(items, { ...base, search: ' 体育场 ' }).map(x => x.id), ['b']);
  assert.deepEqual(schedule.filterSchedule(items, { ...base, search: '市赛' }).map(x => x.id), ['a']);
  assert.equal(schedule.filterSchedule(items, { ...base, from: '2026-11-03', to: '2026-11-01' }).length, 0);
  assert.equal(schedule.scheduleTime('2026-10-31T23:00:00Z'), '07:00');
});
function leaveDialog(respond, training = { id: 'training' }) {
  const calls = [], emitted = [], hooks = {}, scope = vue.effectScope();
  const script = readFileSync(path.resolve(__dirname, '../src/components/ScheduleLeaveDialog.vue'), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const sandbox = vm.createContext({ ...vue, ...schedule, JSON, Error, encodeURIComponent,
    defineProps: () => ({ training }), defineEmits: () => (...args) => emitted.push(args),
    onMounted: f => hooks.mount = f, onBeforeUnmount: f => hooks.unmount = f,
    api: async (url, options) => { calls.push({ url, options }); return respond(url, options); },
  });
  scope.run(() => vm.runInContext(ts.transpileModule(script + '\nthis.state = { load,submit,reason,leaveType,available,loading,saving,error,routing };', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, sandbox));
  return { ...sandbox.state, calls, emitted, stop: () => { hooks.unmount(); scope.stop(); } };
}
const route = { available: true, eligibleApproverNames: ['分队长'], routingLabel: '分队长' };
test('排期请假重新核对本场可请假资格和路由，提交绑定唯一场次，重复点击只提交一次', async () => {
  let finish;
  const dialog = leaveDialog((url) => url.includes('training-options') ? [{ id: 'training' }] : url.includes('routing-context') ? route : new Promise(resolve => finish = resolve));
  await dialog.load(); dialog.reason.value = ' 课程考试需要请假 ';
  const sending = dialog.submit(); await dialog.submit();
  assert.equal(dialog.calls.filter(x => x.options?.method === 'POST').length, 1);
  assert.deepEqual(JSON.parse(dialog.calls.at(-1).options.body), { trainingSessionId: 'training', leaveType: 'PRIVATE', reason: '课程考试需要请假' });
  finish({ message: '申请已提交' }); await sending;
  assert.deepEqual(Array.from(dialog.emitted[0]), ['submitted', '申请已提交']); dialog.stop();
});
test('过期资格、路由失败或空白原因不会提交；卸载后的迟到响应不更新界面', async () => {
  const missing = leaveDialog(url => url.includes('training-options') ? [] : route);
  await missing.load(); missing.reason.value = '不能错误提交'; await missing.submit(); assert.equal(missing.calls.length, 2); assert.equal(missing.available.value, false); missing.stop();
  const failed = leaveDialog(() => { throw new Error('安排已取消'); }); await failed.load(); await failed.submit(); assert.match(failed.error.value, /安排已取消/); failed.stop();
  const blank = leaveDialog(url => url.includes('training-options') ? [{ id: 'training' }] : route); await blank.load(); blank.reason.value = '   '; await blank.submit(); assert.match(blank.error.value, /4 至 500/); assert.equal(blank.calls.length, 2); blank.stop();
  const pending = [];
  const late = leaveDialog(() => new Promise(resolve => pending.push(resolve))); const loading = late.load(); late.stop(); pending[0]([{ id: 'training' }]); pending[1](route); await loading; assert.equal(late.available.value, false);
});
