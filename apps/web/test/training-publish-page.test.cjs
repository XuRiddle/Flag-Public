const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');
const read = (file) => readFileSync(path.join(__dirname, '../src', file), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));
const utilities = {};
for (const file of ['training-planner.ts', 'task-planner.ts', 'view-access.ts', 'asset-navigation.ts', 'system-settings-navigation.ts', 'team-management-navigation.ts']) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText,
    { module, exports: module.exports, require: (name) => { assert.equal(name, './view-access'); return utilities; } });
  Object.assign(utilities, module.exports);
}

function setup(file, names, globals = {}) {
  const full = read(file);
  const source = (file.endsWith('.vue') ? full.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1] : full)
    .replaceAll('import.meta.env', '({ DEV: false, VITE_ENABLE_DEMO_ACCOUNTS: "false" })');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imported = {};
  for (const node of ast.statements.filter(ts.isImportDeclaration)) {
    if (node.importClause?.name) imported[node.importClause.name.text] = {};
    for (const item of node.importClause?.namedBindings?.elements ?? []) imported[item.name.text] = {};
  }
  const mounted = [], unmounted = [];
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = vm.createContext({ ...imported, ...utilities,
    computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch, nextTick: vue.nextTick,
    onMounted: (fn) => mounted.push(fn), onBeforeUnmount: (fn) => unmounted.push(fn),
    onBeforeRouteLeave: () => {}, onBeforeRouteUpdate: () => {},
    defineProps: () => ({}), defineEmits: () => () => {},
    useRoute: () => ({ path: '/', query: {} }), useRouter: () => ({ push: () => {} }),
    hasCapability: () => false, isObserver: vue.ref(false), session: { user: { role: 'member' } },
    Error, setTimeout, clearTimeout, setInterval, clearInterval, ...globals });
  vm.runInContext(`${code}\nthis.subject={${names}};`, context);
  return { ...context.subject, mount: async () => { for (const fn of mounted) await fn(); }, unmount: () => unmounted.forEach((fn) => fn()) };
}

function routeFixture(capabilities, role = 'member', profile = {}) {
  const available = new Set(capabilities);
  let routes, guard;
  const router = { beforeEach: (fn) => { guard = fn; } };
  const app = { use: () => app, mount: () => {} };
  setup('main.ts', '', { createRouter: (options) => { routes = options.routes[2].children; return router; }, createWebHistory: () => {},
    createApp: () => app, defineComponent: () => ({}), hasToken: () => true, refreshSession: async () => {},
    hasCapability: (code) => available.has(code), session: { user: { role, capabilities, ...profile } } });
  return { routes, enter: (name, query = {}, hash = '') => {
    const parent = routes.find((item) => item.children?.some((child) => child.name === name));
    const record = (parent?.children ?? routes).find((item) => item.name === name);
    const routePath = record.path.startsWith('/') ? record.path : '/' + [parent?.path, record.path].filter(Boolean).join('/');
    return guard({ ...record, path: routePath, query, hash, meta: { ...parent?.meta, ...record.meta } });
  } };
}

test('按职务授权显示开发者设置或操作日志菜单，直达路由进行同样的校验', () => {
  const settings = 'developer.settings.manage';
  const logs = 'audit.logs.read';
  for (const { grants, paths, profile = {}, role = 'member' } of [
    { grants: [], paths: [], role: 'admin' },
    { grants: [settings], paths: ['/developer'] },
    { grants: [logs], paths: ['/audit'] },
    { grants: [settings, logs], paths: ['/developer', '/audit'] },
    { grants: [settings, logs], paths: [], role: 'observer' },
    { grants: [settings], paths: [], profile: { globalCapabilities: [] } },
    { grants: [logs], paths: [], profile: { capabilityOverrides: [{ capabilityCode: logs, effect: 'DENY' }] } },
    { grants: [], paths: ['/developer', '/audit'], profile: { systemAccessLevel: 'DEVELOPER' } },
  ]) {
    const actor = routeFixture(grants, role, profile);
    const { visibleNavItems } = setup('components/AppShell.vue', 'visibleNavItems', {
      session: { user: { role, capabilities: grants, ...profile } }, isObserver: vue.ref(role === 'observer'),
    });
    assert.deepEqual(Array.from(visibleNavItems.value, item => item.to).filter(path => ['/developer', '/audit'].includes(path)), paths);
    for (const route of ['developer', 'audit']) {
      assert.deepEqual(plain(actor.enter(route)), paths.includes(`/${route}`) ? true : { name: 'dashboard' });
    }
  }
});

test('志愿计分页签依据身份和查看权限显示', () => {
  const { accessibleScoringTabs } = utilities;
  const all = ['attendance', 'details', 'participation', 'task-assignment'];
  for (const memberType of ['reserve_first', 'reserve_second']) {
    const reserve = { role: 'member', memberType, capabilities: ['score.workspace.read.squad'] };
    assert.deepEqual(plain(accessibleScoringTabs(reserve)), ['attendance']);
  }
  assert.deepEqual(plain(accessibleScoringTabs({ role: 'member', memberType: 'formal' })), ['attendance']);
  for (const capability of ['score.workspace.read.squad', 'score.workspace.read']) {
    assert.deepEqual(plain(accessibleScoringTabs({ role: 'member', memberType: 'formal', capabilities: [capability] })), all);
  }
  assert.deepEqual(plain(accessibleScoringTabs({ role: 'admin', memberType: 'formal' })), all);
  assert.deepEqual(plain(accessibleScoringTabs({ role: 'member', memberType: 'retired', systemAccessLevel: 'DEVELOPER' })),
    ['attendance', 'participation', 'task-assignment']);
  assert.deepEqual(plain(accessibleScoringTabs({ role: 'observer' })), []);
});

test('旧个人考勤地址进入新页签，直接打开受限志愿计分页签会返回默认页', () => {
  const squadGrant = ['score.workspace.read.squad'];
  const reserve = routeFixture(squadGrant, 'member', { memberType: 'reserve_first' });
  const oldPage = reserve.routes.find(({ path }) => path === 'my-attendance');
  assert.deepEqual(plain(oldPage.redirect({ query: { from: 'dashboard' }, hash: '#records' })),
    { name: 'scoring', query: { from: 'dashboard', tab: 'attendance' }, hash: '#records' });
  assert.equal(reserve.enter('scoring', { tab: 'attendance' }), true);
  for (const tab of ['details', 'participation', 'task-assignment', ['attendance', 'details']]) {
    assert.deepEqual(plain(reserve.enter('scoring', { tab, from: 'dashboard' }, '#records')),
      { name: 'scoring', query: { from: 'dashboard' }, hash: '#records', replace: true });
  }
  const captain = routeFixture(squadGrant, 'member', { memberType: 'formal' });
  for (const tab of ['attendance', 'details', 'participation', 'task-assignment']) {
    assert.equal(captain.enter('scoring', { tab }), true);
  }
  assert.deepEqual(plain(routeFixture([], 'observer').enter('scoring', { tab: 'attendance' })), { name: 'dashboard' });
});

test('旧发布链接重定向到有权限保护的日程中心，并保留备赛小组参数', () => {
  const manager = routeFixture(['attendance.manage', 'attendance.read.managed']);
  assert.equal(manager.enter('calendar'), true);
  assert.deepEqual(plain(manager.enter('attendance')), { name: 'training-attendance', query: {}, hash: '', replace: true });
  assert.equal(manager.enter('attendance', { sessionId: 'old-session' }), true);
  const previousPage = manager.routes.find(({ path }) => path === 'training-publish');
  assert.equal(previousPage.component, undefined);
  assert.deepEqual(plain(previousPage.redirect({ query: { groupId: 'group-a' }, hash: '' })),
    { name: 'calendar', query: { action: 'schedule', groupId: 'group-a' }, hash: '' });
  assert.deepEqual(plain(manager.enter('attendance', { action: 'schedule', groupId: 'group-a' })),
    { name: 'calendar', query: { action: 'schedule', groupId: 'group-a' }, hash: '', replace: true });
  for (const capabilities of [[], ['attendance.read.managed'], ['attendance.manage']]) {
    assert.deepEqual(plain(routeFixture(capabilities).enter('calendar', { action: 'schedule' })), { name: 'dashboard' });
  }
  assert.deepEqual(plain(routeFixture(['attendance.read.managed']).enter('attendance', { action: 'schedule' })),
    { name: 'training-attendance', query: {}, hash: '', replace: true });
  assert.deepEqual(plain(routeFixture(['attendance.manage', 'attendance.read.managed'], 'observer').enter('calendar', { action: 'schedule' })), { name: 'dashboard' });
});

test('考勤管理侧栏拆成训练和任务，参观者仍只看训练安排', () => {
  const capabilities = vue.reactive(new Set(['attendance.manage', 'attendance.read.managed']));
  const session = vue.reactive({ user: { role: 'member' } }), observer = vue.ref(false);
  const state = setup('components/AppShell.vue', 'visibleNavItems,navLabel', { session, isObserver: observer, hasCapability: (code) => capabilities.has(code) });
  const items = () => Array.from(state.visibleNavItems.value);
  const index = items().findIndex((item) => item.to === '/calendar');
  assert.ok(!items().some((item) => item.to === '/training-publish'));
  assert.deepEqual(items().slice(index, index + 3).map((item) => item.label), ['日程中心', '训练考勤', '任务考勤']);
  assert.ok(!items().some((item) => item.to === '/attendance'));
  capabilities.delete('attendance.manage');
  assert.ok(!items().some((item) => item.to === '/calendar'));
  const reader = routeFixture(['attendance.read.managed']);
  assert.equal(reader.enter('training-attendance'), true);
  assert.equal(reader.enter('task-attendance'), true);
  observer.value = true;
  assert.ok(!items().some((item) => ['/calendar', '/training-attendance', '/task-attendance'].includes(item.to)));
  assert.equal(state.navLabel(items().find((item) => item.to === '/attendance')), '训练安排');
  assert.deepEqual(plain(routeFixture(['attendance.read.managed'], 'observer').enter('task-attendance')), { name: 'dashboard' });
});

test('分队长的考勤管理能力可访问训练和任务考勤入口', () => {
  const capabilities = ['attendance.records.manage.squad'];
  const actor = routeFixture(capabilities);
  assert.equal(actor.enter('training-attendance'), true);
  assert.equal(actor.enter('task-attendance'), true);
  assert.deepEqual(plain(actor.enter('calendar')), { name: 'dashboard' });
  const { visibleNavItems } = setup('components/AppShell.vue', 'visibleNavItems', {
    hasCapability: code => capabilities.includes(code),
  });
  const paths = Array.from(visibleNavItems.value, item => item.to);
  assert.ok(paths.includes('/training-attendance') && paths.includes('/task-attendance'));
  assert.ok(!paths.includes('/calendar'));
});

test('队伍管理打开有权访问的第一个栏目，旧直达链接继续校验各自权限', () => {
  const fullTeam = routeFixture(['organization.squadron.manage', 'organization.squad.read.managed', 'attendance.read.managed'], 'admin');
  assert.deepEqual(plain(fullTeam.enter('team-management', { from: 'dashboard' }, '#members')),
    { name: 'squadrons', query: { from: 'dashboard' }, hash: '#members', replace: true });
  const parent = fullTeam.routes.find((record) => record.name === 'team-management');
  assert.deepEqual(plain(parent.children.map((record) => record.path)), ['/squadrons', '/squads', '/training-groups']);
  for (const child of parent.children) assert.equal(fullTeam.enter(child.name), true);

  const squadMember = routeFixture(['organization.squad.join']);
  const observer = routeFixture(['organization.squad.read.managed', 'attendance.read.managed'], 'observer');
  for (const account of [squadMember, observer]) {
    assert.deepEqual(plain(account.enter('team-management')), { name: 'squads', query: {}, hash: '', replace: true });
    assert.equal(account.enter('squads'), true);
    for (const restricted of ['squadrons', 'training-groups']) {
      assert.deepEqual(plain(account.enter(restricted)), { name: 'dashboard' });
    }
  }
  assert.deepEqual(plain(routeFixture(['attendance.read.managed']).enter('team-management')),
    { name: 'training-groups', query: {}, hash: '', replace: true });
  assert.deepEqual(plain(routeFixture([]).enter('team-management')), { name: 'dashboard' });
});

test('保留的独立发布页组件仍可回溯，保留发布结果和场次链接', async () => {
  const route = vue.reactive({ query: { groupId: 'group-a' } });
  let leave, update;
  const state = setup('views/TrainingPublishView.vue', 'result,busy,initialGroupId,publicationNumber,published,continuePublishing,attendanceLocation,notificationLocation', {
    useRoute: () => route, onBeforeRouteLeave: (fn) => { leave = fn; }, onBeforeRouteUpdate: (fn) => { update = fn; },
  });
  state.busy.value = 'create'; assert.equal(leave(), false); assert.equal(update(), false);
  await state.published('session-a', '已发布 3 场');
  assert.equal(leave(), true); assert.equal(state.result.value.message, '已发布 3 场');
  assert.deepEqual(plain(state.attendanceLocation.value), { name: 'attendance', query: { sessionId: 'session-a' } });
  assert.deepEqual(plain(state.notificationLocation.value), { path: '/notifications', query: {sourceType:'SESSION',sourceId:'session-a'} });
  await state.published('session-a','已发布 3 场',3);
  assert.deepEqual(plain(state.notificationLocation.value), { path:'/notifications',query:{sourceType:'SESSION'} });
  state.continuePublishing(); assert.equal(state.result.value, null); assert.equal(state.publicationNumber.value, 1);
  await state.published(undefined, '没有新场次');
  assert.deepEqual(plain(state.attendanceLocation.value), { name: 'attendance', query: {} });
  route.query.groupId = 'group-b'; await vue.nextTick();
  assert.equal(state.result.value, null); assert.equal(state.initialGroupId.value, 'group-b');
});

const context = { semester: { id: 'semester-a', name: '测试学期', startsOn: '2026-01-01', endsOn: '2027-12-31' },
  defaults: { smallTime: '21:15', largeTime: '18:30', weekdays: [3,5,0], enabledPeriods: ['WEEKDAY','WEEKEND','SPECIAL'], location: '操场' },
  squadrons: [], groups: [{ id: 'group-a', name: '省赛备赛队', memberCount: 2 }] };

function calendarPublicationFixture(query = {}, settings = {}) {
  const route = vue.reactive({ query, hash: '' });
  const replacements = [];
  const activeSemester = { ...context.semester, status: 'ACTIVE', startsOn: '2026-09-01', endsOn: '2027-01-31' };
  const readCalendar = () => Promise.resolve({ activeSemester, semesters: [activeSemester], sessions: [] });
  const state = setup('views/CalendarView.vue', 'load,selectedDate,openPublish,selectPublishType,closePublish,publishing,publishNotice,created,publication,notificationLocation', {
    URLSearchParams,
    useRoute: () => route,
    useRouter: () => ({ replace: async (location) => { replacements.push(plain(location)); route.query = location.query; } }),
    calendarToday: () => '2026-11-26',
    calendarRange: (date) => ({ from: date, to: date, days: [date] }),
    filterCalendar: (items) => items,
    api: readCalendar,
    ...settings,
  });
  return { ...state, route, replacements, readCalendar };
}

test('旧快捷链接等待日历就绪，预选备赛小组后消耗一次性参数', async () => {
  let finish;
  const state = calendarPublicationFixture({ action: 'schedule', groupId: 'group-a' }, {
    api: () => new Promise((resolve) => { finish = resolve; }),
  });
  const loading = state.load();
  assert.equal(state.publishing.value, null);
  finish(await state.readCalendar());
  await loading;
  assert.deepEqual(plain(state.publishing.value), { sessionType: 'TRAINING', groupId: 'group-a' });
  assert.deepEqual(plain(state.route.query), {});
  assert.equal(state.replacements.length, 1);
  state.closePublish();
  await vue.nextTick();
  assert.equal(state.publishing.value, null);
});

test('新建训练不受浏览日期影响，时间格先选类型，发布结果保留原类型和邮件入口', async () => {
  const state = calendarPublicationFixture();
  await state.load();
  state.selectedDate.value = '2025-01-01';
  state.openPublish({ sessionType: 'TRAINING' });
  assert.deepEqual(plain(state.publishing.value), { sessionType: 'TRAINING' });
  assert.equal(state.selectedDate.value, '2025-01-01');
  state.closePublish();
  state.openPublish({ sessionType: 'TASK', date: '2025-01-01' });
  assert.equal(state.publishing.value, null);
  state.openPublish({ date: '2026-11-28', time: '18:00' });
  assert.deepEqual(plain(state.publishing.value), { date: '2026-11-28', time: '18:00' });
  state.selectPublishType('TASK');
  state.selectPublishType('TRAINING');
  assert.deepEqual(plain(state.publishing.value), { sessionType: 'TASK', date: '2026-11-28', time: '18:00' });
  await state.created('single', '已发布单场');
  assert.equal(state.publication.value.sessionType, 'TASK');
  assert.deepEqual(plain(state.notificationLocation.value), { path: '/notifications', query: { sourceType: 'SESSION', sourceId: 'single' } });
  state.openPublish({ sessionType: 'TRAINING', groupId: 'group-a' });
  await state.created('batch-first', '已发布 3 场', 3);
  assert.equal(state.publishing.value, null);
  assert.deepEqual(plain(state.publication.value), { id: 'batch-first', message: '已发布 3 场', count: 3, sessionType: 'TRAINING', groupId: 'group-a' });
  assert.deepEqual(plain(state.notificationLocation.value), { path: '/notifications', query: { sourceType: 'SESSION' } });
});

test('工作台任务快捷链接直接打开任务，不套用备赛小组参数', async () => {
  const state = calendarPublicationFixture({ action: 'schedule-task', groupId: 'group-a' });
  await state.load();
  assert.deepEqual(plain(state.publishing.value), { sessionType: 'TASK' });
  assert.deepEqual(plain(state.route.query), {});
});

test('独立任务表单自动推荐任务日期，预览只提交单场任务和勾选的队员', async () => {
  const writes = [];
  const state = setup('components/TrainingSessionForm.vue', 'form,batch,task,today,formElement,submit', {
    defineProps: () => ({ initialSessionType: 'TASK', lockSessionType: true }),
    api: async (endpoint, options) => {
      if (endpoint.endsWith('task-candidates')) return [{ id: 'member-a' }];
      if (!options) return context;
      writes.push({ endpoint, body: JSON.parse(options.body) });
      return { items: [], createCount: 0 };
    },
  });
  await state.mount();
  assert.equal(state.form.sessionType, 'TASK');
  assert.equal(state.form.name, '大任务');
  assert.equal(state.batch.value, false);
  assert.equal(state.form.sessionDate, utilities.recommendTaskDate('LARGE', state.today.value, context.semester));
  state.formElement.value = { reportValidity: () => true };
  state.form.taskTime = '07:30';
  state.task.participantIds = ['member-a'];
  await state.submit();
  assert.deepEqual(writes, [{ endpoint: '/attendance/sessions/preview', body: {
    sessionType: 'TASK', sessionDate: state.form.sessionDate, name: '大任务', location: context.defaults.location,
    scheduledTime: '07:30', taskSize: 'LARGE', participantIds: ['member-a'], taskNotes: '',
  } }]);
});

test('日历新建任务保留所选日期与集合时间，不被任务推荐日期覆盖', async () => {
  const state = setup('components/TrainingSessionForm.vue', 'form,batch,task,single,busy,chooseTaskSize,choose', {
    defineProps: () => ({ initialDate: '2026-11-07', initialTime: '06:45', initialSessionType: 'TASK' }),
    api: async endpoint => endpoint.includes('task-candidates') ? [] : context,
  });
  await state.mount(); await vue.nextTick();
  assert.equal(state.form.sessionType, 'TASK'); assert.equal(state.batch.value, false);
  assert.equal(state.form.sessionDate, '2026-11-07'); assert.equal(state.form.taskTime, '06:45');
  state.chooseTaskSize('SMALL'); await vue.nextTick();
  assert.equal(state.form.sessionDate, '2026-11-07');
  state.form.sessionType = 'TRAINING'; await vue.nextTick();
  assert.equal(state.batch.value, false); assert.equal(state.form.sessionDate, '2026-11-07');
  assert.equal(state.single.scheduledTime, '06:45');
  state.choose(state.single, 'WEEKDAY'); assert.equal(state.single.scheduledTime, '06:45');
  state.form.sessionType = 'TASK'; await vue.nextTick();
  assert.equal(state.form.sessionDate, '2026-11-07');
});

test('日历指定时段仍预填单日训练，通用新建沿用批量训练默认值', async () => {
  const calendar = setup('components/TrainingSessionForm.vue', 'form,batch,single', {
    defineProps: () => ({ initialDate: '2026-11-08', initialTime: '19:30', initialSessionType: 'TRAINING' }), api: async () => context,
  });
  await calendar.mount();
  assert.equal(calendar.batch.value, false); assert.equal(calendar.form.sessionDate, '2026-11-08');
  assert.equal(calendar.single.trainingPeriod, ''); assert.equal(calendar.single.scheduledTime, '19:30');
  const general = setup('components/TrainingSessionForm.vue', 'batch,form', {
    defineProps: () => ({ initialSessionType: 'TRAINING' }), api: async () => context,
  });
  await general.mount();
  assert.equal(general.batch.value, true); assert.equal(general.form.sessionType, 'TRAINING');
  assert.deepEqual(plain(general.form.weekdays), context.defaults.weekdays);
  assert.equal(general.form.location, context.defaults.location);
});

test('从小组进入预选特殊训练，失效的小组保持小组范围并阻止误向全队发布', async () => {
  for (const groupId of ['group-a', 'no-longer-active']) {
    const writes = [];
    const state = setup('components/TrainingSessionForm.vue', 'form,semester,busy,audienceKind,single,formElement,submit,error', {
      defineProps: () => ({ initialGroupId: groupId }), api: async (endpoint, options) => { if (options) writes.push(endpoint); return context; },
    });
    await state.mount(); state.formElement.value = { reportValidity: () => true };
    assert.equal(state.audienceKind.value, 'GROUP');
    if (groupId === 'group-a') { assert.equal(state.form.targetGroupId, groupId); assert.equal(state.single.trainingPeriod, 'SPECIAL'); }
    else { assert.equal(state.form.targetGroupId, ''); await state.submit(); assert.equal(writes.length, 0); assert.match(state.error.value, /请选择.*小组/); }
  }
});

test('发布信息加载失败可重试，离开页面后返回的旧响应不再初始化表单', async () => {
  let failed = true;
  const state = setup('components/TrainingSessionForm.vue', 'loadDefaults,semester,error,busy', { api: async () => { if (failed) throw new Error('网络暂时不可用'); return context; } });
  await state.mount(); assert.equal(state.semester.value, null); assert.match(state.error.value, /网络/);
  failed = false; await state.loadDefaults(); assert.equal(state.semester.value.id, 'semester-a'); assert.equal(state.error.value, '');
  let finish;
  const detached = setup('components/TrainingSessionForm.vue', 'semester', { api: () => new Promise((resolve) => { finish = resolve; }) });
  const mounting = detached.mount(); detached.unmount(); finish(context); await mounting;
  assert.equal(detached.semester.value, null);
});

test('普通单场也先预览，修改勾选保留名单界面且必须重新核对，确认携带新版本', async () => {
  const writes=[];
  const state=setup('components/TrainingSessionForm.vue','form,batch,single,formElement,submit,preview,previewDirty,updateRoster,rosterSelections,activeRosterItem', {
    api:async(endpoint,options)=>{
      if(!options)return context;
      const body=JSON.parse(options.body);writes.push({endpoint,body});
      if(endpoint==='/attendance/sessions')return {id:'created-a',message:'发布成功'};
      const ids=body.participantIds ?? ['member-a','member-b'];
      return {createCount:1,skippedCount:0,policyVersion:'policy-a',priorityRevision:'priority-'+writes.length,
        items:[{sessionDate:body.sessionDate,trainingPeriod:body.trainingPeriod,scheduledTime:body.scheduledTime,
          conflict:false,existingNames:[],roster:{participantIds:ids,members:[],messages:[],selectedCount:ids.length}}]};
    },
  });
  await state.mount();state.batch.value=false;state.single.trainingPeriod='WEEKEND';state.single.scheduledTime='18:30';state.single.endTime='19:30';
  state.formElement.value={reportValidity:()=>true};
  await state.submit();assert.equal(writes[0].endpoint,'/attendance/sessions/preview');assert.ok(state.preview.value);
  state.updateRoster(['member-b']);assert.equal(state.previewDirty.value,true);assert.ok(state.preview.value);
  await state.submit();assert.equal(writes[1].endpoint,'/attendance/sessions/preview');assert.deepEqual(writes[1].body.participantIds,['member-b']);
  assert.equal(state.previewDirty.value,false);await state.submit();
  assert.equal(writes[2].endpoint,'/attendance/sessions');assert.equal(writes[2].body.expectedPriorityRevision,'priority-2');
  assert.deepEqual(writes[2].body.participantIds,['member-b']);
  state.form.location='另一集合地点';assert.equal(state.preview.value,null);assert.deepEqual(plain(state.rosterSelections.value),{});
});

test('名单批量勾选跳过优先级锁定人员，勾选其他有效队员不覆盖已有选择', () => {
  const emitted=[];
  const state=setup('components/TrainingMemberPicker.vue','selectVisible,toggle',{
    defineProps:()=>({members:[{id:'a',displayName:'甲',username:'a',selectionDisabled:true},{id:'b',displayName:'乙',username:'b'}],modelValue:['outside']}),
    defineEmits:()=> (event,ids)=>emitted.push([...ids]),displayAccountId:value=>value,
  });
  state.selectVisible(true);assert.deepEqual(emitted.at(-1),['outside','b']);
  state.toggle('a',true);assert.equal(emitted.length,1);
});

test('重新预览后新出现的高优先级占用人员从可见勾选中排除，过期选择不能显示为实际参训', () => {
  const state=setup('components/TrainingSessionForm.vue','selectedRosterIds,rosterSelections');
  const item={sessionDate:'2026-10-25',trainingPeriod:'WEEKEND',scheduledTime:'18:30',
    roster:{participantIds:['b'],members:[{id:'a',selectable:false},{id:'b',selectable:true}]}};
  state.rosterSelections.value['2026-10-25|WEEKEND|18:30']=['a','b'];
  assert.deepEqual(plain(state.selectedRosterIds(item)),['b']);
});

test('训练必须填写有效时段，预览与确认携带结束时间，改时段后清除旧预览', async () => {
  const requests=[];
  const state=setup('components/TrainingSessionForm.vue','form,batch,single,formElement,submit,preview,error',{
    api:async(endpoint,options)=>{
      if(!options)return context;
      const body=JSON.parse(options.body); requests.push({endpoint,body});
      if(endpoint==='/attendance/sessions')return {id:'created-range',message:'已发布'};
      return {createCount:1,skippedCount:0,policyVersion:'p',priorityRevision:'r',items:[{...body,conflict:false,existingNames:[]}]};
    },
  });
  await state.mount();state.batch.value=false;state.single.trainingPeriod='WEEKDAY';state.single.scheduledTime='06:45';
  state.formElement.value={reportValidity:()=>true};
  for (const end of ['', '06:45', '06:44', '24:00']) {
    state.single.endTime=end;await state.submit();assert.equal(requests.length,0);assert.match(state.error.value,/结束/);
  }
  state.single.endTime='08:20';await state.submit();assert.equal(requests[0].body.endTime,'08:20');
  state.single.endTime='08:30';assert.equal(state.preview.value,null);
  await state.submit();await state.submit();assert.equal(requests[2].endpoint,'/attendance/sessions');assert.equal(requests[2].body.endTime,'08:30');
});
test('批量排期保留每场独立结束时间，特殊训练的时段与普通训练互不覆盖', async () => {
  const state=setup('components/TrainingSessionForm.vue','form,plans,specialTimes,batchBody,validPlans,toggleSpecial', {api:async()=>context});
  await state.mount();state.form.weekdays=[3];
  const plan=state.plans.value.find(p=>p.weekday===3);plan.trainingPeriod='WEEKDAY';plan.scheduledTime='18:15';plan.endTime='19:45';
  state.specialTimes[3]=[{scheduledTime:'06:45',endTime:'07:15'},{scheduledTime:'20:00',endTime:'22:00'}];
  // The fixture enables SPECIAL explicitly for this publishing scenario.
  const original=context.defaults.enabledPeriods;context.defaults.enabledPeriods=[...original,'SPECIAL'];
  try {
    assert.equal(state.validPlans.value,true);
    assert.deepEqual(plain(state.batchBody().weekdayPlans).map(p=>[p.scheduledTime,p.endTime]),[['18:15','19:45'],['06:45','07:15'],['20:00','22:00']]);
    state.specialTimes[3][1].endTime='19:59';assert.equal(state.validPlans.value,false);
  } finally {context.defaults.enabledPeriods=original;state.unmount();}
});

test('历史训练只改名称或地点不强制补结束时间，改时间后才须补齐有效时段', async () => {
  const writes=[];
  const state=setup('views/AttendanceView.vue','selected,editForm,editTimeChanged,saveSessionEdit,editError',{
    api:async(endpoint,options)=>{
      if(options) {writes.push(JSON.parse(options.body));throw new Error('测试保存后的刷新由集成测试覆盖');}
      return [];
    },
  });
  state.selected.value={id:'legacy',sessionType:'TRAINING',scheduledAt:'2026-10-19T06:45:00+08:00',endsAt:null,leaveCount:0,recordedCount:0};
  Object.assign(state.editForm,{name:'历史训练新名称',location:'操场',scheduledTime:'06:45',endTime:''});
  assert.equal(state.editTimeChanged.value,false);await state.saveSessionEdit();
  assert.deepEqual(writes[0],{name:'历史训练新名称',location:'操场'});
  state.editForm.scheduledTime='07:00';assert.equal(state.editTimeChanged.value,true);await state.saveSessionEdit();assert.equal(writes.length,1);
  assert.match(state.editError.value,/结束/);
  state.editForm.endTime='08:30';await state.saveSessionEdit();assert.equal(writes[1].scheduledTime,'07:00');assert.equal(writes[1].endTime,'08:30');
});
