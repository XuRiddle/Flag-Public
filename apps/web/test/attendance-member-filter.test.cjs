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

const source = readFileSync(path.join(__dirname, '../src/views/AttendanceView.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AttendanceView.vue', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node))
  .map((node) => node.getText(ast)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup(api = async () => ({}), { route = { query: {} }, replace = () => {} } = {}) {
  const context = vm.createContext({
    ...attendanceNavigation,
    matchesMemberCategory: memberProfile.matchesMemberCategory,
    computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch,
    onMounted: () => {}, onBeforeUnmount: () => {},
    isObserver: vue.ref(false), hasCapability: () => true, useRoute: () => route, useRouter: () => ({ push: () => {}, replace }),
    displayAccountId: (value) => value, api, setTimeout, clearTimeout, setInterval, clearInterval,
    Date, Math, Object, Error,
  });
  vm.runInContext(`${code}\nthis.subject = { members, memberSearch, memberStatusFilter, visibleMembers, leaveCount, exceptionCount, sessions, historySessions, cancelledSessions, filteredSessions, filteredHistorySessions, filteredCancelledSessions, filters, showHistory, historySessionId, loadSessions, selectedId, selected, toggleMemberStatusFilter, selectSession, saveAttendance, canEmailSelected, unsavedAttendanceStatus, trainingCategory, setAllPresent };`, context);
  return context.subject;
}

const person = (id, name, status, memberType = 'formal') => ({
  id, username: `2026000${id}`, displayName: name, memberType,
  attendanceStatus: status, savedStatus: status, notes: '', savedNotes: '', hasApprovedLeave: status === 'LEAVE_APPROVED',
});

test('训练按预备役和正式役分别统计，批量出勤只修改所选类别', () => {
  const state = setup();
  state.selected.value = { id: 'mixed', status: 'OPEN', semesterStatus: 'ACTIVE', sessionType: 'TRAINING' };
  state.members.value = [
    person(1, '预备役甲', 'ABSENT', 'reserve_first'),
    person(2, '预备役乙', 'LEAVE_APPROVED', 'reserve_second'),
    person(3, '正式役甲', 'ABSENT'),
    person(4, '留队甲', 'PRESENT', 'retained'),
  ];
  state.trainingCategory.value = 'reserve';
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => member.id), [1, 2]);
  assert.equal(state.leaveCount.value, 1);
  assert.equal(state.exceptionCount.value, 1);
  state.setAllPresent();
  assert.deepEqual(Array.from(state.members.value, (member) => member.attendanceStatus),
    ['PRESENT', 'LEAVE_APPROVED', 'ABSENT', 'PRESENT']);
  state.trainingCategory.value = 'formal';
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => member.id), [3]);
  assert.equal(state.leaveCount.value, 0);
  assert.equal(state.exceptionCount.value, 1);
  state.trainingCategory.value = '';
  assert.equal(state.visibleMembers.value.length, 4);
  state.trainingCategory.value = 'reserve';
  state.selected.value.sessionType = 'TASK';
  assert.equal(state.visibleMembers.value.length, 4);
});

test('保存一类训练只发该类别并保留其他类别草稿，封账使用整场名单', async () => {
  const calls = [];
  const session = { id: 'mixed', status: 'CLOSED', semesterStatus: 'ACTIVE', sessionType: 'TRAINING', revision: 1 };
  const rows = [
    person(1, '预备役甲', 'PRESENT', 'reserve_first'),
    person(2, '正式役甲', 'PRESENT'),
    person(3, '正式役乙', 'PRESENT'),
  ];
  const state = setup(async (endpoint, options) => {
    if (options?.method === 'PUT') {
      const payload = JSON.parse(options.body);
      calls.push(payload);
      for (const input of payload.records) {
        const saved = rows.find((member) => member.id === input.userId);
        saved.attendanceStatus = input.status;
        saved.notes = input.notes ?? '';
      }
      if (calls.length === 1) rows[2].attendanceStatus = 'EXPLAINED_LATE';
      session.revision++;
      return { message: '已保存' };
    }
    if (endpoint === '/attendance/sessions') return [session];
    if (endpoint === '/attendance/sessions/history' || endpoint === '/attendance/sessions/cancelled') return [];
    if (endpoint === '/attendance/scheduling-context') return { semester: null };
    return { session: { ...session }, members: rows.map((row) => ({ ...row })), options: [] };
  }, { route: { name: 'training-attendance', meta: { attendanceType: 'TRAINING' }, query: {} } });

  await state.selectSession(session.id);
  state.members.value[0].attendanceStatus = 'ABSENT';
  state.members.value[1].attendanceStatus = 'EARLY_LEAVE';
  state.members.value[1].notes = '正式役状态和备注草稿';
  state.members.value[2].notes = '正式役备注草稿';
  state.trainingCategory.value = 'reserve';
  await state.saveAttendance();
  assert.deepEqual(calls[0].records, [{ userId: 1, status: 'ABSENT' }]);
  assert.equal(rows[1].attendanceStatus, 'PRESENT');
  assert.equal(rows[1].notes, '');
  assert.equal(state.selected.value.revision, 2);
  state.trainingCategory.value = 'formal';
  assert.deepEqual(Array.from(state.visibleMembers.value, (member) => [member.attendanceStatus, member.notes]), [
    ['EARLY_LEAVE', '正式役状态和备注草稿'], ['EXPLAINED_LATE', '正式役备注草稿'],
  ]);
  await state.saveAttendance(false, true);
  assert.equal(calls[1].expectedRevision, 2);
  assert.equal(calls[1].finalizeSession, true);
  assert.deepEqual(calls[1].records.map(({ userId }) => userId), [1, 2, 3]);
});

test('已封账任务和训练均从当前列表移出，旧场次链接进入历史并预选原场次', async () => {
  const task = { id: 'task', sessionType: 'TASK', trainingPeriod: 'TASK', finalizedAt: '2026-10-17T00:00:00Z' };
  const automatic = { id: 'automatic', sessionType: 'TRAINING', trainingPeriod: 'WEEKDAY', finalizedAt: '2026-10-17T00:00:00Z' };
  const open = { id: 'open', sessionType: 'TASK', sessionDate: '2026-10-18', finalizedAt: null };
  const state = setup(async (endpoint) => endpoint === '/attendance/sessions' ? [open, task, { ...automatic, finalizedAt: null }]
    : endpoint === '/attendance/sessions/history' ? [task, automatic] : endpoint === '/attendance/sessions/cancelled' ? []
      : endpoint === '/attendance/scheduling-context' ? { semester: null } : { session: open, members: [], options: [] });
  await state.loadSessions('task');
  assert.deepEqual(Array.from(state.sessions.value, (item) => item.id), ['open']);
  assert.equal(state.historySessions.value.length, 2); assert.equal(state.showHistory.value, true); assert.equal(state.historySessionId.value, 'task');
});

const mixedAttendance = {
  '/attendance/sessions': [
    { id: 'training-new', sessionType: 'TRAINING', trainingPeriod: 'WEEKDAY', sessionDate: '2026-11-23' },
    { id: 'task-new', sessionType: 'TASK', trainingPeriod: 'TASK', sessionDate: '2026-11-24', taskSize: 'LARGE' },
  ],
  '/attendance/sessions/history': [
    { id: 'training-done', sessionType: 'TRAINING', trainingPeriod: 'SPECIAL', sessionDate: '2026-11-20' },
    { id: 'task-legacy', sessionType: 'TASK', trainingPeriod: 'TASK', sessionDate: '2026-11-21', taskSize: null },
  ],
  '/attendance/sessions/cancelled': [
    { id: 'training-cancelled', sessionType: 'TRAINING', trainingPeriod: 'WEEKEND', sessionDate: '2026-11-15' },
    { id: 'task-cancelled', sessionType: 'TASK', trainingPeriod: 'TASK', sessionDate: '2026-11-16', taskSize: 'SMALL' },
  ],
  '/attendance/scheduling-context': { semester: null, squadrons: [], groups: [] },
};
const readMixed = async (endpoint) => mixedAttendance[endpoint] ?? {
  session: mixedAttendance['/attendance/sessions'].find((item) => endpoint.endsWith('/' + item.id)), members: [], options: [],
};

test('两个考勤页只保存各自类型的在办场次、封账历史与取消档案', async () => {
  for (const [type, prefix] of [['TRAINING', 'training'], ['TASK', 'task']]) {
    const state = setup(readMixed, { route: { name: prefix + '-attendance', meta: { attendanceType: type }, query: {} } });
    await state.loadSessions();
    assert.equal(state.sessions.value.length, 1);
    assert.equal(state.selected.value.id, prefix + '-new');
    assert.ok(state.historySessions.value.every((item) => item.id.startsWith(prefix + '-')));
    assert.ok(state.cancelledSessions.value.every((item) => item.id.startsWith(prefix + '-')));
    if (type === 'TASK') {
      state.filters.taskSize = 'UNSIZED';
      assert.equal(state.filteredSessions.value.length, 0);
      assert.equal(state.filteredHistorySessions.value[0].id, 'task-legacy');
      assert.equal(state.filteredCancelledSessions.value.length, 0);
      state.filters.taskSize = 'SMALL';
      assert.equal(state.filteredCancelledSessions.value[0].id, 'task-cancelled');
    }
    await vue.nextTick();
  }
});

test('旧链接按历史或取消记录分流，错页链接也不会先读取另一类型的人员名单', async () => {
  for (const [routeName, id] of [['attendance', 'task-legacy'], ['training-attendance', 'task-cancelled']]) {
    const read = [], redirects = [];
    const state = setup(async (endpoint) => { read.push(endpoint); return readMixed(endpoint); }, {
      route: { name: routeName, meta: routeName === 'attendance' ? {} : { attendanceType: 'TRAINING' }, query: { sessionId: id }, hash: '' },
      replace: (location) => redirects.push(JSON.parse(JSON.stringify(location))),
    });
    await state.loadSessions(id);
    assert.deepEqual(redirects, [{ name: 'task-attendance', query: { sessionId: id }, hash: '' }]);
    assert.ok(!read.some((endpoint) => endpoint.endsWith('/' + id)));
    assert.equal(state.sessions.value.length, 0);
  }
});

test('场次邮件入口仅供未结束场次使用，未保存的请假状态必须先保存', () => {
  const state=setup();
  state.selected.value={id:'one',status:'OPEN',semesterStatus:'ACTIVE',sessionDate:'2099-01-01',finalizedAt:null};
  state.members.value=[person(1,'队员','PRESENT')];
  assert.equal(state.canEmailSelected.value,true); assert.equal(state.unsavedAttendanceStatus.value,false);
  state.members.value[0].attendanceStatus='LEAVE_SICK'; assert.equal(state.unsavedAttendanceStatus.value,true);
  state.members.value[0].savedStatus='LEAVE_SICK'; assert.equal(state.unsavedAttendanceStatus.value,false);
  state.selected.value.status='CANCELLED'; assert.equal(state.canEmailSelected.value,false);
  state.selected.value.status='CLOSED'; assert.equal(state.canEmailSelected.value,false);
  state.selected.value.status='OPEN'; state.selected.value.sessionDate='2000-01-01'; assert.equal(state.canEmailSelected.value,false);
});

test('搜索与请假、异常卡片组合筛选当前草稿，再次点击恢复全员', () => {
  const state = setup();
  state.members.value = [person(1, '张甲', 'PRESENT'), person(2, '李乙', 'LEAVE_APPROVED'), person(3, '王丙', 'ABSENT')];
  assert.equal(state.leaveCount.value, 1);
  assert.equal(state.exceptionCount.value, 1);
  state.toggleMemberStatusFilter('leave');
  assert.deepEqual(state.visibleMembers.value.map((item) => item.id), [2]);
  state.memberSearch.value = '20260003';
  assert.equal(state.visibleMembers.value.length, 0);
  state.memberSearch.value = '李乙';
  assert.deepEqual(state.visibleMembers.value.map((item) => item.id), [2]);
  state.members.value[1].attendanceStatus = 'PRESENT';
  assert.equal(state.leaveCount.value, 0);
  assert.equal(state.visibleMembers.value.length, 0);
  state.toggleMemberStatusFilter('leave');
  assert.equal(state.memberStatusFilter.value, null);
  assert.deepEqual(state.visibleMembers.value.map((item) => item.id), [2]);
  state.memberSearch.value = '';
  state.toggleMemberStatusFilter('exception');
  assert.deepEqual(state.visibleMembers.value.map((item) => item.id), [3]);
  state.toggleMemberStatusFilter('exception');
  assert.equal(state.visibleMembers.value.length, 3);
});

test('筛选不丢失其他队员的保存数据，切换训练场次后清空搜索与筛选', async () => {
  const calls = [];
  const rows = [person(1, '张甲', 'PRESENT'), person(2, '李乙', 'LEAVE_APPROVED'), person(3, '王丙', 'ABSENT')];
  const state = setup(async (endpoint, options) => {
    if (options?.method === 'PUT') {
      calls.push({ endpoint, body: JSON.parse(options.body) });
      return { message: '已保存' };
    }
    if (endpoint === '/attendance/sessions') return [{ id: 'first' }, { id: 'second' }];
    if (endpoint === '/attendance/sessions/history' || endpoint === '/attendance/sessions/cancelled') return [];
    if (endpoint === '/attendance/scheduling-context') return { semester: null, squadrons: [] };
    return { session: { id: endpoint.split('/').at(-1), status: 'OPEN', semesterStatus: 'ACTIVE', sessionType: 'TRAINING', revision: 1 }, members: rows, options: [] };
  });
  state.selectedId.value = 'first';
  state.selected.value = { id: 'first', status: 'OPEN', semesterStatus: 'ACTIVE', sessionType: 'TRAINING', revision: 1 };
  state.members.value = rows;
  state.memberSearch.value = '李乙';
  state.toggleMemberStatusFilter('leave');
  await state.saveAttendance(false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.records.length, 3);
  assert.equal(state.memberStatusFilter.value, 'leave');
  assert.equal(state.memberSearch.value, '李乙');
  await state.selectSession('second');
  assert.equal(state.memberSearch.value, '');
  assert.equal(state.memberStatusFilter.value, null);
  assert.equal(state.visibleMembers.value.length, 3);
});
