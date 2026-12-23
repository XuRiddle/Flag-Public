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

function setup(api = async () => ({}), { route = { query: {} }, replace = () => {}, confirm } = {}) {
  const context = vm.createContext({
    ...attendanceNavigation,
    matchesMemberCategory: memberProfile.matchesMemberCategory,
    computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch,
    onMounted: () => {}, onBeforeUnmount: () => {},
    isObserver: vue.ref(false), hasCapability: () => true, useRoute: () => route, useRouter: () => ({ push: () => {}, replace }),
    displayAccountId: (value) => value, api, setTimeout, clearTimeout, setInterval, clearInterval,
    Date, Math, Object, Error, window: { confirm },
    ApiError: class extends Error { constructor(message, status) { super(message); this.status = status; } },
  });
  vm.runInContext(`${code}\nthis.subject = {
    members, memberSearch, memberStatusFilter, visibleMembers, leaveCount, exceptionCount,
    sessions, historySessions, cancelledSessions, filteredSessions, filteredArchiveSessions, filters,
    archiveKind, archiveSessionId, openArchive, archiveLoading, loading, detailLoading, loadSessions,
    selectedId, selected, toggleMemberStatusFilter, selectSession, saveAttendance, canEmailSelected,
    unsavedAttendanceStatus, trainingCategory, setAllPresent, showClosed, nextSessionId, now, onlyClosed, confirmHideClosed,
    refreshSessions, staleDraft, canEditAttendance
  };`, context);
  return context.subject;
}

const person = (id, name, status, memberType = 'formal') => ({
  id, username: `2026000${id}`, displayName: name, memberType,
  attendanceStatus: status, savedStatus: status, notes: '', savedNotes: '', hasApprovedLeave: status === 'LEAVE_APPROVED',
});

test('训练和任务按北京时间正序展示，已关闭场次按需显示，下一场随时间和筛选更新', async () => {
  for (const type of ['TRAINING', 'TASK']) {
    const row = (id, scheduledAt, status = 'OPEN') => ({
      id, sessionType: type, status, sessionDate: '2026-12-12', scheduledAt,
      trainingPeriod: type === 'TASK' ? 'TASK' : 'WEEKDAY', taskSize: type === 'TASK' ? 'SMALL' : null,
    });
    const rows = [
      row('unknown', null),
      row('later', '2026-12-12T11:00:00Z', 'PLANNED'),
      row('closed', '2026-12-12T17:30:00+08:00', 'CLOSED'),
      row('past', '2026-12-12T08:00:00+08:00'),
      row('next', '2026-12-12T18:00:00+08:00'),
      row('cancelled', '2026-12-12T17:10:00+08:00', 'CANCELLED'),
      { ...row('sealed', '2026-12-12T07:00:00+08:00', 'CLOSED'), finalizedAt: '2026-12-12T04:00:00Z' },
    ];
    const calls = [];
    const state = setup(async (path) => {
      calls.push(path);
      if (path === '/attendance/sessions?sessionType=' + type) return rows;
      return { session: rows.find(item => path.endsWith('/' + item.id)), members: [], options: [] };
    }, { route: { meta: { attendanceType: type }, query: {} } });
    const ids = () => Array.from(state.filteredSessions.value, item => item.id);
    state.now.value = Date.parse('2026-12-12T17:00:00+08:00');
    await state.loadSessions();
    assert.deepEqual(ids(), ['past', 'next', 'later', 'unknown']);
    assert.equal(state.nextSessionId.value, 'next');
    state.showClosed.value = true;
    await vue.nextTick();
    assert.deepEqual(ids(), ['past', 'closed', 'next', 'later', 'unknown']);
    assert.equal(state.nextSessionId.value, 'next');
    assert.equal(calls.length, 2);
    await state.selectSession('closed');
    state.showClosed.value = false;
    await vue.nextTick();
    assert.equal(state.selectedId.value, 'past');
    state.now.value = Date.parse('2026-12-12T18:01:00+08:00');
    assert.equal(state.nextSessionId.value, 'later');
    assert.equal(state.selectedId.value, 'past');
    state.filters.startDate = '2026-12-13';
    assert.equal(state.nextSessionId.value, undefined);
    state.filters.startDate = '';
    state.now.value = Date.parse('2026-12-12T20:00:00+08:00');
    assert.equal(state.nextSessionId.value, 'unknown');
    state.now.value = Date.parse('2026-12-13T00:00:00+08:00');
    assert.equal(state.nextSessionId.value, undefined);
  }
});

test('保存并关闭后自动收起，直接打开已关闭场次可继续复核，未保存备注可取消隐藏', async () => {
  const session = { id: 'linked', status: 'OPEN', sessionType: 'TRAINING', semesterStatus: 'ACTIVE', revision: 1 };
  const state = setup(async (path, options) => {
    if (options?.method === 'PUT') {
      assert.equal(JSON.parse(options.body).closeSession, true);
      session.status = 'CLOSED';
      return { message: '已关闭' };
    }
    if (path === '/attendance/sessions') return [{ ...session }];
    return { session: { ...session }, members: [person(1, '甲', 'PRESENT')], options: [] };
  }, { confirm: message => message.includes('保存所有队员') });
  await state.loadSessions();
  await state.saveAttendance(true);
  assert.equal(state.showClosed.value, false);
  assert.equal(state.onlyClosed.value, true);
  assert.equal(state.selected.value, null);
  await state.loadSessions(session.id);
  assert.equal(state.showClosed.value, true);
  assert.equal(state.selected.value.id, 'linked');
  state.members.value[0].notes = '待核对';
  let prevented = false;
  state.confirmHideClosed({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

for (const [type, label] of [['TRAINING', '训练'], ['TASK', '任务']]) {
  test(`${label}静默更新两段时限，关闭后可复核，封账后移出列表`, async () => {
    const first = { id: 'first', sessionDate: '2026-12-06', sessionType: type, status: 'OPEN', semesterStatus: 'ACTIVE', revision: 1 };
    const second = { ...first, id: 'second', sessionDate: '2026-12-07' };
    let rows = [first, second];
    const details = [];
    const state = setup(async (path) => {
      if (path === '/attendance/sessions?sessionType=' + type) return rows.map(item => ({ ...item }));
      const id = path.split('/').at(-1);
      details.push(id);
      return { session: { ...rows.find(row => row.id === id) }, members: [person(1, '甲', 'PRESENT')], options: [] };
    }, { route: { meta: { attendanceType: type }, query: {} } });
    await state.loadSessions();
    first.automaticCloseAt = '2026-12-08T12:00:00+08:00';
    first.automaticSealAt = '2026-12-11T12:00:00+08:00';
    await state.refreshSessions();
    assert.equal(state.selected.value.automaticCloseAt, first.automaticCloseAt);
    assert.equal(state.selected.value.automaticSealAt, first.automaticSealAt);
    assert.deepEqual(details, ['first']);
    first.status = 'CLOSED';
    first.revision++;
    await state.refreshSessions();
    assert.equal(state.selected.value.id, 'second');
    state.showClosed.value = true;
    second.status = 'CLOSED';
    second.revision++;
    second.automaticCloseAt = null;
    second.automaticSealAt = '2026-12-12T12:00:00+08:00';
    await state.refreshSessions();
    assert.equal(state.selected.value.status, 'CLOSED');
    assert.equal(state.selected.value.automaticCloseAt, null);
    assert.equal(state.selected.value.automaticSealAt, second.automaticSealAt);
    assert.equal(state.canEditAttendance.value, true);
    rows = [];
    await state.refreshSessions();
    assert.equal(state.selected.value, null);
    assert.equal(state.filteredSessions.value.length, 0);
  });

  test(`${label}等待刷新期间新增考勤草稿，服务端已关闭时保留原稿和旧版本号`, async () => {
    let complete;
    const session = { id: 'one', status: 'OPEN', semesterStatus: 'ACTIVE', sessionType: type, revision: 1 };
    const state = setup(async path => {
      if (path.endsWith('/one')) return { session, members: [person(1, '甲', 'PRESENT')], options: [] };
      if (!complete) {
        complete = true;
        return [session];
      }
      return new Promise(resolve => { complete = resolve; });
    }, { route: { meta: { attendanceType: type }, query: {} } });
    await state.loadSessions();
    const pending = state.refreshSessions();
    state.members.value[0].notes = '核对中';
    complete([{ ...session, status: 'CLOSED', revision: 2 }]);
    await pending;
    assert.equal(state.staleDraft.value, true);
    assert.equal(state.selected.value.revision, 1);
    assert.equal(state.members.value[0].notes, '核对中');
    assert.equal(state.canEditAttendance.value, false);
  });
}

test('任务关闭后可保存复核记录，自动封账时保留未保存的修改并阻止再次写入', async () => {
  const task = { id: 'task', sessionType: 'TASK', status: 'CLOSED', semesterStatus: 'ACTIVE', revision: 5 };
  let row = person(1, '甲', 'PRESENT');
  let sealed = false;
  let saves = 0;
  const state = setup(async (path, options) => {
    if (path === '/attendance/sessions?sessionType=TASK') return sealed ? [] : [{ ...task }];
    if (path === '/attendance/sessions/task/records') {
      const payload = JSON.parse(options.body);
      assert.equal(payload.expectedRevision, 5);
      assert.equal(payload.finalizeSession, false);
      assert.deepEqual(payload.records, [{ userId: 1, status: 'TASK_LATE' }]);
      task.revision++;
      saves++;
      row = person(1, '甲', 'TASK_LATE');
      return { message: '已保存' };
    }
    assert.equal(path, '/attendance/sessions/task');
    return { session: { ...task }, members: [row], options: [] };
  }, { route: { meta: { attendanceType: 'TASK' }, query: {} } });
  await state.loadSessions(task.id);
  assert.equal(state.showClosed.value, true);
  state.members.value[0].attendanceStatus = 'TASK_LATE';
  await state.saveAttendance();
  assert.equal(state.selected.value.revision, 6);
  assert.equal(state.members.value[0].savedStatus, 'TASK_LATE');
  state.members.value[0].notes = '待核实';
  sealed = true;
  await state.refreshSessions();
  assert.equal(state.staleDraft.value, true);
  assert.equal(state.members.value[0].notes, '待核实');
  assert.equal(state.canEditAttendance.value, false);
  await state.saveAttendance();
  assert.equal(saves, 1);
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
    if (endpoint === '/attendance/sessions?sessionType=TRAINING') return [session];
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
  const state = setup(async (endpoint) => {
    if (endpoint === '/attendance/sessions') return [open, automatic];
    if (endpoint === '/attendance/sessions/task/summary') return task;
    if (endpoint === '/attendance/sessions/history') return [task, automatic];
    assert.equal(endpoint, '/attendance/sessions/open');
    return { session: open, members: [], options: [] };
  });
  await state.loadSessions('task');
  assert.deepEqual(Array.from(state.sessions.value, (item) => item.id), ['open']);
  assert.equal(state.historySessions.value.length, 2);
  assert.equal(state.archiveKind.value, 'history');
  assert.equal(state.archiveSessionId.value, 'task');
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
};
const readMixed = async (endpoint) => {
  const url = endpoint.split('?')[0];
  if (mixedAttendance[url]) return mixedAttendance[url];
  if (url.endsWith('/summary')) {
    const id = url.split('/').at(-2);
    return Object.values(mixedAttendance).flat().find((item) => item.id === id);
  }
  return { session: mixedAttendance['/attendance/sessions'].find((item) => url.endsWith('/' + item.id)), members: [], options: [] };
};

test('两个考勤页先显示当前场次，详情未返回时仍可单独打开封账历史', async () => {
  for (const type of ['TRAINING', 'TASK']) {
    const calls = [];
    let startDetail, finishDetail, finishHistory;
    const detailStarted = new Promise((resolve) => { startDetail = resolve; });
    const current = mixedAttendance['/attendance/sessions'].find((item) => item.sessionType === type);
    const listEndpoint = `/attendance/sessions?sessionType=${type}`;
    const historyEndpoint = `/attendance/sessions/history?sessionType=${type}`;
    const detailEndpoint = `/attendance/sessions/${current.id}`;
    const state = setup(async (endpoint) => {
      calls.push(endpoint);
      if (endpoint === listEndpoint) return [current];
      if (endpoint === historyEndpoint) return new Promise((resolve) => { finishHistory = resolve; });
      assert.equal(endpoint, detailEndpoint);
      return new Promise((resolve) => { finishDetail = resolve; startDetail(); });
    }, { route: { meta: { attendanceType: type }, query: {} } });

    const initialLoad = state.loadSessions();
    await detailStarted;
    assert.equal(state.loading.value, false);
    assert.equal(state.detailLoading.value, true);
    assert.equal(state.sessions.value[0].id, current.id);
    assert.deepEqual(calls, [listEndpoint, detailEndpoint]);

    const historyLoad = state.openArchive('history');
    assert.deepEqual(calls, [listEndpoint, detailEndpoint, historyEndpoint]);
    assert.equal(state.archiveLoading.value, true);
    finishHistory(mixedAttendance['/attendance/sessions/history']);
    await historyLoad;
    assert.equal(state.archiveLoading.value, false);
    assert.equal(state.historySessions.value.length, 1);
    assert.equal(state.detailLoading.value, true);
    finishDetail({ session: current, members: [], options: [] });
    await initialLoad;
    assert.equal(state.selected.value.id, current.id);
  }
});

test('两个考勤页只保存各自类型的在办场次、封账历史与取消档案', async () => {
  for (const [type, prefix] of [['TRAINING', 'training'], ['TASK', 'task']]) {
    const state = setup(readMixed, { route: { name: prefix + '-attendance', meta: { attendanceType: type }, query: {} } });
    await state.loadSessions();
    assert.equal(state.sessions.value.length, 1);
    assert.equal(state.selected.value.id, prefix + '-new');
    await state.openArchive('history');
    await state.openArchive('cancelled');
    assert.ok(state.historySessions.value.every((item) => item.id.startsWith(prefix + '-')));
    assert.ok(state.cancelledSessions.value.every((item) => item.id.startsWith(prefix + '-')));
    if (type === 'TASK') {
      state.filters.taskSize = 'UNSIZED';
      assert.equal(state.filteredSessions.value.length, 0);
      assert.equal(state.filteredArchiveSessions.value.length, 0);
      state.filters.taskSize = 'SMALL';
      assert.equal(state.filteredArchiveSessions.value[0].id, 'task-cancelled');
      await state.openArchive('history');
      state.filters.taskSize = 'UNSIZED';
      assert.equal(state.filteredArchiveSessions.value[0].id, 'task-legacy');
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
