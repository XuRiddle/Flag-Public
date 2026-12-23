const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function setup(file, names, globals) {
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = vm.createContext({ computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch, nextTick: vue.nextTick,
    onMounted: () => {}, onBeforeUnmount: () => {}, useRouter: () => ({ push: () => {} }), setTimeout, clearTimeout, setInterval, clearInterval, Date, Error, ...globals });
  vm.runInContext(`${code}\nthis.subject={${names}};`, context);
  return context.subject;
}
const preview = { sessionId: 'session-a', name: '待删除训练', sessionDate: '2026-09-11', trainingPeriod: 'WEEKDAY',
  leaveCount: 2, cancellationCount: 1, attendanceCount: 2, leaveRefundPoints: 6, attendanceRefundPoints: 0, revision: 'a'.repeat(64) };
function dialog(respond, sessionType = 'TRAINING') {
  let now = 0, serial = 0;
  const timers = new Map(), intervals = new Map();
  const calls = [], emitted = [], unmount = [];
  const props = { session: { id: 'session-a', name: '待抹除场次', sessionDate: '2026-09-11', sessionType } };
  const subject = setup('components/TrainingDeletionDialog.vue', 'preview,confirmed,canDelete,loading,deleting,deletionPending,deletionProgress,deletionSeconds,error,loadPreview,removeSession,undoDeletion,close', {
    defineProps: () => props,
    defineEmits: () => (...args) => emitted.push(args), onBeforeUnmount: (fn) => unmount.push(fn),
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn) => { const id = ++serial; intervals.set(id, fn); return id; },
    clearInterval: (id) => intervals.delete(id),
    api: async (endpoint, options) => {
      calls.push({ endpoint, method: options?.method ?? 'GET', body: options?.body && JSON.parse(options.body) });
      return respond ? respond(endpoint, options) : options?.method === 'DELETE' ? { message: '训练已删除' } : preview;
    },
  });
  return { ...subject, calls, emitted, unmount, props, timers, intervals,
    advance: async (ms) => {
      now += ms;
      for (const fn of intervals.values()) fn();
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); await timer.fn(); }
      await vue.nextTick();
    },
  };
}

test('抹除必须成功预览并确认，等待满3秒才提交，重复点击不会提前或重复提交', async () => {
  const state = dialog();
  state.confirmed.value = true;
  await state.removeSession();
  assert.equal(state.calls.length, 0);
  await state.loadPreview();
  assert.equal(state.confirmed.value, false);
  await state.removeSession();
  assert.equal(state.calls.length, 1);
  state.confirmed.value = true;
  await state.removeSession();
  await state.removeSession();
  assert.equal(state.deletionPending.value, true);
  assert.equal(state.deleting.value, false);
  assert.equal(state.canDelete.value, false);
  assert.equal(state.calls.length, 1);
  await state.advance(2000);
  assert.equal(state.deletionSeconds.value, 1);
  await state.removeSession();
  await state.advance(999);
  assert.equal(state.calls.length, 1);
  assert.ok(state.deletionProgress.value > 0.99);
  await state.advance(1);
  assert.equal(state.calls.length, 2);
  assert.equal(state.calls[1].method, 'DELETE');
  assert.deepEqual(state.calls[1].body, { revision: preview.revision, confirmation: '删除训练' });
  assert.equal(state.emitted[0][0], 'deleted');
  assert.equal(state.canDelete.value, false);
  assert.equal(state.deletionPending.value, false);
  assert.equal(state.timers.size + state.intervals.size, 0);
  await state.removeSession();
  await state.advance(3000);
  assert.equal(state.calls.length, 2);
});

test('任务抹除使用任务确认内容，倒计时撤销后可重新确认', async () => {
  const taskPreview = { ...preview, trainingPeriod: 'TASK', participantCount: 2 };
  const state = dialog((_endpoint, options) => options?.method === 'DELETE' ? { message: '任务已抹除' } : taskPreview, 'TASK');
  await state.loadPreview(); state.confirmed.value = true;
  state.removeSession(); await state.advance(2999); state.undoDeletion(); await state.advance(3000);
  assert.equal(state.calls.length, 1);
  state.removeSession(); await state.advance(3000);
  assert.deepEqual(state.calls[1].body, { revision: taskPreview.revision, confirmation: '删除任务' });
  assert.deepEqual(state.emitted, [['deleted', '任务已抹除']]);
});

test('抹除请求提交后阻止双击、关闭和撤销，预览过期或网络失败后必须重新确认', async () => {
  let finish;
  const state = dialog((endpoint, options) => options?.method === 'DELETE'
    ? new Promise((resolve) => { finish = resolve; }) : preview);
  await state.loadPreview(); state.confirmed.value = true;
  await state.removeSession();
  const deleting = state.advance(3000);
  assert.equal(state.deleting.value, true);
  await state.removeSession(); state.close(); state.undoDeletion();
  assert.equal(state.calls.length, 2); assert.equal(state.emitted.length, 0);
  finish({ message: '删除完成' }); await deleting;
  for (const message of ['训练或关联记录已变化，请重新预览并确认删除', '网络连接失败']) {
    const failed = dialog((endpoint, options) => {
      if (options?.method === 'DELETE') throw new Error(message);
      return preview;
    });
    await failed.loadPreview(); failed.confirmed.value = true;
    await failed.removeSession(); await failed.advance(3000); await failed.removeSession();
    assert.equal(failed.error.value, message); assert.equal(failed.preview.value, null);
    assert.equal(failed.confirmed.value, false); assert.equal(failed.emitted.length, 0);
    assert.equal(failed.calls.length, 2);
    await failed.loadPreview(); assert.equal(failed.canDelete.value, false);
  }
});

test('最后一毫秒撤销不发送抹除请求，再次确认后重新等待完整3秒', async () => {
  const state = dialog();
  await state.loadPreview(); state.confirmed.value = true;
  state.removeSession(); await state.advance(2999);
  state.undoDeletion();
  assert.equal(state.deletionPending.value, false);
  assert.equal(state.deletionProgress.value, 0);
  assert.equal(state.canDelete.value, true);
  assert.equal(state.timers.size + state.intervals.size, 0);
  await state.advance(10000);
  assert.equal(state.calls.length, 1);
  assert.equal(state.emitted.length, 0);
  state.removeSession(); await state.advance(2999);
  assert.equal(state.calls.length, 1);
  await state.advance(1);
  assert.equal(state.calls.filter((call) => call.method === 'DELETE').length, 1);
});

test('倒计时期间返回或卸载弹窗会撤销抹除并清理计时器', async () => {
  for (const mode of ['close', 'unmount']) {
    const state = dialog();
    await state.loadPreview(); state.confirmed.value = true;
    state.removeSession(); await state.advance(1000);
    if (mode === 'close') state.close(); else state.unmount.forEach((fn) => fn());
    assert.equal(state.deletionPending.value, false);
    assert.equal(state.timers.size + state.intervals.size, 0);
    await state.advance(5000);
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.emitted, mode === 'close' ? [['close']] : []);
  }
});

test('重新预览会撤销待抹除，须重新勾选确认后等待3秒', async () => {
  const state = dialog();
  await state.loadPreview(); state.confirmed.value = true;
  state.removeSession(); await state.advance(1000);
  await state.loadPreview();
  assert.equal(state.deletionPending.value, false);
  assert.equal(state.confirmed.value, false);
  assert.equal(state.canDelete.value, false);
  await state.advance(5000);
  assert.equal(state.calls.filter((call) => call.method === 'DELETE').length, 0);
  state.confirmed.value = true; state.removeSession(); await state.advance(3000);
  assert.equal(state.calls.filter((call) => call.method === 'DELETE').length, 1);
});

test('倒计时目标、预览版本或确认状态失效时不提交抹除', async () => {
  for (const change of [
    (state) => { state.props.session.id = 'session-b'; },
    (state) => { state.preview.value = { ...preview, sessionId: 'session-b' }; },
    (state) => { state.preview.value = { ...preview, revision: 'b'.repeat(64) }; },
    (state) => { state.confirmed.value = false; },
  ]) {
    const state = dialog();
    await state.loadPreview(); state.confirmed.value = true;
    state.removeSession(); await state.advance(1000); change(state); await state.advance(2000);
    assert.equal(state.calls.length, 1);
    assert.equal(state.emitted.length, 0);
    assert.equal(state.deletionPending.value, false);
  }
});

test('预览失败或弹窗卸载后返回的过期预览不能启用删除', async () => {
  const failed = dialog(() => { throw new Error('无权删除'); });
  await failed.loadPreview(); failed.confirmed.value = true;
  assert.equal(failed.canDelete.value, false); assert.equal(failed.error.value, '无权删除');
  let finish;
  const stale = dialog(() => new Promise((resolve) => { finish = resolve; }));
  const loading = stale.loadPreview(); stale.unmount.forEach((fn) => fn());
  finish(preview); await loading;
  assert.equal(stale.preview.value, null);
});

function attendance(respond, canManage = true) {
  return setup('views/AttendanceView.vue', 'sessions,selectedId,selected,members,canCancelSelected,cancelSessionLabel,deletionTarget,notice,error,loadSessions,selectSession,onSessionDeleted,cancelledSessions,archiveKind,archiveSessionId,deleteCancelledSession,cancelSession,cancelForm', {
    isObserver: vue.ref(false), hasCapability: () => canManage, useRoute: () => ({ query: {} }), api: respond,
    attendanceSessionType: (item) => item.sessionType ?? (item.trainingPeriod === 'TASK' ? 'TASK' : 'TRAINING'),
  });
}
test('删除所选训练后切换到剩余训练，删除最后一场后清空考勤详情', async () => {
  let rows = [{ id: 'next' }];
  const state = attendance(async (endpoint) => {
    if (endpoint.endsWith('/scheduling-context')) return { semester: null };
    if (endpoint.endsWith('/sessions/history') || endpoint.endsWith('/sessions/cancelled')) return [];
    if (endpoint.endsWith('/sessions')) return rows;
    assert.equal(endpoint, '/attendance/sessions/next');
    return { session: { id: 'next', sessionType: 'TRAINING', semesterStatus: 'ACTIVE' }, members: [], options: [] };
  });
  state.selectedId.value = 'deleted';
  await state.loadSessions();
  assert.equal(state.selected.value.id, 'next'); assert.equal(state.canCancelSelected.value, true);
  rows = []; state.deletionTarget.value = state.selected.value;
  await state.onSessionDeleted('训练已删除');
  assert.equal(state.selected.value, null); assert.equal(state.selectedId.value, '');
  assert.equal(state.members.value.length, 0); assert.equal(state.deletionTarget.value, null);
  assert.equal(state.notice.value, '训练已删除'); assert.equal(state.canCancelSelected.value, false);
});

test('快速切换训练时过期响应不覆盖当前选择，无权限、任务或封账不显示删除', async () => {
  let finish;
  const state = attendance(() => new Promise((resolve) => { finish = resolve; }));
  const first = state.selectSession('first'), firstResponse = finish;
  const second = state.selectSession('second'), secondResponse = finish;
  secondResponse({ session: { id: 'second', sessionType: 'TRAINING', semesterStatus: 'REVIEW' }, members: [], options: [] });
  await second;
  firstResponse({ session: { id: 'first' }, members: [], options: [] }); await first;
  assert.equal(state.selected.value.id, 'second'); assert.equal(state.canCancelSelected.value, true);
  state.selected.value.semesterStatus = 'CLOSED'; assert.equal(state.canCancelSelected.value, false);
  state.selected.value.semesterStatus = 'DRAFT'; assert.equal(state.canCancelSelected.value, false);
  state.selected.value.semesterStatus = 'ACTIVE'; state.selected.value.sessionType = 'TASK';
  assert.equal(state.canCancelSelected.value, true);
  assert.equal(state.cancelSessionLabel.value, '取消任务');
  state.cancelForm.mode = 'ERASE'; await state.cancelSession();
  assert.equal(state.deletionTarget.value.sessionType, 'TASK');
  state.selected.value.finalizedAt = '2026-10-15'; assert.equal(state.canCancelSelected.value, false);
  const denied = attendance(() => {}, false);
  denied.selected.value = { sessionType: 'TRAINING', semesterStatus: 'ACTIVE' };
  assert.equal(denied.canCancelSelected.value, false);
});

test('取消后自动选中下一场，取消最后一场清空详情，原场次链接可打开取消存档', async () => {
  let rows = ['first','next'].map((id) => ({ id, name: id, sessionDate: '2026-10-15', scheduledAt: null, targetSquadronId: null, status: 'OPEN', sessionType: 'TRAINING', semesterStatus: 'ACTIVE' }));
  const archive = [], writes = [];
  const state = attendance(async (endpoint, options) => {
    if (endpoint.endsWith('/scheduling-context')) return { semester: null };
    if (endpoint.endsWith('/sessions/history')) return [];
    if (endpoint.endsWith('/sessions/cancelled')) return [...archive];
    if (endpoint.endsWith('/sessions')) return [...rows];
    const id = endpoint.split('/')[3];
    if (endpoint.endsWith('/summary')) return archive.find((row) => row.id === id);
    if (options?.method === 'POST') {
      writes.push({ id, body: JSON.parse(options.body) });
      archive.push({ ...rows.find((row) => row.id === id), status: 'CANCELLED' });
      rows = rows.filter((row) => row.id !== id);
      return { message: '场次已取消并移入取消场次存档' };
    }
    assert.ok(rows.some((row) => row.id === id), '主列表不应请求取消场次的登记详情');
    return { session: rows.find((row) => row.id === id), members: [], options: [] };
  });
  await state.loadSessions('first');
  state.cancelForm.reason = '天气原因'; await state.cancelSession();
  assert.equal(state.error.value, ''); assert.equal(state.selectedId.value, 'next');
  assert.equal(state.cancelledSessions.value.length, 0); assert.equal(state.archiveKind.value, null);
  assert.equal(writes[0].body.reason, '天气原因');
  await state.cancelSession();
  assert.equal(state.error.value, ''); assert.equal(state.selected.value, null); assert.equal(state.selectedId.value, '');
  assert.equal(state.cancelledSessions.value.length, 0); assert.equal(writes.length, 2);
  await state.loadSessions('first');
  assert.equal(state.cancelledSessions.value.length, 2);
  assert.equal(state.archiveKind.value, 'cancelled'); assert.equal(state.archiveSessionId.value, 'first');
  assert.equal(state.selected.value, null);
});

test('取消存档可抹除训练与任务，需管理权限且场次和学期状态符合条件', () => {
  const state = attendance(() => {});
  const row = { id: 'cancelled', name: '取消训练', sessionDate: '2026-10-15', sessionType: 'TRAINING', status: 'CANCELLED', semesterStatus: 'REVIEW', finalizedAt: null };
  for (const patch of [{ status: 'CLOSED' }, { semesterStatus: 'CLOSED' }, { semesterStatus: 'DRAFT' }, { finalizedAt: '2026-10-15' }]) {
    state.deleteCancelledSession({ ...row, ...patch }); assert.equal(state.deletionTarget.value, null);
  }
  state.archiveKind.value = 'cancelled'; state.deleteCancelledSession(row);
  assert.equal(state.archiveKind.value, null); assert.equal(state.deletionTarget.value.id, row.id);
  state.deleteCancelledSession({ ...row, sessionType: 'TASK' });
  assert.equal(state.deletionTarget.value.sessionType, 'TASK');
  const denied = attendance(() => {}, false);
  denied.deleteCancelledSession(row); assert.equal(denied.deletionTarget.value, null);
});

test('普通场次和封账历史共用日期、中队、训练类型筛选，未筛选时按时间升序', async () => {
  const state = setup('views/AttendanceView.vue',
    'sessions,historySessions,cancelledSessions,filters,filteredSessions,filteredArchiveSessions,archiveKind,selectedId,availableSquadrons,availableGroups,clearFilters', {
      isObserver: vue.ref(false), hasCapability: () => true, useRoute: () => ({ query: {} }),
      api: async (endpoint) => ({ session: { id: endpoint.split('/').at(-1), sessionType: 'TRAINING', semesterStatus: 'ACTIVE' }, members: [], options: [] }),
    });
  const row = (id, sessionDate, scheduledAt, targetSquadronId, trainingPeriod) =>
    ({ id, sessionDate, scheduledAt, targetSquadronId, targetSquadronName: targetSquadronId ? '一中队' : null, trainingPeriod });
  state.sessions.value = [row('later', '2026-09-25', null, 'squad-a', 'WEEKEND'),
    row('early', '2026-09-23', '2026-09-23T10:00:00Z', null, 'WEEKDAY'),
    row('same-day', '2026-09-25', '2026-09-25T10:00:00Z', 'squad-a', 'SPECIAL')];
  state.historySessions.value = [row('archived', '2026-09-24', '2026-09-24T10:00:00Z', 'squad-a', 'SPECIAL')];
  state.cancelledSessions.value = [{ ...row('cancelled', '2026-09-24', null, 'squad-b', 'TASK'), targetGroupId: 'group-b', targetGroupName: '已归档小组' }];
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['early', 'same-day', 'later']);
  assert.equal(state.availableSquadrons.value.length, 2);
  assert.equal(state.availableGroups.value[0].id, 'group-b');
  state.archiveKind.value = 'cancelled';
  state.filters.groupId = 'group-b'; state.filters.trainingPeriod = 'TASK';
  assert.deepEqual(Array.from(state.filteredArchiveSessions.value, (item) => item.id), ['cancelled']);
  assert.equal(state.filteredSessions.value.length, 0);
  state.archiveKind.value = 'history';
  state.clearFilters();
  state.filters.startDate = '2026-09-24';
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['same-day', 'later']);
  assert.deepEqual(Array.from(state.filteredArchiveSessions.value, (item) => item.id), ['archived']);
  state.filters.endDate = '2026-09-24';
  assert.equal(state.filteredSessions.value.length, 0);
  assert.equal(state.filteredArchiveSessions.value.length, 1);
  state.filters.endDate = '';
  state.filters.squadronId = 'squad-a'; state.filters.trainingPeriod = 'SPECIAL';
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['same-day']);
  assert.deepEqual(Array.from(state.filteredArchiveSessions.value, (item) => item.id), ['archived']);
  state.filters.squadronId = '__all_team__';
  assert.equal(state.filteredSessions.value.length, 0);
  state.clearFilters();
  assert.equal(state.filteredSessions.value.length, 3);
  state.filters.endDate = '2026-09-24';
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['early']);
  assert.deepEqual(Array.from(state.filteredArchiveSessions.value, (item) => item.id), ['archived']);
  state.filters.startDate = '2026-09-25';
  assert.equal(state.filteredSessions.value.length, 0);
  assert.equal(state.filteredArchiveSessions.value.length, 0);
  await vue.nextTick();
});

test('历史弹窗点击场次加载保存的出勤，快速切换不显示过期详情', async () => {
  const calls = []; const pending = new Map();
  const state = setup('components/TrainingHistoryDialog.vue', 'selectedId,detail,loading,selectSession', {
    defineProps: () => ({ sessions: [{ id: 'first' }, { id: 'second' }] }), defineEmits: () => () => {},
    api: (endpoint) => new Promise((resolve) => { calls.push(endpoint); pending.set(endpoint, resolve); }),
  });
  const first = state.selectSession('first');
  const second = state.selectSession('second');
  pending.get('/attendance/sessions/second')({ session: { id: 'second' }, members: [{ id: 'member', attendanceStatus: 'PRESENT' }], options: [] });
  await second;
  pending.get('/attendance/sessions/first')({ session: { id: 'first' }, members: [], options: [] });
  await first;
  assert.deepEqual(calls, ['/attendance/sessions/first', '/attendance/sessions/second']);
  assert.equal(state.selectedId.value, 'second');
  assert.equal(state.detail.value.session.id, 'second');
  assert.equal(state.detail.value.members[0].attendanceStatus, 'PRESENT');
  assert.equal(state.loading.value, false);
});

test('已有请假时仍可编辑训练人员范围，须明确处理方式后才提交转移', async () => {
  const calls = [];
  const preview = { impactRevision: 'a'.repeat(64), affectedLeaves: [{ id: 'leave', name: '队员甲', status: 'APPROVED' }],
    transferOptions: [{ id: 'target-session', name: '分类训练', sessionDate: '2026-10-04', trainingPeriod: 'SPECIAL', targetSquadronName: '一中队' }] };
  const current = { id: 'source', name: '原训练', sessionType: 'TRAINING', sessionDate: '2026-10-03',
    targetSquadronId: null, scheduledAt: null, location: '操场', status: 'OPEN', semesterStatus: 'ACTIVE',
    finalizedAt: null, leaveCount: 1, recordedCount: 1 };
  const state = setup('views/AttendanceView.vue',
    'selected,canManageSelected,editDetailsLocked,editForm,showEditForm,audiencePreview,audienceResolution,transferSessionId,editError,openEditSession,loadAudiencePreview,saveAudienceEdit,saveSessionEdit', {
      isObserver: vue.ref(false), hasCapability: () => true, useRoute: () => ({ query: {} }),
      api: async (endpoint, options) => {
        if (endpoint.endsWith('/scheduling-context')) return { squadrons: [] };
        calls.push({ endpoint, method: options?.method, body: options?.body && JSON.parse(options.body) });
        if (endpoint.endsWith('/audience-preview')) return preview;
        if (endpoint.endsWith('/audience')) return { message: '已转移' };
        if (endpoint.endsWith('/sessions/history')) return [];
        if (endpoint.endsWith('/sessions')) return [current];
        return { session: current, members: [], options: [] };
      },
    });
  state.selected.value = current;
  assert.equal(state.canManageSelected.value, true);
  state.openEditSession();
  assert.equal(state.showEditForm.value, true);
  assert.equal(state.editDetailsLocked.value, true);
  await state.saveSessionEdit();
  assert.equal(calls.length, 0);
  state.editForm.targetSquadronId = 'squad-one';
  await state.loadAudiencePreview();
  assert.equal(calls[0].method, 'POST');
  await state.saveAudienceEdit();
  assert.match(state.editError.value, /请选择/);
  assert.equal(calls.length, 1);
  state.audienceResolution.value = 'TRANSFER';
  await state.saveAudienceEdit();
  assert.match(state.editError.value, /转入场次/);
  state.transferSessionId.value = 'target-session';
  await state.saveAudienceEdit();
  assert.equal(calls[1].method, 'PATCH');
  assert.deepEqual(calls[1].body, { targetSquadronId: 'squad-one', impactRevision: preview.impactRevision,
    resolution: 'TRANSFER', transferSessionId: 'target-session' });
  assert.equal(state.showEditForm.value, false);
});

test('快速更换目标中队时过期预览不能覆盖当前选择，失败后可重新预览', async () => {
  const pending = [];
  const state = setup('views/AttendanceView.vue',
    'selected,editForm,audiencePreview,editError,showEditForm,openEditSession,loadAudiencePreview', {
      isObserver: vue.ref(false), hasCapability: () => true, useRoute: () => ({ query: {} }),
      api: (endpoint) => endpoint.endsWith('/scheduling-context') ? Promise.resolve({ squadrons: [] })
        : new Promise((resolve, reject) => pending.push({ resolve, reject })),
    });
  state.selected.value = { id: 'source', name: '训练', sessionType: 'TRAINING', targetSquadronId: null,
    scheduledAt: null, location: null, status: 'OPEN', semesterStatus: 'ACTIVE', finalizedAt: null, leaveCount: 0, recordedCount: 0 };
  state.openEditSession();
  state.editForm.targetSquadronId = 'first';
  const first = state.loadAudiencePreview();
  state.editForm.targetSquadronId = 'second';
  const second = state.loadAudiencePreview();
  pending[1].resolve({ impactRevision: 'b'.repeat(64), affectedLeaves: [], transferOptions: [] });
  await second;
  pending[0].resolve({ impactRevision: 'a'.repeat(64), affectedLeaves: [], transferOptions: [] });
  await first;
  assert.equal(state.audiencePreview.value.impactRevision, 'b'.repeat(64));
  state.editForm.targetSquadronId = 'third';
  const failed = state.loadAudiencePreview();
  pending[2].reject(new Error('预览失败')); await failed;
  assert.equal(state.audiencePreview.value, null);
  assert.equal(state.editError.value, '预览失败');
  const retry = state.loadAudiencePreview();
  pending[3].resolve({ impactRevision: 'c'.repeat(64), affectedLeaves: [], transferOptions: [] });
  await retry;
  assert.equal(state.audiencePreview.value.impactRevision, 'c'.repeat(64));
});

function settlementView() {
  let now=0,serial=0;const timers=new Map(),intervals=new Map(),calls=[],unmount=[];
  const session={id:'seal-session',sessionType:'TRAINING',status:'CLOSED',semesterStatus:'ACTIVE',revision:4,finalizedAt:null};
  const member={id:'member',attendanceStatus:'LEAVE_PERSONAL',savedStatus:'LEAVE_PERSONAL',notes:'紧急补登',scorePoints:-4};
  const state=setup('views/AttendanceView.vue','selected,members,sealPending,sealProgress,startSeal,undoSeal,selectSession,canEditAttendance',{
    isObserver:vue.ref(false),hasCapability:()=>true,useRoute:()=>({query:{}}),
    Date:class extends Date {static now(){return now;}},
    setTimeout:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms});return id;},clearTimeout:(id)=>timers.delete(id),
    setInterval:(fn)=>{const id=++serial;intervals.set(id,fn);return id;},clearInterval:(id)=>intervals.delete(id),
    onBeforeUnmount:(fn)=>unmount.push(fn),window:{confirm:()=>true},
    api:async(endpoint,options)=>{
      calls.push({endpoint,options});
      if(options?.method==='PUT'){session.finalizedAt='2026-09-21T12:00:00Z';return {message:'封账完成'};}
       if(endpoint.endsWith('/summary'))return {...session};
       if(endpoint.endsWith('/scheduling-context'))return {semester:null};
       if(endpoint.endsWith('/sessions/history'))return session.finalizedAt ? [session] : [];
       if(endpoint.endsWith('/sessions/cancelled'))return [];
       if(endpoint.endsWith('/sessions'))return session.finalizedAt ? [] : [session];
      return {session:{...session,id:endpoint.split('/').at(-1)},members:[member],options:[]};
    },
  });
  state.selected.value={...session};state.members.value=[{...member}];
  return {...state,calls,unmount,advance:async(ms)=>{now+=ms;for(const fn of intervals.values())fn();for(const [id,timer] of [...timers])if(timer.at<=now){timers.delete(id);await timer.fn();}}};
}

test('封账等待满3秒才提交，期间可撤销，封账保存当前编辑且只提交一次',async()=>{
  const state=settlementView();state.startSeal();assert.equal(state.sealPending.value,true);assert.equal(state.canEditAttendance.value,false);
  state.startSeal();await state.advance(2999);assert.equal(state.calls.length,0);assert.ok(state.sealProgress.value>0.99);
  state.undoSeal();await state.advance(100);assert.equal(state.calls.length,0);
  state.startSeal();await state.advance(3000);
  const saved=state.calls.filter((c)=>c.options?.method==='PUT');assert.equal(saved.length,1);
  const body=JSON.parse(saved[0].options.body);assert.equal(body.finalizeSession,true);assert.equal(body.expectedRevision,4);assert.equal(body.records[0].notes,'紧急补登');
  assert.equal(state.canEditAttendance.value,false);state.startSeal();await state.advance(4000);assert.equal(state.calls.filter((c)=>c.options?.method==='PUT').length,1);
});

test('切换场次和离开页面会撤销尚未完成的封账，不对旧场次发送请求',async()=>{
  for(const mode of ['switch','unmount']){
    const state=settlementView();state.startSeal();await state.advance(1000);
    if(mode==='switch')await state.selectSession('other');else state.unmount.forEach((fn)=>fn());
    await state.advance(5000);assert.equal(state.calls.filter((c)=>c.options?.method==='PUT').length,0);assert.equal(state.sealPending.value,false);
  }
});
