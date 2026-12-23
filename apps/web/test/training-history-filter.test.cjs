const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
const attendanceNavigation = {};
new Function('exports', ts.transpileModule(readFileSync(path.join(__dirname, '../src/attendance-navigation.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(attendanceNavigation);
const memberProfile = {};
new Function('exports', ts.transpileModule(readFileSync(path.join(__dirname, '../src/member-profile.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(memberProfile);

const source = readFileSync(path.join(__dirname, '../src/components/TrainingHistoryDialog.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('TrainingHistoryDialog.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node))
  .map((node) => node.getText(ast)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup(details, overrides = {}) {
  const props = vue.reactive({ sessions: [{ id: 'first' }, { id: 'second' }], filters: {}, squadrons: [], totalCount: 2, ...overrides });
  const emitted = [], mounted = [], unmount = [];
  const context = vm.createContext({
    ...attendanceNavigation,
    matchesMemberCategory: memberProfile.matchesMemberCategory,
    computed: vue.computed, ref: vue.ref, watch: vue.watch,
    nextTick: vue.nextTick, onMounted: (fn) => mounted.push(fn), onBeforeUnmount: (fn) => unmount.push(fn),
    defineProps: () => props, defineEmits: () => (...args) => emitted.push(args),
    api: async (endpoint) => typeof details === 'function' ? details(endpoint) : details[endpoint.split('/').at(-1)],
    displayAccountId: (value) => value, document: { activeElement: null }, HTMLElement: class {}, Error,
    trainingPeriodLabels: { WEEKDAY: '小训练', WEEKEND: '大训练', SPECIAL: '特殊训练' }, taskSizeLabels: { LARGE: '大任务', SMALL: '小任务' },
  });
  vm.runInContext(`${code}\nthis.subject = { props, detail, selectedId, statusFilter, leaveCount, exceptionCount, visibleMembers, toggleStatusFilter, selectSession, periodLabel, cancelledArchive, canDeleteCancelled, deleteSession, error, loading, trainingCategory };`, context);
  return { ...context.subject, emitted, mounted, unmount };
}

const person = (id, status, memberType = 'formal') => ({
  id, username: `2026000${id}`, displayName: `队员${id}`, attendanceStatus: status, notes: null, memberType,
});

test('封账训练沿用初始队员类别，可切换两类名单并分别统计', async () => {
  const state = setup({
    first: {
      session: { id: 'first', sessionType: 'TRAINING' }, options: [],
      members: [person(1, 'PRESENT', 'reserve_first'), person(2, 'LEAVE_SICK', 'reserve_second'), person(3, 'ABSENT')],
    },
  }, { initialTrainingCategory: 'formal' });
  await state.selectSession('first');
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => member.id), [3]);
  assert.equal(state.leaveCount.value, 0);
  assert.equal(state.exceptionCount.value, 1);
  state.trainingCategory.value = 'reserve';
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => member.id), [1, 2]);
  assert.equal(state.leaveCount.value, 1);
  assert.equal(state.exceptionCount.value, 0);
  state.toggleStatusFilter('leave');
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => member.id), [2]);
});

test('封账任务历史按任务大小展示并可读取冻结考勤，任务类型筛选保留原值', async () => {
  const task = { id: 'first', sessionType: 'TASK', trainingPeriod: 'TASK', taskSize: 'SMALL', finalizedAt: '2026-10-17' };
  const state = setup({ first: { session: task, members: [person(1, 'PRESENT')], options: [] } },
    { initialSessionId: 'first', sessions: [], listLoading: true });
  for (const fn of state.mounted) await fn();
  assert.equal(state.selectedId.value, '');
  state.props.sessions = [task];
  state.props.listLoading = false;
  await new Promise(setImmediate);
  assert.equal(state.selectedId.value, 'first'); assert.equal(state.detail.value.members.length, 1);
  assert.equal(state.periodLabel(task), '小任务'); assert.equal(state.periodLabel({ ...task, taskSize: 'LARGE' }), '大任务');
  assert.equal(state.periodLabel({ ...task, taskSize: null }), '任务'); assert.equal(state.periodLabel({ trainingPeriod: 'WEEKDAY' }), '小训练');
});

test('封账场次按保存状态统计，点击请假和异常可筛选、再次点击恢复', async () => {
  const state = setup({
    first: {
      session: { id: 'first' }, options: [],
      members: [person(1, 'PRESENT'), person(2, 'LEAVE_APPROVED'), person(3, 'LEAVE_PERSONAL'),
        person(4, 'LEAVE_SICK'), person(5, 'UNEXCUSED_LATE'), person(6, 'ABSENT')],
    },
    second: { session: { id: 'second' }, options: [], members: [person(7, 'PRESENT'), person(8, 'EARLY_LEAVE')] },
  });

  await state.selectSession('first');
  assert.equal(state.detail.value.members.length, 6);
  assert.equal(state.leaveCount.value, 3);
  assert.equal(state.exceptionCount.value, 2);

  state.toggleStatusFilter('leave');
  assert.deepEqual(state.visibleMembers.value.map((member) => member.id), [2, 3, 4]);
  state.toggleStatusFilter('leave');
  assert.equal(state.visibleMembers.value.length, 6);

  state.toggleStatusFilter('exception');
  assert.deepEqual(state.visibleMembers.value.map((member) => member.id), [5, 6]);
  await state.selectSession('second');
  assert.equal(state.statusFilter.value, null);
  assert.equal(state.leaveCount.value, 0);
  assert.equal(state.exceptionCount.value, 1);
  assert.equal(state.visibleMembers.value.length, 2);

  state.toggleStatusFilter('leave');
  assert.equal(state.visibleMembers.value.length, 0);
  state.toggleStatusFilter('exception');
  assert.deepEqual(state.visibleMembers.value.map((member) => member.id), [8]);

  state.props.sessions = [{ id: 'first' }];
  await vue.nextTick();
  assert.equal(state.selectedId.value, '');
  assert.equal(state.statusFilter.value, null);
  assert.equal(state.detail.value, null);
});

test('取消存档按原场次链接加载取消详情，可管理的未封账训练和任务允许进入抹除预览', async () => {
  const session = { id: 'first', sessionType: 'TRAINING', status: 'CANCELLED', semesterStatus: 'ACTIVE', finalizedAt: null,
    cancellationReason: '天气原因', cancelledAt: '2026-10-15T09:33:51.000Z', cancelledByName: '负责人' };
  const state = setup({ first: { session, members: [], options: [] } }, { kind: 'cancelled', initialSessionId: 'first', canManage: true });
  for (const fn of state.mounted) await fn();
  await vue.nextTick();
  assert.equal(state.cancelledArchive.value, true);
  assert.equal(state.selectedId.value, 'first');
  assert.equal(state.detail.value.session.cancellationReason, '天气原因');
  assert.equal(state.canDeleteCancelled.value, true);
  state.deleteSession();
  assert.equal(state.emitted.length, 1);
  assert.equal(state.emitted[0][0], 'delete-session');
  assert.equal(state.emitted[0][1].id, 'first');
  for (const patch of [{ semesterStatus: 'CLOSED' }, { semesterStatus: 'DRAFT' }, { finalizedAt: '2026-10-15' }, { status: 'CLOSED' }]) {
    state.detail.value = { session: { ...session, ...patch }, members: [], options: [] };
    assert.equal(state.canDeleteCancelled.value, false);
    state.deleteSession();
    assert.equal(state.emitted.length, 1);
  }
  state.detail.value = { session: { ...session, sessionType: 'TASK', semesterStatus: 'REVIEW' }, members: [], options: [] };
  assert.equal(state.canDeleteCancelled.value, true);
  state.deleteSession();
  assert.equal(state.emitted[1][1].sessionType, 'TASK');
  state.props.canManage = false;
  assert.equal(state.canDeleteCancelled.value, false);
  state.deleteSession(); assert.equal(state.emitted.length, 2);
});

test('取消存档加载失败可重试，筛选移出或关闭弹窗后过期响应不能重现详情', async () => {
  let finish, fail = true;
  const state = setup(() => {
    if (fail) throw new Error('连接中断');
    return new Promise((resolve) => { finish = resolve; });
  }, { kind: 'cancelled' });
  await state.selectSession('first');
  assert.equal(state.error.value, '连接中断');
  assert.equal(state.loading.value, false);
  fail = false;
  const pending = state.selectSession('first');
  assert.equal(state.error.value, '');
  state.props.sessions = [{ id: 'second' }]; await vue.nextTick();
  finish({ session: { id: 'first', status: 'CANCELLED' }, members: [], options: [] }); await pending;
  assert.equal(state.detail.value, null); assert.equal(state.selectedId.value, '');
  const closing = state.selectSession('second');
  state.unmount.forEach((fn) => fn());
  finish({ session: { id: 'second', status: 'CANCELLED' }, members: [], options: [] }); await closing;
  assert.equal(state.detail.value, null);
});
