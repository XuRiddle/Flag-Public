const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
function fixture(respond) {
  const script = readFileSync(path.resolve(__dirname, '../src/components/SquadMembershipPanel.vue'), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const calls = [], emitted = [], hooks = {}, scope = vue.effectScope();
  const sandbox = vm.createContext({ ...vue, Error, Intl, Date, encodeURIComponent,
    onMounted: fn => hooks.mount = fn, onUnmounted: fn => hooks.unmount = fn,
    defineEmits: () => (...args) => emitted.push(args),
    window: { setInterval, clearInterval },
    document: { activeElement: null },
    api: async (url, options) => { calls.push({ url, options }); return respond(url, options); },
  });
  scope.run(() => vm.runInContext(ts.transpileModule(script + '\nthis.state={assignmentSquad,assignmentNote,candidates,saving,notice,error,openAssignment,closeAssignment,searchCandidates,assignMember};',
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, sandbox));
  return { ...sandbox.state, calls, emitted, stop: () => { hooks.unmount(); scope.stop(); } };
}
const squad = { id: 'squad-a', name: '甲分队' }, candidate = { id: 'reserve-a', currentSquadId: null, currentSquadName: null };

test('直接配置只提交一次，等待写入时不能关闭，完成后刷新名单与父页面', async () => {
  let finish, assigned = false;
  const state = fixture((url, options) => {
    if (options) return new Promise(resolve => { finish = () => { assigned = true; resolve({ message: '立即入队成功' }); }; });
    if (url.includes('/candidates')) return [{ ...candidate, currentSquadId: assigned ? squad.id : null }];
    return { managedSquads: [] };
  });
  await state.openAssignment(squad); state.assignmentNote.value = ' 手动配置 ';
  const pending = state.assignMember(candidate); await state.assignMember(candidate); state.closeAssignment();
  assert.equal(state.assignmentSquad.value.id, squad.id);
  const writes = state.calls.filter(call => call.options); assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/squad-memberships/squads/squad-a/members');
  assert.deepEqual(JSON.parse(writes[0].options.body), { userId: 'reserve-a', note: '手动配置' });
  finish(); await pending;
  assert.equal(state.notice.value, '立即入队成功'); assert.equal(state.candidates.value[0].currentSquadId, squad.id);
  assert.ok(state.emitted.some(event => event[0] === 'changed')); state.closeAssignment(); assert.equal(state.assignmentSquad.value, null); state.stop();
});
test('直接配置失败保留窗口与候选队员，显示接口原因，不误标记为已入队', async () => {
  const state = fixture((url, options) => { if (options) throw new Error('该分队不在你的管理范围内'); return [candidate]; });
  await state.openAssignment(squad); await state.assignMember(candidate);
  assert.equal(state.assignmentSquad.value.id, squad.id); assert.equal(state.candidates.value[0].currentSquadId, null);
  assert.match(state.error.value, /管理范围/); assert.equal(state.saving.value, false); state.stop();
});
test('切换或关闭配置窗口后，旧搜索响应不能覆盖新分队的名单', async () => {
  const pending = [];
  const state = fixture(() => new Promise(resolve => pending.push(resolve)));
  const first = state.openAssignment(squad); state.closeAssignment();
  const second = state.openAssignment({ id: 'squad-b', name: '乙分队' });
  pending[1]([{ id: 'member-b' }]); await second;
  pending[0]([{ id: 'member-a' }]); await first;
  assert.equal(state.assignmentSquad.value.id, 'squad-b'); assert.equal(state.candidates.value[0].id, 'member-b');
  state.stop();
});
