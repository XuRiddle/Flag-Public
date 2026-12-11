const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const plannerModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/training-planner.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: plannerModule, exports: plannerModule.exports });
const taskModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/task-planner.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: taskModule, exports: taskModule.exports });
const accessModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/view-access.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: accessModule, exports: accessModule.exports });
const teamNavigation = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '../src/team-management-navigation.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: teamNavigation.exports, require: () => accessModule.exports });
function setup(file, names, globals = {}) {
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .replaceAll('import.meta.env', '({ DEV: false, VITE_ENABLE_DEMO_ACCOUNTS: "false" })');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = vm.createContext({ computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch, nextTick: vue.nextTick,
    onMounted: () => {}, onBeforeUnmount: () => {}, defineProps: () => ({}), defineEmits: () => () => {}, defineExpose: () => {},
    Error, setTimeout, clearTimeout, setInterval, clearInterval, hasCapability: () => true, useRoute: () => ({ query: {} }), useRouter: () => ({ push: () => {} }),
    authSession: { user: { role: 'admin' } }, isObserver: vue.ref(false), displayAccountId: (value) => value,
    ...Object.fromEntries([...source.matchAll(/\bIcon[A-Z]\w*/g)].map(([name]) => [name, {}])),
    ...plannerModule.exports, ...taskModule.exports, ...accessModule.exports, ...teamNavigation.exports, ...globals });
  vm.runInContext(`${code}\nthis.subject={${names}};`, context);
  return context.subject;
}
const members = [
  { id: 'one', username: '202600001', displayName: '甲队员', memberType: 'reserve_first', squadronName: '一中队', orgUnit: '训练组' },
  { id: 'two', username: '202600002', displayName: '乙队员', memberType: 'formal', squadronName: '二中队', orgUnit: '后勤组' },
  { id: 'unavailable', username: '202600003', displayName: '已停用队员', memberType: 'formal', eligible: false, orgUnit: '训练组' },
];
const defaults = { smallTime: '21:15', largeTime: '18:30', weekdays: [3,5,0], enabledPeriods: ['WEEKDAY','WEEKEND','SPECIAL'], location: '操场' };
function publishing(api) {
  const state = setup('components/TrainingSessionForm.vue', 'form,formElement,busy,defaults,groups,plans,specialTimes,single,batch,preview,chooseGroup,batchBody,submit,error,audienceKind,audienceValue,selectAudienceKind,refreshGroups,task,semester,today,taskCandidates,chooseTaskSize,singleBody,loadTaskCandidates', { api });
  state.busy.value = ''; state.formElement.value = { reportValidity: () => true };
  state.defaults.value = defaults; state.groups.value = [{ id: 'group-a', name: '省赛备赛队', memberCount: 2 }];
  state.plans.value = plannerModule.exports.defaultWeekdayPlans(defaults);
  Object.assign(state.form, { weekdays: [3,5,0], startDate: '2026-10-10', endDate: '2026-10-18', sessionDate: '2026-10-15' });
  return state;
}

test('选择备赛小组只安排特殊训练，单场先预览名单，再携带规则与名单版本发布', async () => {
  const calls = [];
  const state = publishing(async (endpoint, options) => {
    calls.push({ endpoint, body: JSON.parse(options.body) });
    return endpoint.endsWith('/preview') ? { createCount: 1, skippedCount: 0, policyVersion: 'policy-v1', audienceRevision: 'a'.repeat(64), members: members.slice(0,2), items: [] }
      : { id: 'created', message: '已创建' };
  });
  state.chooseGroup('group-a');
  assert.equal(state.form.targetSquadronId, '');
  assert.ok(state.batchBody().weekdayPlans.every((item) => item.trainingPeriod === 'SPECIAL'));
  state.batch.value = false; state.single.scheduledTime = '17:30'; state.single.endTime = '19:00'; await vue.nextTick();
  await state.submit();
  assert.equal(calls.length, 1); assert.equal(calls[0].endpoint, '/attendance/sessions/preview');
  assert.equal(state.preview.value.members.length, 2);
  await state.submit();
  assert.equal(calls.length, 2); assert.equal(calls[1].endpoint, '/attendance/sessions');
  assert.equal(calls[1].body.targetGroupId, 'group-a'); assert.equal(calls[1].body.trainingPeriod, 'SPECIAL');
  assert.equal(calls[1].body.expectedAudienceRevision, 'a'.repeat(64)); assert.equal(calls[1].body.expectedPolicyVersion, 'policy-v1');
  state.form.location = '新地点'; await vue.nextTick(); assert.equal(state.preview.value, null);
});

test('预览返回前更改训练条件会丢弃旧结果，冲突预览不提交发布', async () => {
  let finish;
  const calls = [];
  const state = publishing(async (endpoint) => { calls.push(endpoint); return new Promise((resolve) => { finish = resolve; }); });
  state.chooseGroup('group-a'); state.batch.value = false; state.single.scheduledTime = '17:30'; state.single.endTime = '19:00'; await vue.nextTick();
  const loading = state.submit(); state.form.sessionDate = '2026-10-16'; await vue.nextTick();
  finish({ createCount: 1, skippedCount: 0, members: [], items: [] }); await loading;
  assert.equal(state.preview.value, null);
  state.preview.value = { createCount: 0, skippedCount: 1, items: [] };
  await state.submit(); assert.equal(calls.length, 1);
});

test('选择筛选结果保留其他已选人员，不重复添加，不新增不可用成员', () => {
  const props = vue.reactive({ members, modelValue: ['two'], disabled: false });
  const changes = [];
  const state = setup('components/TrainingMemberPicker.vue', 'search,squadron,orgUnit,visible,selectVisible,toggle', {
    defineProps: () => props, defineEmits: () => (_event, ids) => { props.modelValue = ids; changes.push(Array.from(ids)); },
  });
  state.orgUnit.value = '训练组'; state.selectVisible(true); state.selectVisible(true);
  assert.deepEqual(Array.from(props.modelValue).sort(), ['one','two']);
  state.selectVisible(false); assert.deepEqual(Array.from(props.modelValue), ['two']);
  state.squadron.value = '二中队'; assert.equal(state.visible.value.length, 0);
  state.orgUnit.value = ''; assert.equal(state.visible.value.length, 1);
  state.toggle('two', false); assert.equal(props.modelValue.length, 0);
  props.disabled = true; state.selectVisible(true); assert.equal(props.modelValue.length, 0);
});

test('改变单场参训名单清除旧预览，名单变化可独立于小组发布对象保存', () => {
  const state = setup('views/AttendanceView.vue', 'selected,members,editForm,editParticipantIds,audiencePreview,audienceChanged,editMembers,audienceBody');
  state.selected.value = { sessionType: 'TRAINING', targetGroupId: 'group-a', targetSquadronId: null, participantIds: ['one','two'] };
  state.editForm.targetGroupId = 'group-a'; state.editParticipantIds.value = ['one','two'];
  assert.equal(state.audienceChanged.value, false);
  state.audiencePreview.value = { impactRevision: 'old' }; state.editMembers(['one']);
  assert.equal(state.audienceChanged.value, true); assert.equal(state.audiencePreview.value, null);
  assert.equal(state.audienceBody().targetGroupId, 'group-a'); assert.deepEqual(Array.from(state.audienceBody().participantIds), ['one']);
});

test('历史开放训练可使用小组最新名单，清除旧预览后预览保存本场新成员', async () => {
  const calls = [];
  const state = setup('views/AttendanceView.vue', 'selected,showEditForm,editForm,editParticipantIds,audiencePreview,editError,canManageSelected,syncGroupMembers', {
    api: async (endpoint, config) => {
      calls.push({ endpoint, body: config?.body ? JSON.parse(config.body) : null });
      if (endpoint === '/training-groups') return { groups: [{ id: 'group-a', members: [{ id: 'one' }, { id: 'two' }] }] };
      return { impactRevision: 'latest', affectedLeaves: [], members: [] };
    },
  });
  state.selected.value = { id: 'historical', sessionType: 'TRAINING', sessionDate: '2020-01-01', scheduledAt: '2020-01-01T10:30:00+08:00',
    status: 'OPEN', semesterStatus: 'ACTIVE', finalizedAt: null, targetGroupId: 'group-a', targetSquadronId: null, participantIds: ['one'], recordedCount: 1 };
  state.editForm.targetGroupId = 'group-a'; state.editParticipantIds.value = ['one']; state.showEditForm.value = true;
  state.audiencePreview.value = { impactRevision: 'old' };
  assert.equal(state.canManageSelected.value, true);
  await state.syncGroupMembers();
  assert.deepEqual(Array.from(state.editParticipantIds.value), ['one','two']);
  assert.equal(calls[1].endpoint, '/attendance/sessions/historical/audience-preview');
  assert.deepEqual(calls[1].body.participantIds, ['one','two']);
  assert.equal(state.audiencePreview.value.impactRevision, 'latest'); assert.equal(state.editError.value, '');
  state.selected.value.status = 'CLOSED'; assert.equal(state.canManageSelected.value, false);
  state.selected.value.status = 'OPEN'; state.selected.value.finalizedAt = '2020-01-02T00:00:00Z'; assert.equal(state.canManageSelected.value, false);
});

test('全队筛选排除备赛场次，小组筛选同时应用于普通列表与封账历史', () => {
  const state = setup('views/AttendanceView.vue', 'sessions,historySessions,filters,filteredSessions,filteredHistorySessions,clearFilters');
  const row = (id, groupId) => ({ id, sessionDate: '2026-10-15', scheduledAt: null, targetSquadronId: null, targetGroupId: groupId, trainingPeriod: 'SPECIAL' });
  state.sessions.value = [row('all', null), row('group', 'group-a')]; state.historySessions.value = [row('history', 'group-a')];
  state.filters.squadronId = '__all_team__';
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['all']);
  state.clearFilters(); state.filters.groupId = 'group-a';
  assert.deepEqual(Array.from(state.filteredSessions.value, (item) => item.id), ['group']);
  assert.deepEqual(Array.from(state.filteredHistorySessions.value, (item) => item.id), ['history']);
  state.clearFilters(); assert.equal(state.filters.groupId, '');
});

test('名单影响预览过期时清除保存资格；异步同步小组名单不覆盖之后的手动选择', async () => {
  let finish;
  const state = setup('views/AttendanceView.vue', 'selected,members,editForm,editParticipantIds,audiencePreview,showEditForm,editMembers,syncGroupMembers,saveAudienceEdit,editError', {
    api: async (endpoint, options) => options?.method === 'PATCH' ? Promise.reject(new Error('预览已过期'))
      : new Promise((resolve) => { finish = resolve; }),
  });
  state.selected.value = { id: 'source', sessionType: 'TRAINING', targetGroupId: 'group-a', targetSquadronId: null, participantIds: ['one','two'] };
  state.showEditForm.value = true; state.editForm.targetGroupId = 'group-a'; state.editParticipantIds.value = ['one'];
  state.audiencePreview.value = { impactRevision: 'old', affectedLeaves: [] };
  await state.saveAudienceEdit();
  assert.equal(state.audiencePreview.value, null); assert.match(state.editError.value, /过期/);
  const syncing = state.syncGroupMembers(); state.editMembers(['two']);
  finish({ groups: [{ id: 'group-a', members: members.slice(0,2) }] }); await syncing;
  assert.deepEqual(Array.from(state.editParticipantIds.value), ['two']);
});

test('小组保存阻止重复提交，编辑携带小组版本，保留跨组别选中的人员', async () => {
  let savedGroup, finish;
  const calls = [];
  const state = setup('components/TrainingGroupsPanel.vue', 'load,busy,form,save,selectedId,selected,choose,pickerMembers', { api: async (endpoint, options) => {
    if (!options) return endpoint.endsWith('candidates') ? members.slice(0,2) : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: savedGroup ? [savedGroup] : [] };
    const body = JSON.parse(options.body); calls.push({ endpoint, body });
    if (options.method === 'POST') { await new Promise((resolve) => { finish = resolve; }); savedGroup = { id: 'group-a', ...body, revision: 0, status: 'ACTIVE', members: members.slice(0,2), memberCount: 2 }; return { id: 'group-a', message: '已创建' }; }
    savedGroup = { ...savedGroup, name: body.name, revision: savedGroup.revision + 1 }; return { message: '已保存' };
  } });
  await state.load(); state.busy.value = ''; Object.assign(state.form, { name: '比赛备赛队', memberIds: ['one','two'] });
  const saving = state.save(); await state.save(); assert.equal(calls.length, 1); finish(); await saving;
  assert.equal(state.selectedId.value, 'group-a'); assert.equal(state.selected.value.memberCount, 2);
  state.form.name = '比赛备赛队改名'; await state.save();
  assert.equal(calls[1].body.expectedRevision, 0); assert.deepEqual(calls[1].body.memberIds, ['one','two']);
});

test('发布对象分类切换清除对方范围及旧预览，未选择具体对象时禁止发布', async () => {
  const calls = [];
  const state = publishing(async (endpoint) => { calls.push(endpoint); return {}; });
  state.chooseGroup('group-a'); await vue.nextTick();
  state.preview.value = { createCount: 2 };
  state.selectAudienceKind('SQUADRON'); await vue.nextTick();
  assert.equal(state.audienceKind.value, 'SQUADRON');
  assert.equal(state.form.targetGroupId, ''); assert.equal(state.preview.value, null);
  await state.submit(); assert.equal(calls.length, 0); assert.match(state.error.value, /请选择参训中队/);
  state.audienceValue.value = 'squadron-a';
  assert.equal(state.form.targetSquadronId, 'squadron-a');
  state.selectAudienceKind('GROUP'); await vue.nextTick();
  assert.equal(state.form.targetSquadronId, '');
  await state.submit(); assert.equal(calls.length, 0); assert.match(state.error.value, /请选择使用中的备赛小组/);
  state.audienceValue.value = 'group:group-a';
  assert.equal(state.form.targetGroupId, 'group-a'); assert.equal(state.single.trainingPeriod, 'SPECIAL');
  state.selectAudienceKind('ALL');
  assert.equal(state.form.targetGroupId, ''); assert.equal(state.form.targetSquadronId, '');
});

test('已选小组不再可发布时保持小组分类并要求重新选组，不回退全队发布', async () => {
  const calls = [];
  const state = publishing(async (endpoint) => { calls.push(endpoint); return { groups: [] }; });
  state.chooseGroup('group-a'); await state.refreshGroups(); await vue.nextTick();
  assert.equal(state.form.targetGroupId, ''); assert.equal(state.audienceKind.value, 'GROUP');
  await state.submit(); assert.deepEqual(calls, ['/attendance/scheduling-context']);
  assert.match(state.error.value, /请选择使用中的备赛小组/);
});

function group(id, status = 'ACTIVE', people = members.slice(0,2)) {
  return { id, name: id === 'a' ? '省赛备赛队' : '校赛备赛队', description: '比赛说明', status, revision: 1, members: people, memberCount: people.length };
}

test('统一面板按名称、比赛说明、成员和状态筛选，参与人数按使用中小组去重', () => {
  const state = setup('components/TrainingGroupsPanel.vue', 'groups,search,statusFilter,visibleGroups,activeGroups,participantCount');
  state.groups.value = [group('a'), group('b', 'ACTIVE', [members[1]]), group('c', 'ARCHIVED', [members[2]])];
  assert.equal(state.visibleGroups.value.length, 3); assert.equal(state.activeGroups.value.length, 2);
  assert.equal(state.participantCount.value, 2);
  state.search.value = '省赛'; assert.deepEqual(Array.from(state.visibleGroups.value, (item) => item.id), ['a']);
  state.search.value = '乙队员'; assert.equal(state.visibleGroups.value.length, 2);
  state.search.value = '202600003'; assert.deepEqual(Array.from(state.visibleGroups.value, (item) => item.id), ['c']);
  state.search.value = '比赛说明'; state.statusFilter.value = 'ARCHIVED'; assert.equal(state.visibleGroups.value.length, 1);
  state.search.value = '不存在'; assert.equal(state.visibleGroups.value.length, 0);
});

test('只读学期不请求候选成员，不可编辑或发布，仍可查看小组成员', async () => {
  const calls = [], events = [];
  const saved = group('a');
  const state = setup('components/TrainingGroupsPanel.vue', 'load,busy,choose,pickerMembers,canManage,save,publish', {
    api: async (endpoint) => { calls.push(endpoint); return { semester: { name: '复核学期', status: 'REVIEW' }, groups: [saved] }; },
    defineEmits: () => (name, ...args) => events.push([name, ...args]),
  });
  await state.load(); state.busy.value = ''; state.choose(saved);
  assert.equal(state.canManage.value, false); assert.equal(state.pickerMembers.value.length, 2);
  assert.ok(state.pickerMembers.value.every((item) => item.eligible));
  await state.save(); state.publish(saved);
  assert.deepEqual(calls, ['/training-groups']); assert.equal(events.some((item) => item[0] === 'publish'), false);
});

test('刷新小组保留草稿及编辑版本，发现变化后必须载入新版本才能保存', async () => {
  let saved = group('a');
  const calls = [];
  const state = setup('components/TrainingGroupsPanel.vue', 'load,refresh,busy,choose,form,editingRevision,draftIsStale,save,selected,error', {
    api: async (endpoint, options) => {
      if (!options) return endpoint.endsWith('candidates') ? members.slice(0,2) : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: [saved] };
      const body = JSON.parse(options.body); calls.push(body);
      saved = { ...saved, name: body.name, revision: saved.revision + 1 }; return { message: '已保存' };
    },
  });
  await state.load(); state.busy.value = ''; state.choose(saved); state.form.name = '尚未保存的名称';
  saved = { ...saved, name: '其他窗口的新名称', revision: 2 };
  await state.refresh();
  assert.equal(state.form.name, '尚未保存的名称'); assert.equal(state.editingRevision.value, 1);
  assert.equal(state.draftIsStale.value, true);
  await state.save(); assert.equal(calls.length, 0); assert.match(state.error.value, /重新载入/);
  state.choose(state.selected.value); state.form.name = '重新编辑后的名称'; await state.save();
  assert.equal(calls[0].expectedRevision, 2); assert.equal(state.editingRevision.value, 3);
  assert.equal(state.draftIsStale.value, false);
});

test('归档和恢复更新目录与成员人数，归档或空小组不能发布训练', async () => {
  let saved = group('a');
  const events = [], writes = [];
  const state = setup('components/TrainingGroupsPanel.vue', 'load,busy,choose,changeStatus,publish,selected,participantCount,statusFilter,visibleGroups', {
    api: async (endpoint, options) => {
      if (!options) return endpoint.endsWith('candidates') ? members.slice(0,2) : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: [saved] };
      const body = JSON.parse(options.body); writes.push(body); saved = { ...saved, status: body.status, revision: saved.revision + 1 }; return { message: '已更新' };
    },
    defineEmits: () => (name, ...args) => events.push([name, ...args]),
  });
  await state.load(); state.busy.value = ''; state.choose(saved);
  state.publish(saved); assert.equal(events.filter((item) => item[0] === 'publish').length, 1);
  await state.changeStatus(saved); assert.equal(writes[0].expectedRevision, 1);
  assert.equal(state.selected.value.status, 'ARCHIVED'); assert.equal(state.participantCount.value, 0);
  state.publish(saved); state.publish(group('empty', 'ACTIVE', []));
  assert.equal(events.filter((item) => item[0] === 'publish').length, 1);
  state.statusFilter.value = 'ACTIVE'; assert.equal(state.visibleGroups.value.length, 0);
  await state.changeStatus(saved); assert.equal(writes[1].expectedRevision, 2);
  assert.equal(state.selected.value.status, 'ACTIVE'); assert.equal(state.visibleGroups.value.length, 1);
});

function lifecyclePanel(extra = {}) {
  let clock = 0, nextId = 0, unmount = () => {};
  const timers = new Map(), intervals = new Map(), calls = [];
  let saved = group('a', 'ARCHIVED');
  const state = setup('components/TrainingGroupsPanel.vue', 'load,refresh,busy,choose,groups,selected,form,pendingAction,pendingProgress,startFinalAction,cancelPendingAction,commitFinalAction,changeStatus,canEditSelection,save,publish,search,statusFilter,notice,error,archivedGroups,sealedGroups', {
    Date: { now: () => clock },
    setTimeout: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn) => { const id = ++nextId; intervals.set(id, fn); return id; },
    clearInterval: (id) => intervals.delete(id),
    onBeforeUnmount: (fn) => { unmount = fn; },
    api: async (endpoint, options) => {
      if (!options) return endpoint.endsWith('candidates') ? members.slice(0, 2)
        : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: saved ? [saved] : [] };
      calls.push({ endpoint, method: options.method, body: JSON.parse(options.body) });
      saved = options.method === 'DELETE' ? null : { ...saved, status: 'SEALED', revision: saved.revision + 1 };
      return { message: options.method === 'DELETE' ? '已删除' : '已封存' };
    }, ...extra,
  });
  const init = async () => { await state.load(); state.busy.value = ''; state.choose(state.groups.value[0]); };
  return { state, calls, timers, intervals, init, unmount: () => unmount(), advance: (ms) => { clock += ms; for (const fn of intervals.values()) fn(); } };
}

test('封存与删除都等待 3 秒，灰色撤销阶段不发送请求，再次点击可取消', async () => {
  for (const action of ['seal', 'delete']) {
    const panel = lifecyclePanel(); await panel.init();
    const { state } = panel;
    state.startFinalAction(state.selected.value, action);
    assert.equal(panel.calls.length, 0); assert.equal([...panel.timers.values()][0].ms, 3000);
    panel.advance(1000); assert.equal(state.pendingProgress.value, 1 / 3);
    state.startFinalAction(state.selected.value, action);
    assert.equal(state.pendingAction.value, null); assert.equal(panel.timers.size, 0); assert.equal(panel.intervals.size, 0);
    await state.commitFinalAction(); assert.equal(panel.calls.length, 0);
  }
});

test('倒计时结束仅提交一次原小组版本，封存保持只读详情，删除移除目录与选中项', async () => {
  for (const action of ['seal', 'delete']) {
    const panel = lifecyclePanel(); await panel.init(); const { state } = panel;
    state.startFinalAction(state.selected.value, action);
    const timer = [...panel.timers.values()][0]; panel.advance(3000);
    await timer.fn(); await timer.fn();
    assert.equal(panel.calls.length, 1);
    assert.equal(panel.calls[0].endpoint, action === 'seal' ? '/training-groups/a/seal' : '/training-groups/a');
    assert.equal(panel.calls[0].method, action === 'seal' ? 'PATCH' : 'DELETE');
    assert.equal(panel.calls[0].body.expectedRevision, 1);
    assert.equal(state.pendingAction.value, null); assert.equal(panel.intervals.size, 0); assert.equal(state.busy.value, '');
    assert.equal(state.archivedGroups.value.length, 0);
    if (action === 'seal') {
      assert.equal(state.selected.value.status, 'SEALED'); assert.equal(state.canEditSelection.value, false);
      assert.equal(state.sealedGroups.value.length, 1);
      state.statusFilter.value = 'SEALED'; assert.equal(state.groups.value[0].status, 'SEALED');
    } else { assert.equal(state.groups.value.length, 0); assert.equal(state.selected.value, undefined); }
  }
});

test('切换小组、搜索、状态筛选、刷新及组件卸载均撤销待办，不留下后台写入', async () => {
  for (const change of ['choose', 'search', 'filter', 'refresh', 'unmount']) {
    const panel = lifecyclePanel(); await panel.init(); const { state } = panel;
    state.startFinalAction(state.selected.value, 'delete'); const timer = [...panel.timers.values()][0];
    if (change === 'choose') state.choose(group('b'));
    if (change === 'search') state.search.value = '新搜索';
    if (change === 'filter') state.statusFilter.value = 'ACTIVE';
    if (change === 'refresh') await state.refresh();
    if (change === 'unmount') panel.unmount();
    assert.equal(panel.timers.size, 0); assert.equal(panel.intervals.size, 0);
    await timer.fn(); assert.equal(panel.calls.length, 0);
  }
});

test('使用中小组、封存小组和无管理权限无法启动操作，封存不能保存、恢复或发布', async () => {
  const panel = lifecyclePanel(); await panel.init(); const { state } = panel;
  for (const status of ['ACTIVE', 'SEALED']) {
    state.groups.value = [group('a', status)]; state.choose(state.groups.value[0]);
    state.startFinalAction(state.selected.value, 'seal'); state.startFinalAction(state.selected.value, 'delete');
    assert.equal(panel.timers.size, 0);
    if (status === 'SEALED') { await state.save(); await state.changeStatus(state.selected.value); state.publish(state.selected.value); }
  }
  assert.equal(panel.calls.length, 0);
  const readonly = lifecyclePanel({ hasCapability: () => false }); await readonly.init();
  readonly.state.startFinalAction(readonly.state.selected.value, 'delete');
  assert.equal(readonly.timers.size, 0); assert.equal(readonly.calls.length, 0);
});

test('倒计时中小组版本或状态改变会阻止提交，接口拒绝时保留小组并显示原因', async () => {
  for (const change of [{ revision: 2 }, { status: 'SEALED' }, { status: 'ACTIVE' }]) {
    const panel = lifecyclePanel(); await panel.init(); const { state } = panel;
    state.startFinalAction(state.selected.value, 'seal');
    Object.assign(state.groups.value[0], change);
    await [...panel.timers.values()][0].fn();
    assert.equal(panel.calls.length, 0); assert.match(state.error.value, /变化/);
  }
  const panel = lifecyclePanel({ api: async (endpoint, options) => {
    if (options) throw new Error('小组已由其他人修改，请刷新后重试');
    return endpoint.endsWith('candidates') ? members : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: [group('a', 'ARCHIVED')] };
  } });
  await panel.init(); panel.state.startFinalAction(panel.state.selected.value, 'delete');
  await [...panel.timers.values()][0].fn();
  assert.equal(panel.state.selected.value.status, 'ARCHIVED'); assert.match(panel.state.error.value, /其他人/);
  assert.equal(panel.state.busy.value, ''); assert.equal(panel.state.pendingAction.value, null);
});

test('封存或删除已成功但刷新失败时保留成功状态，不能重复操作原小组', async () => {
  for (const action of ['seal', 'delete']) {
    let committed = false, writes = 0;
    const panel = lifecyclePanel({ api: async (endpoint, options) => {
      if (options) { committed = true; writes++; return { message: '小组操作已完成' }; }
      if (committed) throw new Error('列表读取失败');
      return endpoint.endsWith('candidates') ? members : { semester: { name: '当前学期', status: 'ACTIVE' }, groups: [group('a', 'ARCHIVED')] };
    } });
    await panel.init(); const original = panel.state.selected.value;
    panel.state.startFinalAction(original, action); await [...panel.timers.values()][0].fn();
    assert.equal(panel.state.notice.value, '小组操作已完成'); assert.match(panel.state.error.value, /操作已完成.*刷新失败/);
    if (action === 'seal') {
      assert.equal(panel.state.selected.value.status, 'SEALED'); assert.equal(panel.state.canEditSelection.value, false);
      panel.state.startFinalAction(panel.state.selected.value, action);
    } else assert.equal(panel.state.groups.value.length, 0);
    await panel.state.commitFinalAction(); assert.equal(writes, 1);
  }
});

test('组织导航合并为队伍管理，按账号权限显示其中的备赛小组和分队栏目', () => {
  const admin = { role: 'admin', capabilities: ['member.manage', 'organization.structure.manage', 'organization.squadron.manage',
    'organization.squad.read.managed', 'attendance.read.managed'] };
  const observer = { role: 'observer', capabilities: ['organization.squad.read.managed', 'attendance.read.managed'] };
  const member = { role: 'member', capabilities: [] };
  const organization = (user) => setup('components/AppShell.vue', 'visibleNavGroups', {
    session: { user }, isObserver: vue.ref(user.role === 'observer'), hasCapability: (code) => user.capabilities.includes(code),
  }).visibleNavGroups.value.find((group) => group.label === '组织');
  assert.deepEqual(Array.from(organization(admin).items, (item) => item.label), ['队员管理', '队伍管理', '架构设置']);
  assert.equal(organization(member), undefined);
  assert.ok(organization(observer).items.some((item) => item.to === '/team-management'));

  const tabs = (user) => setup('views/TeamManagementView.vue', 'pages', {
    session: { user }, isObserver: vue.ref(user.role === 'observer'), hasCapability: (code) => user.capabilities.includes(code),
  }).pages.value;
  assert.deepEqual(Array.from(tabs(admin), (page) => page.label), ['中队管理', '分队管理', '备赛小组']);
  assert.deepEqual(Array.from(tabs(observer), (page) => page.label), ['分队概况']);
  assert.deepEqual(Array.from(tabs({ role: 'member', capabilities: ['organization.squad.join'] }), (page) => page.label), ['我的分队']);
});

test('创建已成功但列表刷新失败时保留新小组标识，重试不会再次创建', async () => {
  let created = false, failRefresh = true, writes = 0;
  const saved = group('a');
  const state = setup('components/TrainingGroupsPanel.vue', 'load,busy,form,save,selectedId,refresh,choose,selected', {
    api: async (endpoint, options) => {
      if (options) { created = true; writes++; return { id: 'a', message: '已创建' }; }
      if (endpoint.endsWith('candidates')) return members.slice(0,2);
      if (created && failRefresh) throw new Error('列表暂时不可用');
      return { semester: { name: '当前学期', status: 'ACTIVE' }, groups: created ? [saved] : [] };
    },
  });
  await state.load(); state.busy.value = ''; state.form.name = '省赛备赛队';
  await state.save(); assert.equal(state.selectedId.value, 'a');
  await state.save(); assert.equal(writes, 1);
  failRefresh = false; await state.refresh(); state.choose(state.selected.value);
  assert.equal(state.form.name, '省赛备赛队');
});

test('任务默认推荐按类别切换，手动选择周末仍可预览，训练与任务请求不会混用名单', async () => {
  const calls = [];
  const state = publishing(async (endpoint, options) => {
    if (!options) return members.slice(0, 2);
    calls.push({ endpoint, body: JSON.parse(options.body) });
    return { createCount: 1, policyVersion: 'policy', audienceRevision: 'a'.repeat(64), items: [], members: members.slice(0,2) };
  });
  state.semester.value = { startsOn: '2026-10-01', endsOn: '2027-01-31' }; state.today.value = '2026-10-10';
  state.form.sessionType = 'TASK'; await vue.nextTick(); await state.loadTaskCandidates();
  assert.equal(state.batch.value, false); assert.equal(state.form.sessionDate, '2026-10-12');
  assert.equal(state.task.participantIds.length, 0);
  state.chooseTaskSize('SMALL'); assert.equal(state.form.sessionDate, '2026-10-13');
  state.form.sessionDate = '2026-10-18'; state.form.taskTime = '07:00'; await state.submit();
  assert.equal(calls.length, 0); assert.match(state.error.value, /至少一名/);
  state.task.participantIds = ['one']; state.task.notes = '穿队服'; await vue.nextTick(); await state.submit();
  assert.equal(calls[0].endpoint, '/attendance/sessions/preview'); assert.equal(calls[0].body.sessionDate, '2026-10-18');
  assert.equal(calls[0].body.taskSize, 'SMALL'); assert.deepEqual(calls[0].body.participantIds, ['one']);
  assert.equal(calls[0].body.trainingPeriod, undefined); assert.equal(calls[0].body.taskNotes, '穿队服');
  state.form.sessionType = 'TRAINING'; await vue.nextTick();
  assert.equal(state.singleBody().taskSize, undefined); assert.equal(state.singleBody().participantIds, undefined);
});

test('任务先预览再发布，名单变化清除预览，发布携带名单及计分版本', async () => {
  const calls = [];
  const state = publishing(async (endpoint, options) => {
    if (!options) return members.slice(0,2);
    calls.push({ endpoint, body: JSON.parse(options.body) });
    return endpoint.endsWith('/preview') ? { createCount: 1, policyVersion: 'policy-v1', audienceRevision: 'a'.repeat(64), items: [] } : { id: 'task', message: '发布成功' };
  });
  state.form.sessionType = 'TASK'; await vue.nextTick(); await state.loadTaskCandidates();
  state.form.taskTime = '07:00'; state.task.participantIds = ['one']; await vue.nextTick();
  await state.submit(); assert.equal(calls.length, 1);
  state.task.participantIds = ['one','two']; assert.equal(state.preview.value, null);
  await state.submit(); await state.submit();
  assert.deepEqual(calls.map((item) => item.endpoint), ['/attendance/sessions/preview','/attendance/sessions/preview','/attendance/sessions']);
  assert.equal(calls[2].body.expectedAudienceRevision, 'a'.repeat(64)); assert.equal(calls[2].body.expectedPolicyVersion, 'policy-v1');
  assert.deepEqual(calls[2].body.participantIds, ['one','two']);
});

test('考勤页小组入口直达统一页面，原浮窗组件与挂载代码保留但不渲染', () => {
  const source = readFileSync(path.join(__dirname, '../src/views/AttendanceView.vue'), 'utf8');
  const template = source.match(/<template>([\s\S]*?)<\/template>\s*<style/)[1].replace(/<!--[\s\S]*?-->/g, '');
  assert.match(template, /<RouterLink[^>]*to="\/training-groups"[^>]*>备赛小组管理<\/RouterLink>/);
  assert.doesNotMatch(template, /<TrainingGroupsDialog/);
  assert.match(source, /<!--[\s\S]*?<TrainingGroupsDialog/);
  assert.ok(readFileSync(path.join(__dirname, '../src/components/TrainingGroupsDialog.vue'), 'utf8').includes('TrainingGroupsPanel'));
});
