const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function moduleExports(file) {
  const output = {};
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  new Function('exports', 'require', code)(output, (specifier) => moduleExports(`${specifier.replace(/^\.\//, '')}.ts`));
  return output;
}

const registration = moduleExports('registration.ts');
const memberProfile = moduleExports('member-profile.ts');
const personalInfo = moduleExports('personal-info.ts');
const organization = moduleExports('organization-types.ts');

function setup(file, names, globals) {
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = vm.createContext({
    computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch,
    onMounted: () => {}, onBeforeUnmount: () => {}, defineExpose: () => {},
    useRoute: () => ({ query: {} }), useRouter: () => ({ push: () => {}, replace: () => {} }),
    isObserver: vue.ref(false), hasCapability: () => true,
    setTimeout, clearTimeout, setInterval, clearInterval, window: { addEventListener: () => {}, removeEventListener: () => {} },
    Date, Error, Map, JSON, Object, FormData, ...registration, ...memberProfile, ...personalInfo, ...organization, ...globals,
  });
  vm.runInContext(`${code}\nthis.subject={${names}};`, context);
  return context.subject;
}

const member = {
  id: 'member-a', username: 'member-a', displayName: '队员甲', studentNo: '001', role: 'member',
  memberType: 'formal', gradeLabel: '大二', orgUnit: '训练组', dutyGroup: 'TRAINING',
  positionCodes: ['SABER_BEARER'], college: null, phone: null, email: null,
  joinedOn: '2024-09-01', leftOn: '2026-09-01', accountPermanent: false,
  approverUsername: null, notes: null, isActive: true, score: 90, volunteerHours: 20,
};

test('手动建号后显示服务器生成的初始密码，并在打开下一个建号表单时清除', async () => {
  const state = setup('views/MembersView.vue', 'openCreate,form,save,newCredential,notice', {
    defineProps: () => ({ organizationMembers: [], positionOptions: [], semesterActive: true }),
    withDefaults: (value) => value, defineEmits: () => () => {},
    session: { user: { role: 'admin' } },
    api: async (endpoint, options) => {
      assert.equal(endpoint, '/members');
      if (options?.method === 'POST') {
        return { message: '队员账号创建成功', initialPassword: 'example-generated-password' };
      }
      return [];
    },
  });
  state.openCreate();
  state.form.username = 'new-member';
  await state.save();
  assert.equal(state.newCredential.value.username, 'new-member');
  assert.equal(state.newCredential.value.password, 'example-generated-password');
  assert.doesNotMatch(state.notice.value, /example-generated-password/);
  state.openCreate();
  assert.equal(state.newCredential.value, null);
});

test('设置退队必须逐字确认，3 秒内可撤销，满 3 秒只提交一次', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const writes = [];
  const current = { ...member, updatedAt: '2026-11-26T00:00:00.000Z' };
  const organization = { semester: { id: 'semester-a', status: 'ACTIVE' }, members: [current] };
  const state = setup('views/MemberManagementView.vue', 'data,openMember,closeMember,departureOpen,departureText,departurePending,startDeparture,clearDepartureCountdown', {
    session: { user: { id: 'admin', role: 'admin' } },
    api: async (endpoint, options) => {
      if (!options) return organization;
      writes.push({ endpoint, body: JSON.parse(options.body) });
      return { message: '已退队' };
    },
  });
  state.data.value = organization;
  state.openMember(member.id);
  state.departureOpen.value = true;
  state.departureText.value = '确认离队 ';
  state.startDeparture();
  assert.equal(state.departurePending.value, false);
  state.departureText.value = '确认离队';
  state.startDeparture();
  t.mock.timers.tick(2999);
  assert.equal(writes.length, 0);
  state.clearDepartureCountdown();
  t.mock.timers.tick(5);
  assert.equal(writes.length, 0);
  state.startDeparture();
  state.closeMember();
  t.mock.timers.tick(4000);
  assert.equal(writes.length, 0);
  state.openMember(member.id);
  state.departureOpen.value = true;
  state.departureText.value = '确认离队';
  state.startDeparture();
  state.startDeparture();
  t.mock.timers.tick(3000);
  assert.deepEqual(writes, [{ endpoint: '/members/member-a/depart', body: {
    confirmation: '确认离队', semesterId: 'semester-a', expectedUpdatedAt: current.updatedAt,
  } }]);
  await Promise.resolve();
});

test('整合名录保留状态与组别筛选，资料编辑不覆盖当前学期职务', async () => {
  const calls = [];
  const props = vue.reactive({
    embedded: true, semesterActive: true,
    organizationMembers: [{ id: member.id, squadronName: '25中队', dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'] }],
    positionOptions: [],
  });
  const state = setup('views/MembersView.vue', 'members,filtered,statusFilter,groupFilter,form,load,openEdit,gradeChanged,save', {
    defineProps: () => props, withDefaults: (value) => value, defineEmits: () => () => {},
    session: { user: { id: 'admin', role: 'admin' } },
    api: async (endpoint, options) => {
      if (options?.method === 'PATCH') { calls.push({ endpoint, body: JSON.parse(options.body) }); return { message: '已保存' }; }
      assert.equal(endpoint, '/members');
      return [member, { ...member, id: 'member-b', displayName: '队员乙', isActive: false, orgUnit: '后勤组' }];
    },
  });
  await state.load();
  assert.equal(state.filtered.value.length, 1);
  state.groupFilter.value = 'TRAINING';
  assert.equal(state.filtered.value.length, 1);
  state.groupFilter.value = 'NONE';
  state.statusFilter.value = 'inactive';
  assert.equal(state.filtered.value.length, 1);

  state.openEdit(member);
  state.form.gradeLabel = '大三';
  state.gradeChanged('大三');
  assert.equal(state.form.memberType, 'formal');
  state.form.displayName = '队员甲改名';
  await state.save();
  assert.deepEqual(calls, [{ endpoint: '/members/member-a', body: { displayName: '队员甲改名', gradeLabel: '大三' } }]);
});

test('队员管理的归属与职务只提交当前学期的身份、中队、组别和职务', async () => {
  const calls = [];
  const organizationData = {
    semester: { id: 'semester-a', name: '当前学期', status: 'ACTIVE' }, squadrons: [], positionOptions: [], dutyGroups: [],
    members: [{ id: member.id, displayName: member.displayName, role: 'member', memberType: 'formal', dutyGroup: 'TRAINING', squadronId: null, positionCodes: ['SABER_BEARER'] }],
  };
  const state = setup('views/MemberManagementView.vue', 'data,memberDirectory,profileForm,openMember,saveMemberProfile', {
    api: async (endpoint, options) => {
      if (options?.method === 'PATCH') { calls.push({ endpoint, body: JSON.parse(options.body) }); return { message: '已保存' }; }
      assert.equal(endpoint, '/organization');
      return organizationData;
    },
  });
  let refreshed = false;
  state.memberDirectory.value = { refresh: async () => { refreshed = true; } };
  state.data.value = organizationData;
  state.openMember(member.id);
  state.profileForm.positionCodes = [];
  await state.saveMemberProfile();
  assert.deepEqual(calls, [{ endpoint: '/organization/members/member-a', body: {
    memberType: 'formal', dutyGroup: 'TRAINING', squadronId: null, positionCodes: [],
  } }]);
  assert.equal(refreshed, true);
});

test('动态主部门与跨部门任职可保留，修改普通资料不重传旧管理员类别或恢复已撤职职位', async () => {
  const calls = [];
  const source = { ...member, role: 'admin', primaryDepartmentId: 'custom-department', positionCodes: ['P_NEW'] };
  const state = setup('views/MembersView.vue', 'form,openEdit,save', {
    defineProps: () => ({ embedded: true, semesterActive: true, organizationMembers: [], positionOptions: [] }), withDefaults: value => value,
    defineEmits: () => () => {}, session: { user: { id: 'manager', role: 'member', capabilities: ['member.manage'] } },
    api: async (endpoint, options) => { if (options?.method) { calls.push(JSON.parse(options.body)); return { message: '已保存' }; } return [source]; },
  });
  state.openEdit(source); state.form.phone = '13800000000';
  await state.save();
  assert.deepEqual(calls, [{ phone: '13800000000' }]);
  assert.equal(state.form.primaryDepartmentId, 'custom-department');
  assert.deepEqual(Array.from(state.form.positionCodes), ['P_NEW']);
});

function organizationFixture(status = 'ACTIVE') {
  return {
    semester: { id: 'semester-a', name: '当前学期', status },
    dutyGroups: Object.entries(registration.registrationGroupLabels).map(([code, name]) => ({ code, name })),
    positionOptions: [],
    squadrons: [
      { id: 'squadron-a', code: '26', name: '26中队', entryYear: 2026, status: 'ACTIVE', activeMemberCount: 99 },
      { id: 'squadron-b', code: '25', name: '25中队', entryYear: 2025, status: 'ACTIVE', activeMemberCount: 99 },
      { id: 'squadron-c', code: '24', name: '24中队', entryYear: 2024, status: 'ARCHIVED', activeMemberCount: 99 },
    ],
    members: [
      { ...member, squadronId: 'squadron-a', squadronName: '26中队', positionCodes: ['SABER_BEARER', 'SQUAD_CAPTAIN'] },
      { ...member, id: 'member-b', displayName: '队员乙', memberType: 'retained', dutyGroup: 'LOGISTICS', squadronId: 'squadron-b', squadronName: '25中队', positionCodes: ['LOGISTICS_LEAD'] },
      { ...member, id: 'member-c', displayName: '队员丙', memberType: 'reserve_first', dutyGroup: null, squadronId: null, squadronName: null, positionCodes: [] },
      { ...member, id: 'member-d', displayName: '队员丁', role: 'admin', dutyGroup: 'PRESIDIUM', squadronId: 'squadron-c', squadronName: '24中队', positionCodes: ['CAPTAIN', 'COACH'] },
    ],
  };
}

test('批量注册入口仅管理员可用，执行批量操作期间不跳转', () => {
  const destinations = [], session = vue.reactive({ user: { role: 'admin', id: 'admin' } });
  const state = setup('views/BatchWorkbenchView.vue', 'running,openBatchRegistration', {
    session, useRouter: () => ({ push: (location) => destinations.push(JSON.parse(JSON.stringify(location))) }),
  });
  state.openBatchRegistration();
  assert.deepEqual(destinations, [{ name: 'members', query: { action: 'import' } }]);
  state.running.value = true; state.openBatchRegistration();
  state.running.value = false;
  for (const role of ['member', 'observer']) { session.user.role = role; state.openBatchRegistration(); }
  assert.equal(destinations.length, 1);
});

test('批量操作勾选后才可执行，修改预览或重试时需要重新确认', async () => {
  let pending = ['leave-a', 'leave-b'].map((id) => ({
    id, displayName: id, username: id, trainingDate: '2026-11-26', reason: '示例', status: 'PENDING', canReview: true,
  }));
  const writes = [];
  let failOnce = true;
  const state = setup('views/BatchWorkbenchView.vue', 'load,toggle,confirmed,canRun,reviewForm,executeBatch,selected', {
    session: { user: { id: 'admin', role: 'admin' } },
    formatChineseDate: (value) => value,
    api: async (endpoint, options) => {
      if (!options) return endpoint === '/leaves' ? pending : [];
      writes.push({ endpoint, payload: JSON.parse(options.body) });
      if (endpoint === '/leaves/leave-b/review' && failOnce) {
        failOnce = false;
        throw new Error('请重试');
      }
      pending = pending.filter(({ id }) => endpoint !== `/leaves/${id}/review`);
      return { message: '已办理' };
    },
  });

  await state.load();
  state.toggle('leave-a');
  await state.executeBatch();
  assert.equal(writes.length, 0);

  state.confirmed.value = true;
  assert.equal(state.canRun.value, true);
  state.toggle('leave-b');
  assert.equal(state.confirmed.value, false);
  state.confirmed.value = true;
  state.reviewForm.note = '统一说明';
  assert.equal(state.confirmed.value, false);

  state.confirmed.value = true;
  await state.executeBatch();
  assert.deepEqual(writes.map(({ endpoint }) => endpoint), ['/leaves/leave-a/review', '/leaves/leave-b/review']);
  assert.deepEqual(writes[1].payload, { status: 'APPROVED', reviewNote: '统一说明' });
  assert.deepEqual([...state.selected.value], ['leave-b']);
  assert.equal(state.canRun.value, false);
  await state.executeBatch();
  assert.equal(writes.length, 2);
  state.confirmed.value = true;
  await state.executeBatch();
  assert.equal(writes[2].endpoint, '/leaves/leave-b/review');
  assert.equal(state.selected.value.size, 0);
});

test('导入快捷链接等待页面就绪，只消费一次，保留其他参数且离开后不再打开', async () => {
  const route = vue.reactive({ query: { action: 'import', source: 'batch' }, hash: '#directory' });
  const replacements = [], unmount = []; let opened = 0;
  const state = setup('views/MemberManagementView.vue', 'data,loading,memberDirectory', {
    useRoute: () => route, useRouter: () => ({ replace: (location) => replacements.push(JSON.parse(JSON.stringify(location))) }),
    onBeforeUnmount: (fn) => unmount.push(fn),
  });
  state.data.value = organizationFixture();
  state.memberDirectory.value = { openImport: () => { opened++; } };
  await vue.nextTick(); assert.equal(opened, 0);
  state.loading.value = false; await vue.nextTick();
  assert.equal(opened, 1);
  assert.deepEqual(replacements, [{ name: 'members', query: { source: 'batch' }, hash: '#directory' }]);
  state.memberDirectory.value = { openImport: () => { opened++; } }; await vue.nextTick();
  assert.equal(opened, 1);
  route.query.action = undefined; await vue.nextTick();
  route.query.action = 'import'; await vue.nextTick(); assert.equal(opened, 2);
  unmount.forEach((fn) => fn());
  route.query.action = undefined; await vue.nextTick();
  route.query.action = 'import'; await vue.nextTick(); assert.equal(opened, 2);
});

test('只读学期或无组织管理权限的导入链接不会自动打开窗口', async () => {
  for (const [status, globals] of [['CLOSED', {}], ['DRAFT', {}], ['ACTIVE', { hasCapability: () => false }], ['ACTIVE', { isObserver: vue.ref(true) }]]) {
    let opened = 0;
    const state = setup('views/MemberManagementView.vue', 'data,loading,memberDirectory', {
      ...globals, useRoute: () => ({ query: { action: 'import' } }),
    });
    state.data.value = organizationFixture(status); state.loading.value = false;
    state.memberDirectory.value = { openImport: () => { opened++; } };
    await vue.nextTick(); assert.equal(opened, 0);
  }
});

test('中队概况按当前名单统计，兼任职务不重复计人，保留归档中队的本学期成员', () => {
  const data = organizationFixture();
  assert.deepEqual(organization.organizationSummary(data), {
    activeSquadronCount: 2, memberCount: 4, appointedCount: 3, unassignedSquadronCount: 1, unassignedGroupCount: 1,
  });
  assert.equal(organization.membersForSquadron(data, 'squadron-a').length, 1);
  assert.equal(organization.membersForSquadron(data, 'squadron-c')[0].id, 'member-d');
  assert.equal(organization.organizationSummary(null).memberCount, 0);
  assert.equal(organization.organizationSemesterMutable(organizationFixture('REVIEW')), true);
  assert.equal(organization.organizationSemesterMutable(organizationFixture('CLOSED')), false);
});

test('中队搜索和状态筛选只改变目录，配置时保留搜索之外已选成员并限制重复提交', async () => {
  const calls = []; let finish;
  const data = organizationFixture();
  const state = setup('views/SquadronsView.vue', 'data,search,statusFilter,filteredSquadrons,squadronMemberSearch,configurationMembers,selectedSquadronMemberIds,showSquadronForm,openEditSquadron,toggleSquadronMember,saveSquadron,closeSquadronForm', {
    api: async (endpoint, options) => {
      if (!options) return data;
      calls.push({ endpoint, body: JSON.parse(options.body) });
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  state.data.value = data;
  state.statusFilter.value = 'ARCHIVED';
  assert.deepEqual(Array.from(state.filteredSquadrons.value, (item) => item.id), ['squadron-c']);
  state.statusFilter.value = 'ALL'; state.search.value = '26';
  assert.deepEqual(Array.from(state.filteredSquadrons.value, (item) => item.id), ['squadron-a']);
  state.openEditSquadron(data.squadrons[0]);
  state.toggleSquadronMember('member-b', true);
  state.squadronMemberSearch.value = '队员乙';
  assert.equal(state.configurationMembers.value.length, 1);
  const saving = state.saveSquadron();
  await state.saveSquadron(); state.closeSquadronForm();
  assert.equal(state.showSquadronForm.value, true);
  assert.deepEqual(calls, [{ endpoint: '/organization/squadrons/squadron-a/configuration', body: { name: '26中队', notes: null, memberIds: ['member-a', 'member-b'] } }]);
  finish({ message: '保存成功' }); await saving;
  assert.equal(state.showSquadronForm.value, false);
});

test('归档中队和封账学期只修改档案，不提交或覆盖成员归属', async () => {
  for (const [status, index] of [['ACTIVE', 2], ['CLOSED', 0]]) {
    const calls = [], data = organizationFixture(status);
    const state = setup('views/SquadronsView.vue', 'data,squadronForm,selectedSquadronMemberIds,canConfigureRoster,openEditSquadron,toggleSquadronMember,saveSquadron', {
      api: async (endpoint, options) => {
        if (!options) return data;
        calls.push({ endpoint, body: JSON.parse(options.body) }); return { message: '已保存' };
      },
    });
    state.data.value = data; state.openEditSquadron(data.squadrons[index]);
    const before = [...state.selectedSquadronMemberIds.value];
    state.toggleSquadronMember('member-b', true);
    assert.equal(state.canConfigureRoster.value, false);
    assert.deepEqual([...state.selectedSquadronMemberIds.value], before);
    state.squadronForm.notes = '新的备注'; await state.saveSquadron();
    assert.deepEqual(calls[0].body, { name: data.squadrons[index].name, notes: '新的备注' });
    assert.equal(calls[0].endpoint, '/organization/squadrons/' + data.squadrons[index].id);
  }
});

test('无组织管理权限或只读学期不能启动和提交队员职务修改', async () => {
  for (const globals of [{ hasCapability: () => false }, { isObserver: vue.ref(true) }, {}]) {
    const calls = [], data = organizationFixture(Object.keys(globals).length ? 'ACTIVE' : 'CLOSED');
    const state = setup('views/MemberManagementView.vue', 'data,editingMember,openMember,saveMemberProfile', {
      ...globals, api: async (...args) => { calls.push(args); },
    });
    state.data.value = data; state.openMember(member.id);
    assert.equal(state.editingMember.value, null);
    state.editingMember.value = data.members[0]; await state.saveMemberProfile();
    assert.equal(calls.length, 0);
  }
});

test('队伍架构看板只读取当前学期，任职与中队分队分别归组，归档分队不计为现役', async () => {
  const calls = [], data = organizationFixture();
  const squads = [
    { id: 'squad-a', name: '第一分队', status: 'ACTIVE', traineeSquadronId: 'squadron-a', memberCount: 1, captains: [{ id: member.id, displayName: member.displayName }] },
    { id: 'squad-old', name: '已归档分队', status: 'ARCHIVED', traineeSquadronId: 'squadron-b', memberCount: 9, captains: [] },
  ];
  const state = setup('views/OrganizationView.vue', 'data,summary,activeSquads,visibleSquadrons,dutyGroups,identities,holders,load', {
    api: async (endpoint, options) => {
      assert.equal(options, undefined); calls.push(endpoint);
      return endpoint === '/organization' ? data : { semester: data.semester, squads };
    },
  });
  await state.load();
  assert.deepEqual(calls, ['/organization', '/squads']);
  assert.equal(state.summary.value.memberCount, 4);
  assert.equal(state.summary.value.appointedCount, 3);
  assert.equal(state.holders('CAPTAIN')[0].id, 'member-d');
  assert.equal(state.holders('COACH')[0].id, 'member-d');
  assert.equal(state.activeSquads.value.length, 1);
  assert.equal(state.visibleSquadrons.value.length, 3);
  assert.deepEqual(Array.from(state.identities.value, (item) => item.count), [1, 2, 1]);
  assert.deepEqual(Array.from(state.dutyGroups.value, (group) => group.members.length), [1, 1, 0]);
});

test('看板拒绝拼接不同学期的数据，加载失败可重试，快速刷新忽略过期结果', async () => {
  const data = organizationFixture(); let mismatch = true;
  const state = setup('views/OrganizationView.vue', 'data,error,load', {
    api: async (endpoint) => endpoint === '/organization' ? data : { semester: { ...data.semester, id: mismatch ? 'other-semester' : data.semester.id }, squads: [] },
  });
  await state.load(); assert.equal(state.data.value, null); assert.match(state.error.value, /学期已变化/);
  mismatch = false; await state.load(); assert.equal(state.data.value.semester.id, data.semester.id); assert.equal(state.error.value, '');
  const pending = [];
  const refreshing = setup('views/OrganizationView.vue', 'data,load', {
    api: (endpoint) => new Promise((resolve) => pending.push({ endpoint, resolve })),
  });
  const first = refreshing.load(), second = refreshing.load();
  pending[2].resolve({ ...data, semester: { ...data.semester, name: '新响应' } });
  pending[3].resolve({ semester: data.semester, squads: [] }); await second;
  pending[0].resolve({ ...data, semester: { ...data.semester, name: '旧响应' } });
  pending[1].resolve({ semester: data.semester, squads: [] }); await first;
  assert.equal(refreshing.data.value.semester.name, '新响应');
});

test('三个组织页面离开后都忽略迟到的读取结果，没有启用学期时看板显示空编制', async () => {
  for (const file of ['views/SquadronsView.vue', 'views/MemberManagementView.vue', 'views/OrganizationView.vue']) {
    const pending = [], unmount = [], data = organizationFixture();
    const state = setup(file, 'data,load', {
      onBeforeUnmount: (fn) => unmount.push(fn),
      api: (endpoint) => new Promise((resolve) => pending.push({ endpoint, resolve })),
    });
    const loading = state.load(); unmount.forEach((fn) => fn());
    for (const request of pending) request.resolve(request.endpoint === '/organization' ? data : { semester: data.semester, squads: [] });
    await loading; assert.equal(state.data.value, null);
  }
  const empty = setup('views/OrganizationView.vue', 'data,summary,activeSquads,load', {
    api: async (endpoint) => endpoint === '/organization' ? { ...organizationFixture(), semester: null, members: [] } : { semester: null, squads: [] },
  });
  await empty.load(); assert.equal(empty.summary.value.memberCount, 0); assert.equal(empty.activeSquads.value.length, 0);
});

test('管理员编辑尺码只提交变更字段，清空尺码写入 null 并保留职务和联系方式', async () => {
  const calls = [];
  const sizedMember = { ...member, heightCm: 175, clothingSize: 'L', shoeSize: '42.5', phone: '+1-202-555-0100' };
  const state = setup('views/MembersView.vue', 'form,openEdit,save', {
    defineProps: () => ({ embedded: true, organizationMembers: [], positionOptions: [] }), withDefaults: (value) => value,
    defineEmits: () => () => {}, session: { user: { id: 'admin', role: 'admin' } },
    api: async (endpoint, options) => {
      if (options?.method === 'PATCH') { calls.push(JSON.parse(options.body)); return { message: '已保存' }; }
      return [sizedMember];
    },
  });
  state.openEdit(sizedMember);
  state.form.clothingSize = '';
  state.form.shoeSize = ' 43 ';
  await state.save();
  assert.deepEqual(calls, [{ clothingSize: null, shoeSize: '43' }]);
});

function accountSettings(api) {
  return setup('views/AccountSettingsView.vue', 'profile,contacts,contactStatus,selectedCollege,fieldFeedback,saving,measurements,load,saveContact,saveMeasurements,changeCollege', {
    currentUiTheme: () => 'crimson-documentary', colleges: ['第一书院', '第二书院', '第五书院', '第四书院'],
    IconUser: {}, IconPalette: {}, IconKey: {}, api,
  });
}

test('队员保存尺码只修改本人资料，零改动不请求且可独立清空尺码', async () => {
  const calls = [];
  const ownProfile = { ...member, heightCm: 175, headCircumferenceCm: 57.5, collegeRevision: 0, requests: [] };
  const state = accountSettings(async (endpoint, options) => {
    assert.equal(endpoint, '/profile');
    if (options?.method === 'PATCH') { calls.push(JSON.parse(options.body)); return { message: '已保存' }; }
    return ownProfile;
  });
  await state.load(); await state.saveMeasurements();
  assert.equal(calls.length, 0);
  state.measurements.heightCm = 176.5;
  state.measurements.headCircumferenceCm = '';
  await state.saveMeasurements();
  assert.deepEqual(calls, [{ heightCm: 176.5, headCircumferenceCm: null }]);
});

test('手机号和邮箱独立保存，保留其他草稿，错误时可重试并可单独清空一栏', async () => {
  const calls = [];
  const current = { ...member, phone: '13800138000', email: 'previous@example.test', collegeRevision: 0, requests: [] };
  const state = accountSettings(async (endpoint, options) => {
    assert.equal(endpoint, '/profile');
    if (!options) return { ...current };
    assert.equal(options.method, 'PATCH');
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.email === 'draft@example.test') throw new Error('保存暂时失败');
    Object.assign(current, body);
    return { message: '已保存' };
  });
  await state.load();
  await state.saveContact('phone');
  assert.deepEqual(calls, []);
  state.contacts.phone = ' 13900139000 ';
  state.contacts.email = 'draft@example.test';
  state.measurements.heightCm = 177;
  assert.equal(state.contactStatus('phone'), '修改未保存');
  await state.saveContact('phone');
  assert.deepEqual(calls, [{ phone: '13900139000' }]);
  assert.equal(state.contactStatus('phone'), '已保存');
  assert.equal(state.contacts.email, 'draft@example.test');
  assert.equal(current.email, 'previous@example.test');
  assert.equal(state.measurements.heightCm, 177);
  await state.saveContact('email');
  assert.equal(state.contacts.email, 'draft@example.test');
  assert.equal(state.contactStatus('email'), '保存暂时失败');
  state.contacts.email = '';
  await state.saveContact('email');
  assert.deepEqual(calls.slice(1), [{ email: 'draft@example.test' }, { email: null }]);
  assert.equal(current.phone, '13900139000');
  assert.equal(current.email, null);
  assert.equal(state.contactStatus('email'), '已保存');
});

test('书院选择后自动保存，版本冲突时恢复为服务器书院并保留联系方式草稿', async () => {
  const calls = [];
  const current = { ...member, college: '第二书院', collegeRevision: 4, requests: [] };
  const state = accountSettings(async (endpoint, options) => {
    assert.equal(endpoint, '/profile');
    if (!options) return { ...current };
    assert.equal(options.method, 'PATCH');
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.expectedRevision !== current.collegeRevision) throw Object.assign(new Error('书院信息已变更，请刷新个人资料'), { status: 409 });
    current.college = body.college;
    current.collegeRevision++;
    return { message: '已保存' };
  });
  await state.load();
  await state.changeCollege(''); await state.changeCollege('第二书院');
  assert.deepEqual(calls, []);
  state.contacts.phone = '13900139000';
  const changed = state.changeCollege('第五书院');
  assert.equal(state.selectedCollege.value, '第五书院');
  assert.equal(state.saving.value, 'college');
  await state.changeCollege('第一书院');
  await changed;
  assert.deepEqual(calls, [{ college: '第五书院', expectedRevision: 4 }]);
  assert.equal(state.profile.value.college, '第五书院');
  assert.equal(state.fieldFeedback.college.saved, true);

  current.college = '第四书院';
  current.collegeRevision = 6;
  await state.changeCollege('第一书院');
  assert.equal(state.selectedCollege.value, '第四书院');
  assert.equal(state.fieldFeedback.college.saved, false);
  assert.match(state.fieldFeedback.college.error, /书院信息已变更/);
  assert.equal(state.contacts.phone, '13900139000');
  await state.changeCollege('第一书院');
  assert.deepEqual(calls.slice(1), [{ college: '第一书院', expectedRevision: 5 }, { college: '第一书院', expectedRevision: 6 }]);
  assert.equal(state.profile.value.college, '第一书院');
  assert.equal(state.fieldFeedback.college.saved, true);
});

function importSetup(api) {
  return setup('views/MembersView.vue', 'importMemberType,importPreview,importing,error,openImport,runPreview,refreshPreview,confirmImport', {
    defineProps: () => ({ embedded: true, organizationMembers: [], positionOptions: [] }), withDefaults: (value) => value,
    defineEmits: () => () => {}, session: { user: { id: 'admin', role: 'admin' } }, window: { confirm: () => true }, api,
  });
}
const rosterPreview = (memberType) => ({ rows: [{ rowNumber: 2, studentNo: '9000000001', displayName: '测试队员', memberType, status: 'CREATE' }], summary: { total: 1, create: 1, update: 0, invalid: 0 } });

test('花名册导入每次打开类型均留空，漏选不预检也不确认导入', async () => {
  const calls = [];
  const state = importSetup(async (endpoint) => { calls.push(endpoint); });
  state.openImport();
  assert.equal(state.importMemberType.value, '');
  await state.runPreview(new File(['fixture'], 'roster.xlsx'));
  assert.equal(calls.length, 0); assert.match(state.error.value, /选择.*队员类型/);
  state.importPreview.value = rosterPreview('formal');
  await state.confirmImport();
  assert.equal(calls.length, 0);
  state.importMemberType.value = 'retained';
  state.openImport();
  assert.equal(state.importMemberType.value, ''); assert.equal(state.importPreview.value, null); assert.equal(state.error.value, '');
});

test('花名册预检和确认使用手动选择的类型，不自动改为正式役', async () => {
  const calls = [];
  const state = importSetup(async (endpoint, options) => {
    if (endpoint === '/members/import/preview') {
      const memberType = options.body.get('memberType');
      calls.push({ endpoint, memberType }); return rosterPreview(memberType);
    }
    if (endpoint === '/members/import/confirm') {
      calls.push({ endpoint, body: JSON.parse(options.body) }); return { message: '已导入', created: 1, skipped: 0, initialPasswordRule: '学号后六位' };
    }
    assert.equal(endpoint, '/members'); return [];
  });
  state.openImport(); state.importMemberType.value = 'retained';
  await state.runPreview(new File(['fixture'], 'roster.xlsx'));
  assert.equal(state.importPreview.value.rows[0].memberType, 'retained');
  await state.confirmImport();
  assert.equal(calls[0].memberType, 'retained'); assert.equal(calls[1].body.rows[0].memberType, 'retained');
});

test('切换花名册队员类型或重新打开导入窗口时，旧预检不能覆盖新选择', async () => {
  const pending = [];
  const state = importSetup(() => new Promise((resolve) => pending.push(resolve)));
  const file = new File(['fixture'], 'roster.xlsx');
  state.openImport(); state.importMemberType.value = 'formal';
  const old = state.runPreview(file);
  state.importMemberType.value = 'retained';
  const current = state.refreshPreview();
  assert.equal(state.importPreview.value, null); assert.equal(state.importing.value, true);
  pending[1](rosterPreview('retained')); await current;
  pending[0](rosterPreview('formal')); await old;
  assert.equal(state.importPreview.value.rows[0].memberType, 'retained'); assert.equal(state.importing.value, false);
  state.importMemberType.value = 'formal';
  const closing = state.runPreview(file);
  state.openImport();
  pending[2](rosterPreview('formal')); await closing;
  assert.equal(state.importMemberType.value, ''); assert.equal(state.importPreview.value, null); assert.equal(state.importing.value, false);
});

test('预检显示匹配后的基础信息，确认提交保留规范值、空白和留空原因', async () => {
  const row = { ...rosterPreview('formal').rows[0], gender: 'FEMALE', phone: '+1-202-555-0101', email: null, college: '第二书院', heightCm: 175.5, weightKg: 65.5, clothingSize: '175', trouserSize: '180', shoeSize: '42.5', headCircumferenceCm: null, warnings: ['邮箱格式无法识别，已留空'] };
  const calls = [];
  const state = setup('views/MembersView.vue', 'importMemberType,importPreview,openImport,runPreview,confirmImport,importBasicDetails', {
    defineProps: () => ({ embedded: true, organizationMembers: [], positionOptions: [] }), withDefaults: (value) => value,
    defineEmits: () => () => {}, session: { user: { id: 'admin', role: 'admin' } }, window: { confirm: () => true },
    api: async (endpoint, options) => {
      if (endpoint === '/members/import/preview') return { ...rosterPreview('formal'), rows: [row], matchedColumns: [{ header: '服装号型', label: '衣服尺码' }], columnWarnings: [], summary: { total: 1, create: 1, update: 0, invalid: 0, warningRows: 1 } };
      if (endpoint === '/members/import/confirm') { calls.push(JSON.parse(options.body)); return { message: '已导入', created: 1, skipped: 0, initialPasswordRule: '学号后六位' }; }
      assert.equal(endpoint, '/members'); return [];
    },
  });
  state.openImport(); state.importMemberType.value = 'formal'; await state.runPreview(new File(['fixture'], 'roster.xlsx'));
  const details = Array.from(state.importBasicDetails(row));
  assert.ok(details.includes('衣服尺码：175 / L')); assert.ok(details.includes('裤子尺码：180 / XL')); assert.ok(details.includes('身高：175.5 cm')); assert.ok(details.includes('鞋码：EU 42.5'));
  assert.ok(details.every((detail) => !detail.startsWith('邮箱：') && !detail.startsWith('头围：')));
  assert.equal(state.importPreview.value.summary.warningRows, 1);
  await state.confirmImport(); assert.deepEqual(calls[0].rows[0], row);
});
