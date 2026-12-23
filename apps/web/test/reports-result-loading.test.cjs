const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const component = readFileSync(path.join(__dirname, '../src/views/ReportsView.vue'), 'utf8');
const script = component.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
const code = ts.transpileModule(script + '\nthis.state={loadSemesters,selectSemester,selectedCollege,visibleMembers,reviewGroups,totals,loadResults,selectedSemesterId,results,policy,loading,error,ruleGroups,signedPoints,scoreClass,exportPath,revisionLabel,canRecalculate,recalculated,notice};', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture(api, role = 'admin', globalCapabilities = ['report.export','score.manage'], query) {
  const scope = vue.effectScope();
  const route = vue.reactive({ query: query ?? {} });
  const sandbox = vm.createContext({
    ...vue, Error, AbortController, api,
    penaltyLabels: { WEEKDAY_LEAVE: '小训练请假' }, manualScoreLabels: { NATIONAL_COMPETITION: '参加国赛' },
    useRoute: () => route, useRouter: () => ({ replace: ({query}) => { route.query = query; } }),
    watch: query ? vue.watch : () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    session: { user: { role, globalCapabilities } },
  });
  scope.run(() => vm.runInContext(code, sandbox));
  return { ...sandbox.state, stop: () => scope.stop() };
}

test('计分对照按实际正负显示，旧任务的异常反号，独立任务分值允许为零', (t) => {
  const view = fixture();
  t.after(view.stop);
  const policy = {
    taskRewards: { LARGE: 3, SMALL: 1 },
    penalties: { WEEKDAY_LEAVE: { reserve: 4, other: -2 } },
    trainingDefaults: { specialLeavePenalty: { reserve: -1.5, other: 0 } },
  };
  const rows = () => Object.fromEntries(view.ruleGroups.value.flatMap(group =>
    group.rows.map(row => [row.name, Array.from(row.values, view.signedPoints)])));
  view.policy.value = policy;
  assert.deepEqual(rows()['大任务'], ['+3', '-3']);
  assert.deepEqual(rows()['小训练请假'], ['-4', '+2']);
  assert.deepEqual(rows()['特殊训练请假（非病假）'], ['+1.5', '0']);
  assert.deepEqual(rows()['特殊训练'], ['未设置']);
  view.policy.value = {
    ...policy, taskRewards: { LARGE: -4, SMALL: 2 }, taskExceptions: { LARGE: 0, SMALL: 1 },
    normalTrainingScores: { WEEKDAY: 2, WEEKEND: 0 }, specialTrainingReward: -1,
    manualScores: { NATIONAL_COMPETITION: { reserve: 40, other: -5 } }, achievementFactors: { SECOND: 0.75 },
  };
  assert.deepEqual(rows()['大任务'], ['-4', '0']);
  assert.deepEqual(rows()['小任务'], ['+2', '+1']);
  assert.deepEqual(rows()['小训练'], ['+2']);
  assert.deepEqual(rows()['特殊训练'], ['-1']);
  assert.deepEqual(rows()['参加国赛'], ['+40', '-5']);
  assert.equal(view.ruleGroups.value.at(-1).factors.SECOND, 0.75);
  assert.deepEqual([-2, 0, 3, null].map(view.scoreClass), ['negative', '', 'positive', '']);
});

test('切换学期时清除旧结果和规则，读取失败后不显示另一学期规则', async (t) => {
  const view = fixture(async (url) => {
    if (url === '/semesters/a/results') return { semester: { id: 'a' } };
    if (url === '/scoring/config/a') return { config: { baseScore: 100 } };
    throw new Error('新学期读取失败');
  });
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  await view.loadResults();
  assert.equal(view.policy.value.baseScore, 100);
  view.selectedSemesterId.value = 'b';
  const loading = view.loadResults();
  assert.equal(view.results.value, null);
  assert.equal(view.policy.value, null);
  await loading;
  assert.equal(view.results.value, null);
  assert.equal(view.policy.value, null);
  assert.equal(view.error.value, '新学期读取失败');
});

test('旧学期的迟到错误不会清除当前已加载的结果或新请求加载状态', async (t) => {
  const pending = new Map();
  const view = fixture((url) => new Promise((resolve, reject) => pending.set(url, { resolve, reject })));
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  const old = view.loadResults();
  view.selectedSemesterId.value = 'b';
  const next = view.loadResults();
  pending.get('/semesters/a/results').reject(new Error('旧请求失败'));
  await old;
  assert.equal(view.loading.value, true);
  assert.equal(view.error.value, '');
  pending.get('/semesters/b/results').resolve({ semester: { id: 'b' } });
  await new Promise(resolve => setImmediate(resolve));
  pending.get('/scoring/config/b').resolve({ config: { baseScore: 120 } });
  await next;
  assert.equal(view.results.value.semester.id, 'b');
  assert.equal(view.policy.value.baseScore, 120);
});

const closedResult = (version = 'v2') => ({
  semester: { id: 'a', name: '历史学期', status: 'CLOSED' }, finalized: true,
  revisionId: version, revisions: [{ id: 'v2', number: 2 }, { id: 'v1', number: 1 }],
  config: { baseScore: version === 'original' ? 100 : 150 },
  members: [{ score: version === 'original' ? 95 : 145 }],
});

test('从换届进入指定学期，错误链接禁止误导出当前学期，手动换学期重置书院', async (t) => {
  const calls = [];
  const view = fixture(async url => {
    calls.push(url);
    if (url === '/semesters') return [{id:'b', isActive:true}, {id:'a', isActive:false}];
    if (url === '/semesters/a/results') return closedResult();
    return {semester:{id:'b',status:'ACTIVE'},config:{},members:[],finalized:false};
  }, 'admin', ['report.export'], { semesterId:'a' });
  t.after(view.stop);
  await view.loadSemesters();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.results.value.semester.id,'a');
  assert.equal(view.exportPath('volunteer-hours'), '/reports/volunteer-hours.xlsx?semesterId=a&revisionId=v2');
  view.selectedCollege.value = '未填写';
  view.selectSemester('invalid');
  await vue.nextTick();
  assert.equal(view.selectedSemesterId.value,'');
  assert.equal(view.results.value,null);
  assert.match(view.error.value,/重新选择学期/);
  assert.equal(view.selectedCollege.value,'');
  view.selectSemester('b');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.results.value.semester.id,'b');
  assert.equal(view.revisionLabel.value,'未结算估算');
  assert.deepEqual(calls,['/semesters','/semesters/a/results','/semesters/b/results']);
});

test('书院筛选只影响时长表和预览，保留旧版本，合计不含待入账分数', async (t) => {
  const members = [
    {college:'甲书院',volunteerHours:10.1,pendingAddition:1.75,pendingDeduction:2},
    {college:'甲书院',volunteerHours:0.2,pendingAddition:0.5,pendingDeduction:0},
    {college:null,volunteerHours:15,pendingAddition:2,pendingDeduction:1.5,missingStudentNo:true,memberType:'retired'},
  ];
  const view = fixture(async () => ({...closedResult('original'),members}));
  t.after(view.stop);
  view.selectedSemesterId.value='a';
  await view.loadResults('original');
  view.selectedCollege.value='甲书院';
  assert.equal(view.visibleMembers.value.length,2);
  assert.equal(view.reviewGroups.value.length,0);
  assert.deepEqual({...view.totals.value},{hours:10.3,addition:2.25,deduction:2});
  assert.equal(view.exportPath('volunteer-hours'),'/reports/volunteer-hours.xlsx?semesterId=a&revisionId=original&college='+encodeURIComponent('甲书院'));
  assert.equal(view.exportPath('semester'),'/reports/semester.xlsx?semesterId=a&revisionId=original');
  assert.equal(view.exportPath('leaves'),'/reports/leaves.xlsx?semesterId=a');
  view.selectedCollege.value='未填写';
  assert.equal(view.visibleMembers.value.length,1);
  assert.equal(view.totals.value.hours,15);
  assert.equal(view.reviewGroups.value.length,3);
});

test('已结算学期默认读最新版本，查看与导出沿用同一版，原始结算和历史版不能直接重算', async (t) => {
  const calls = [];
  const view = fixture(async url => {
    calls.push(url);
    return closedResult(new URL(url, 'https://localhost').searchParams.get('revisionId') || 'v2');
  });
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  await view.loadResults();
  assert.equal(view.revisionLabel.value, '重算第 2 版');
  assert.equal(view.canRecalculate.value, true);
  assert.equal(view.exportPath('semester'), '/reports/semester.xlsx?semesterId=a&revisionId=v2');
  assert.equal(view.exportPath('leaves'), '/reports/leaves.xlsx?semesterId=a');
  await view.loadResults('original');
  assert.equal(view.revisionLabel.value, '原始结算');
  assert.equal(view.results.value.members[0].score, 95);
  assert.equal(view.policy.value.baseScore, 100);
  assert.equal(view.canRecalculate.value, false);
  assert.equal(view.exportPath('semester'), '/reports/semester.xlsx?semesterId=a&revisionId=original');
  await view.loadResults('v1');
  assert.equal(view.revisionLabel.value, '重算第 1 版');
  assert.equal(view.canRecalculate.value, false);
  assert.equal(view.exportPath('semester'), '/reports/semester.xlsx?semesterId=a&revisionId=v1');
  assert.deepEqual(calls, ['/semesters/a/results','/semesters/a/results?revisionId=original','/semesters/a/results?revisionId=v1']);
});

test('允许导出的普通队员只能读版本，学期切换后忽略旧版确认响应', async (t) => {
  const calls = [];
  const view = fixture(async url => { calls.push(url); return { ...closedResult(), config:undefined }; }, 'member');
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  await view.loadResults();
  assert.equal(view.canRecalculate.value, false);
  assert.equal(view.policy.value, null);
  assert.equal(view.results.value.revisionId, 'v2');
  view.selectedSemesterId.value = 'b';
  view.recalculated('a', 'v3', '旧版提示');
  assert.equal(view.notice.value, '');
  assert.deepEqual(calls, ['/semesters/a/results']);
});

test('管理员需要全队计分管理与导出权限才能预览重算，不能重算进行中学期', async (t) => {
  const limited = fixture(async () => closedResult(), 'admin', ['report.export']);
  const current = fixture(async () => ({ ...closedResult(), semester:{ id:'a',status:'ACTIVE' },finalized:false }));
  t.after(limited.stop);
  t.after(current.stop);
  for (const view of [limited,current]) {
    view.selectedSemesterId.value='a';
    await view.loadResults();
    assert.equal(view.canRecalculate.value,false);
  }
  assert.equal(current.exportPath('semester'),'/reports/semester.xlsx?semesterId=a');
});

test('切换同一学期的结算版本时，旧响应不能覆盖所选版本或导出路径', async (t) => {
  let resolveOld;
  const view = fixture(url => url.endsWith('=original') ? new Promise(resolve => { resolveOld = resolve; }) : closedResult('v1'));
  t.after(view.stop);
  view.selectedSemesterId.value = 'a';
  const prior = view.loadResults('original');
  await view.loadResults('v1');
  resolveOld(closedResult('original'));
  await prior;
  assert.equal(view.results.value.revisionId, 'v1');
  assert.equal(view.policy.value.baseScore, 150);
  assert.equal(view.exportPath('semester'), '/reports/semester.xlsx?semesterId=a&revisionId=v1');
});

const modalSource = readFileSync(path.join(__dirname, '../src/components/SemesterRecalculation.vue'), 'utf8');
const modalCode = ts.transpileModule(modalSource.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '')
  + '\nthis.state={inspect,save,close,preview,confirmation,error,canSave,dialog};', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function modal(api) {
  const events = [];
  const sandbox = vm.createContext({ ...vue, AbortController, Error, api, onBeforeUnmount() {},
    defineProps: () => ({semester:{id:'a'},disabled:false}), defineEmits: () => (...args) => events.push(args) });
  vm.runInContext(modalCode, sandbox);
  sandbox.state.dialog.value = { showModal(){ this.open=true; }, close(){ this.open=false; } };
  return { ...sandbox.state, events };
}

test('重算须先预览、有实际变化并输入指定文字，确认只能提交当前预览一次', async () => {
  let answer, count = 0;
  const view = modal(async (url, options) => {
    assert.equal(options.method, 'POST');
    if (url.endsWith('preview')) return { token:'t7', changedMembers:0,changedRecords:2 };
    assert.equal(url,'/semesters/a/recalculate');
    assert.deepEqual(JSON.parse(options.body), { token:'t7',confirmation:'确认重算' });
    count++;
    return new Promise(resolve => { answer=resolve; });
  });
  await view.save();
  assert.equal(count,0);
  await view.inspect();
  view.confirmation.value='确认';
  assert.equal(view.canSave.value,false);
  view.confirmation.value='确认重算';
  assert.equal(view.canSave.value,true);
  const saved = view.save();
  await view.save();
  view.close();
  assert.equal(view.dialog.value.open,true);
  assert.equal(count,1);
  answer({ revisionId:'v3',message:'新版本已生成' });
  await saved;
  assert.deepEqual(view.events,[['created','a','v3','新版本已生成']]);
  assert.equal(view.dialog.value.open,false);
});

test('无变化时禁止重算，预览过期后须重新核对并确认；关闭后迟到的预览无效', async () => {
  let number=0, answer;
  const view = modal(async url => {
    if (!url.endsWith('preview')) throw new Error('请重新预览');
    if (++number===3) return new Promise(resolve=>{ answer=resolve; });
    return { token:'t'+number,changedMembers:number-1,changedRecords:0 };
  });
  await view.inspect();
  view.confirmation.value='确认重算';
  assert.equal(view.canSave.value,false);
  await view.inspect();
  assert.equal(view.confirmation.value,'');
  view.confirmation.value='确认重算';
  await view.save();
  assert.equal(view.preview.value,null);
  assert.equal(view.error.value,'请重新预览');
  assert.equal(view.confirmation.value,'');
  const late=view.inspect();
  view.close();
  answer({ token:'t3', changedMembers:2, changedRecords:1 });
  await late;
  assert.equal(view.preview.value,null);
  assert.equal(view.dialog.value.open,false);
});
