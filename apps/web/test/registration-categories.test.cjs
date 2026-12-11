const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function moduleExports(file) {
  const output = {};
  const code = ts.transpileModule(readFileSync(path.join(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('exports', 'require', code)(output, (specifier) => moduleExports(`${specifier.replace(/^\.\//, '')}.ts`));
  return output;
}
const registration = moduleExports('registration.ts');
const memberProfile = moduleExports('member-profile.ts');
const all = ['PRESIDIUM', 'FORMAL', 'RESERVE'];
const plain = (value) => JSON.parse(JSON.stringify(value));

function setup(file, names, globals) {
  const source = readFileSync(path.join(__dirname, '../src', file), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const code = ts.transpileModule(ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = vm.createContext({ computed: vue.computed, ref: vue.ref, reactive: vue.reactive, watch: vue.watch,
    onMounted: () => {}, useRoute: () => ({ query: {} }), Error, URLSearchParams, ...registration, ...memberProfile, ...globals });
  vm.runInContext(`${code}\nthis.subject={${names}};`, context);
  return context.subject;
}

function fields(source, allowedCategories = all) {
  const profile = vue.ref(registration.registrationProfile(source));
  const props = vue.reactive({ allowedCategories });
  return { props, profile, ...setup('components/RegistrationProfileFields.vue', 'disabledMemberTypes,categoryUnavailable,normalize,gradeChanged', {
    defineModel: () => profile, defineProps: () => props,
  }) };
}

test('未开放类别禁用对应身份、组别和职务，留队不能绕过正式役开关', () => {
  const { registrationMemberTypeDisabled: memberDisabled, registrationGroupDisabled: groupDisabled, registrationPositionDisabled: positionDisabled } = registration;
  for (const type of ['formal', 'retained']) assert.equal(memberDisabled(type, null, ['RESERVE']), true);
  for (const type of ['reserve_first', 'reserve_second']) assert.equal(memberDisabled(type, null, ['FORMAL']), true);
  assert.equal(groupDisabled('PRESIDIUM', 'retained', ['FORMAL', 'RESERVE']), true);
  for (const code of registration.presidiumPositions) {
    assert.equal(positionDisabled(code, { memberType: 'retained', dutyGroup: 'PRESIDIUM' }, ['FORMAL', 'RESERVE']), true);
  }
  for (const [group, codes] of Object.entries(registration.groupPositions).filter(([group]) => group !== 'PRESIDIUM')) {
    for (const code of codes) {
      assert.equal(positionDisabled(code, { memberType: 'formal', dutyGroup: group }, ['RESERVE']), true);
      assert.equal(positionDisabled(code, { memberType: 'formal', dutyGroup: group }, ['FORMAL']), false);
    }
  }
});

test('只开放主席团时仍可选择主席团身份，但不能借此申报其他组职务', () => {
  for (const memberType of ['formal', 'retained', 'reserve_first']) {
    assert.equal(registration.registrationMemberTypeDisabled(memberType, null, ['PRESIDIUM']), false);
    assert.equal(registration.registrationGroupDisabled('PRESIDIUM', memberType, ['PRESIDIUM']), false);
    assert.equal(registration.registrationGroupDisabled('TRAINING', memberType, ['PRESIDIUM']), true);
    assert.equal(registration.registrationCategory({ memberType, dutyGroup: 'PRESIDIUM' }), 'PRESIDIUM');
  }
  assert.equal(registration.registrationPositionDisabled('CAPTAIN', { memberType: 'retained', dutyGroup: 'PRESIDIUM' }, ['PRESIDIUM']), false);
});

test('分类关闭阻止提交但保留职务草稿，切换身份和部门后可继续填写；年级推荐不选中关闭身份', async () => {
  const state = fields({ memberType: 'formal', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] });
  state.props.allowedCategories = ['RESERVE'];
  await vue.nextTick();
  assert.equal(state.categoryUnavailable.value, true); assert.deepEqual(plain(state.profile.value.positionCodes), ['CAPTAIN']);
  assert.ok(!state.disabledMemberTypes.value.includes('reserve_first'), 'A previously selected closed group must not trap the form');
  state.profile.value.memberType = 'reserve_first'; state.profile.value.dutyGroup = 'TRAINING'; state.normalize();
  assert.equal(state.categoryUnavailable.value, true, 'A retained command appointment must still respect its closed category');
  state.profile.value.positionCodes = []; state.normalize();
  assert.equal(state.categoryUnavailable.value, false);
  state.gradeChanged('大二'); assert.equal(state.profile.value.memberType, 'reserve_first');
  state.props.allowedCategories = ['FORMAL']; await vue.nextTick();
  state.profile.value.memberType = 'formal'; state.gradeChanged('大一'); assert.equal(state.profile.value.memberType, 'formal');
  state.gradeChanged('大三'); assert.equal(state.profile.value.memberType, 'retained');
  const reviewing = fields({ memberType: 'retained', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] }, undefined);
  assert.equal(reviewing.categoryUnavailable.value, false);
  assert.deepEqual(plain(reviewing.profile.value.positionCodes), ['CAPTAIN']);
});

test('动态目录名称、父级部门映射和自定义职务可用，切换部门不清除跨部门兼任', () => {
  const directory = { revision: 1, departments: [
    { id: 'training-root', parentId: null, code: 'TRAINING', name: '军事训练部', legacyDutyGroup: 'TRAINING', sortOrder: 0, isActive: true },
    { id: 'media', parentId: 'training-root', code: 'D_MEDIA', name: '影像科', legacyDutyGroup: null, sortOrder: 1, isActive: true },
  ], positions: [{ code: 'P_NEW', departmentId: 'media', name: '影像干事', description: '', sortOrder: 0, isActive: true },
    { code: 'P_ARCHIVED', departmentId: 'media', name: '原影像负责人', description: '', sortOrder: 1, isActive: false }] };
  registration.configureRegistrationDirectoryResolver(() => directory);
  try {
    assert.equal(registration.registrationGroupLabels.TRAINING, '军事训练部');
    assert.equal(registration.registrationPositionLabels.P_NEW, '影像干事');
    assert.equal(registration.registrationDepartmentGroup('media'), 'TRAINING');
    assert.equal(registration.registrationDepartmentName('media'), '军事训练部 / 影像科');
    const state = fields({ memberType: 'formal', dutyGroup: 'TRAINING', primaryDepartmentId: 'media', positionCodes: ['P_NEW', 'P_ARCHIVED', 'TEAM_ADMIN'] });
    state.normalize();
    assert.deepEqual(plain(state.profile.value.positionCodes), ['P_NEW', 'P_ARCHIVED', 'TEAM_ADMIN']);
    assert.equal(state.profile.value.primaryDepartmentId, 'media');
    assert.equal(registration.registrationPositionDisabled('P_NEW', state.profile.value, all), false);
    assert.equal(registration.registrationPositionDisabled('P_ARCHIVED', state.profile.value, all), false, 'Existing archived assignments remain explicitly removable');
    assert.equal(registration.registrationPositionDisabled('P_ARCHIVED', { memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: [] }, all), true);
  } finally { registration.configureRegistrationDirectoryResolver(() => null); }
});

function publicPage(respond) {
  const calls = [];
  const state = setup('views/RegisterView.vue', 'options,profile,application,credentials,confirmPassword,canSubmitProfile,busy,error,loadOptions,submit,revise', {
    api: async (endpoint, options) => { calls.push({ endpoint, options }); return respond(endpoint, options); },
  });
  state.credentials.password = 'Testing@7264'; state.confirmPassword.value = 'Testing@7264';
  state.profile.value = registration.registrationProfile({ memberType: 'formal', dutyGroup: 'LOGISTICS', positionCodes: ['LOGISTICS_LEAD'] });
  return { ...state, calls };
}

test('未加载、总开关关闭或当前分类关闭时，提交和修改处理器均禁止请求', async () => {
  const state = publicPage(() => { throw new Error('Unexpected request'); });
  state.application.value = { revision: 1 };
  for (const options of [null, { accepting: false, allowedCategories: all }, { accepting: true, allowedCategories: ['RESERVE'] }]) {
    state.options.value = options;
    await state.submit(); await state.revise();
    assert.equal(state.calls.length, 0); assert.equal(state.canSubmitProfile.value, false);
  }
});

test('服务端拒绝过期分类后刷新可选项；刷新失败也禁止继续提交', async () => {
  for (const method of ['submit', 'revise']) {
    const state = publicPage((endpoint) => {
      if (endpoint === '/registration/options') return { accepting: true, allowedCategories: ['RESERVE'] };
      throw new Error('正式役账号注册暂未开放');
    });
    state.options.value = { accepting: true, allowedCategories: all }; state.application.value = { revision: 1 };
    await state[method]();
    assert.equal(state.calls.length, 2); assert.equal(state.canSubmitProfile.value, false);
    assert.match(state.error.value, /暂未开放/);
    await state[method](); assert.equal(state.calls.length, 2);
  }
  const failed = publicPage(() => { throw new Error('网络断开'); });
  failed.options.value = { accepting: true, allowedCategories: all }; await failed.loadOptions();
  assert.equal(failed.options.value, null); assert.equal(failed.canSubmitProfile.value, false);
});

function adminPage(respond, observer = false) {
  const calls = [];
  const state = setup('views/RegistrationReviewView.vue', 'context,allowedCategories,settingsStatus,settingsMessage,registrationState,loading,busy,error,toggleCategory,load', {
    isObserver: vue.ref(observer), api: async (endpoint, options) => {
      calls.push({ endpoint, method: options?.method, body: options?.body && JSON.parse(options.body) });
      return respond(endpoint, options);
    },
  });
  state.context.value = { isOpen: true, allowedCategories: [...all], accepting: true, semester: { id: 'current', name: '当前学期' }, squads: [], squadrons: [] };
  state.allowedCategories.value = [...all]; state.loading.value = false;
  return { ...state, calls };
}

function changeCategory(state, category, checked) {
  const input = { checked };
  return { input, pending: state.toggleCategory(category, { target: input }) };
}

test('开启首个类别即自动开放注册；保存期间阻止连续点击造成未保存状态', async () => {
  let finish;
  const state = adminPage(() => new Promise((resolve) => { finish = resolve; }));
  state.context.value.isOpen = false; state.context.value.allowedCategories = []; state.allowedCategories.value = [];
  const { pending } = changeCategory(state, 'FORMAL', true);
  assert.equal(state.busy.value, true); assert.equal(state.settingsStatus.value, 'saving');
  assert.match(state.settingsMessage.value, /正在自动保存/);
  const second = changeCategory(state, 'RESERVE', true); await second.pending;
  assert.equal(second.input.checked, false);
  assert.equal(state.calls.length, 1); assert.equal(state.calls[0].method, 'PATCH');
  assert.deepEqual(state.calls[0].body, { isOpen: true, allowedCategories: ['FORMAL'] });
  finish({ isOpen: true, allowedCategories: ['FORMAL'], message: '已保存' }); await pending;
  assert.equal(state.context.value.isOpen, true); assert.equal(state.context.value.accepting, true);
  assert.equal(state.registrationState.value, '自主注册已开放');
  assert.equal(state.settingsStatus.value, 'saved'); assert.match(state.settingsMessage.value, /已自动保存/);
  assert.equal(state.busy.value, false);
});

test('关闭一个类别保留其他许可，关闭最后一个类别自动暂停全部注册', async () => {
  const state = adminPage((_endpoint, options) => ({ ...JSON.parse(options.body), message: '已保存' }));
  state.context.value.allowedCategories = ['FORMAL', 'RESERVE']; state.allowedCategories.value = ['FORMAL', 'RESERVE'];
  await changeCategory(state, 'FORMAL', false).pending;
  assert.deepEqual(state.calls[0].body, { isOpen: true, allowedCategories: ['RESERVE'] });
  assert.equal(state.context.value.accepting, true);
  await changeCategory(state, 'RESERVE', false).pending;
  assert.deepEqual(state.calls[1].body, { isOpen: false, allowedCategories: [] });
  assert.equal(state.context.value.isOpen, false); assert.equal(state.context.value.accepting, false);
  assert.deepEqual(plain(state.allowedCategories.value), []);
  assert.equal(state.registrationState.value, '自主注册已暂停'); assert.match(state.settingsMessage.value, /注册已暂停/);
});

test('保存失败恢复已确认的开关并提示重试，重试成功后清除错误', async () => {
  let fail = true;
  const state = adminPage((_endpoint, options) => {
    if (fail) throw new Error('保存失败，请稍后重试');
    return { ...JSON.parse(options.body), message: '已保存' };
  });
  state.context.value.allowedCategories = ['FORMAL']; state.allowedCategories.value = ['FORMAL'];
  await changeCategory(state, 'RESERVE', true).pending;
  assert.deepEqual(plain(state.allowedCategories.value), ['FORMAL']);
  assert.deepEqual(plain(state.context.value.allowedCategories), ['FORMAL']);
  assert.equal(state.settingsStatus.value, 'error'); assert.equal(state.busy.value, false);
  assert.match(state.error.value, /保存失败/); assert.match(state.settingsMessage.value, /已恢复/);
  fail = false; await changeCategory(state, 'RESERVE', true).pending;
  assert.deepEqual(plain(state.allowedCategories.value), ['FORMAL', 'RESERVE']);
  assert.equal(state.error.value, ''); assert.equal(state.settingsStatus.value, 'saved');
});

test('旧暂停设置保留的分类读取时均显示关闭，开启一类不会重新开放其他旧分类', async () => {
  const state = adminPage((endpoint, options) => endpoint === '/registration/admin/context'
    ? { ...state.context.value, isOpen: false, allowedCategories: all, accepting: false }
    : endpoint.startsWith('/registration/admin?') ? { items: [], total: 0, counts: {} }
    : { ...JSON.parse(options.body), message: '已保存' });
  await state.load();
  assert.deepEqual(plain(state.allowedCategories.value), []);
  assert.equal(state.registrationState.value, '自主注册已暂停');
  assert.equal(state.calls.filter(call => call.method === 'PATCH').length, 0);
  await changeCategory(state, 'RESERVE', true).pending;
  assert.deepEqual(state.calls.at(-1).body, { isOpen: true, allowedCategories: ['RESERVE'] });
});

test('只读、加载中或没有设置时不写入，并恢复被触发控件的已确认状态', async () => {
  const observer = adminPage(() => { throw new Error('Unexpected request'); }, true);
  const readOnlyChange = changeCategory(observer, 'FORMAL', false); await readOnlyChange.pending;
  assert.equal(observer.calls.length, 0); assert.equal(readOnlyChange.input.checked, true);
  const loading = adminPage(() => { throw new Error('Unexpected request'); }); loading.loading.value = true;
  await changeCategory(loading, 'FORMAL', false).pending; assert.equal(loading.calls.length, 0);
  const missing = adminPage(() => { throw new Error('Unexpected request'); }); missing.context.value = null; missing.allowedCategories.value = [];
  const missingChange = changeCategory(missing, 'RESERVE', true); await missingChange.pending;
  assert.equal(missing.calls.length, 0); assert.equal(missingChange.input.checked, false);
});

test('较早的刷新响应不能覆盖后来已自动保存的许可', async () => {
  let finishOld, contextReads = 0;
  const state = adminPage((endpoint, options) => {
    if (endpoint === '/registration/admin/context') {
      if (++contextReads === 1) return new Promise(resolve => { finishOld = resolve; });
      return { ...state.context.value, allowedCategories: ['FORMAL'] };
    }
    if (endpoint.startsWith('/registration/admin?')) return { items: [], total: 0, counts: {} };
    return { ...JSON.parse(options.body), message: '已保存' };
  });
  const older = state.load(); await state.load();
  await changeCategory(state, 'RESERVE', true).pending;
  finishOld({ ...state.context.value, isOpen: false, allowedCategories: all }); await older;
  assert.deepEqual(plain(state.allowedCategories.value), ['FORMAL', 'RESERVE']);
  assert.equal(state.context.value.isOpen, true); assert.equal(state.settingsStatus.value, 'saved');
});

test('没有进行中的学期时可保存类别许可，但不宣称当前可以提交申请', async () => {
  const state = adminPage((_endpoint, options) => ({ ...JSON.parse(options.body), message: '已保存' }));
  state.context.value.semester = null;
  state.context.value.isOpen = false; state.context.value.allowedCategories = []; state.allowedCategories.value = [];
  await changeCategory(state, 'FORMAL', true).pending;
  assert.equal(state.context.value.isOpen, true); assert.equal(state.context.value.accepting, false);
  assert.match(state.settingsMessage.value, /暂不能提交/); assert.equal(state.registrationState.value, '自主注册暂不可用');
});
