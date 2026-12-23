const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function setup(component, bindings, api) {
  const file = path.join(__dirname, '../src', component + '.vue');
  const source = readFileSync(file, 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const script = ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(ast)).join('\n');
  const js = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return vm.runInNewContext(js + '\n({' + bindings + '})', {
    ref: vue.ref, computed: vue.computed, reactive: vue.reactive, onMounted() {},
    session: { user: { role: 'admin' } }, defineProps: () => ({}), defineEmits: () => () => {},
    crypto: webcrypto, api,
  });
}

test('按职责计分展示正负预设，零分不提交，其他事项只能登记负数', async () => {
  const submitted = [];
  const view = setup('components/DeductionForm', 'load,form,preset,submit,canSubmit', async (url, options) => {
    if (url === '/scoring/deduction-options') return {
      targets: [
        { id: 'reserve', signedPresets: { TRAINING_LATE: 1.25, ABSENT: 0 }, presets: { TRAINING_LATE: -1.25 } },
        { id: 'formal', presets: { TRAINING_LATE: 2 } },
      ],
      reasons: [], semester: { startsOn: '2026-01-01', endsOn: '2026-12-31' }, policyVersion: 'cfg-1',
    };
    submitted.push(JSON.parse(options.body));
    return { message: '已登记' };
  });
  await view.load();
  assert.equal(view.preset.value, 1.25);
  await view.submit();
  assert.equal(submitted[0].points, undefined);
  assert.equal(submitted[0].expectedVersion, 'cfg-1');
  view.form.reason = 'ABSENT';
  assert.equal(view.canSubmit.value, false);
  await view.submit();
  view.form.userId = 'formal';
  view.form.reason = 'TRAINING_LATE';
  assert.equal(view.preset.value, -2);
  view.form.reason = 'OTHER';
  view.form.description = '手工登记说明';
  for (const value of [null, 0, 1, -1001]) {
    view.form.points = value;
    await view.submit();
  }
  assert.equal(submitted.length, 1);
  view.form.points = -2.75;
  await view.submit();
  assert.equal(submitted[1].points, 2.75);
});

test('计分事项预览按身份和竞赛等级匹配，禁止越权扣分，提交时携带当前版本', async () => {
  const submitted = [];
  const view = setup('views/ScoringView', 'loadSummary,form,openEventForm,eventPoints,createEvent', async (url, options) => {
    if (url === '/scoring/summary') return { semester: { id: '1' }, members: [
      { id: 'formal', memberType: 'formal', canDeduct: false },
      { id: 'reserve', memberType: 'reserve_second', canDeduct: true },
    ] };
    if (url === '/scoring/options') return {
      policyVersion: 'cfg-2', achievementLevels: [],
      eventTypes: [
        { value: 'UNIVERSITY_FLAG_TASK', points: { reserve: 5, other: -1.25 } },
        { value: 'MUNICIPAL_COMPETITION', pointsByLevel: { FIRST: { reserve: 3, other: 0 }, THIRD: { reserve: -2, other: 1 } } },
      ],
    };
    submitted.push(JSON.parse(options.body));
    return { message: '已登记' };
  });
  await view.loadSummary();
  await view.openEventForm();
  assert.equal(view.eventPoints.value, -1.25);
  await view.createEvent();
  view.form.eventType = 'MUNICIPAL_COMPETITION';
  assert.equal(view.eventPoints.value, 0);
  await view.createEvent();
  assert.equal(submitted.length, 0);
  view.form.userId = 'reserve';
  assert.equal(view.eventPoints.value, 3);
  view.form.achievementLevel = 'THIRD';
  assert.equal(view.eventPoints.value, -2);
  await view.createEvent();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].expectedVersion, 'cfg-2');
  assert.equal(submitted[0].achievementLevel, 'THIRD');
  assert.equal(submitted[0].customPoints, undefined);
});
