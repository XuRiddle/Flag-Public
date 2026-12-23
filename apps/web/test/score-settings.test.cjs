const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vue = require('vue');

function setup() {
  const content = fs.readFileSync(path.join(__dirname, '../src/score-settings.ts'), 'utf8');
  const source = ts.transpileModule(content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const calls = [], editor = {};
  const initial = { semester: { id: 's', status: 'ACTIVE' }, version: 'v1', sections: {
    schedule: { location: '操场' }, leave: { SICK_LEAVE: { reserve: 0, other: -1 } },
    tasks: { normal: { LARGE: 3, SMALL: 1 } }, training: { WEEKDAY: 0, WEEKEND: 0, SPECIAL: null },
  } };
  const api = async (url, options) => {
    if (!options) return structuredClone(initial);
    calls.push({ url, ...JSON.parse(options.body) });
    return { message: '设置已保存', version: 'v' + (calls.length + 1) };
  };
  new Function('exports', 'require', source)(editor, key => key === 'vue' ? vue : { api, isObserver: vue.ref(false) });
  return { ...editor.createScoreEditor(), calls };
}

test('分项保存只写本栏，训练默认页共享请假和最新版本，不夹带其他草稿', async () => {
  const editor = setup();
  await editor.load();
  const { schedule, leave, tasks } = editor.sections.value;
  tasks.normal.SMALL = -2;
  leave.SICK_LEAVE.reserve = 1.5;
  schedule.location = '新地点';
  await editor.save('leave');
  assert.deepEqual(Object.keys(editor.calls[0].sections), ['leave']);
  assert.equal(editor.calls[0].sections.leave.SICK_LEAVE.reserve, 1.5);
  assert.ok(editor.dirty('tasks') && editor.dirty('schedule') && !editor.dirty('leave'));
  leave.SICK_LEAVE.reserve = -3;
  await editor.save('schedule');
  assert.equal(editor.calls[1].expectedVersion, 'v2');
  assert.deepEqual(Object.keys(editor.calls[1].sections), ['schedule','leave']);
  assert.equal(editor.calls[1].sections.leave.SICK_LEAVE.reserve, -3);
  assert.ok(editor.dirty('tasks') && !editor.dirty('schedule') && !editor.dirty('leave'));
  await editor.save('tasks');
  assert.equal(editor.calls[2].expectedVersion, 'v3');
  assert.equal(editor.calls[2].sections.tasks.normal.SMALL, -2);
  assert.equal(editor.hasDraft.value, false);
});

test('未完成的分值不能作为空的特殊训练分值保存，且不影响其他分类', async () => {
  const editor = setup();
  await editor.load();
  editor.sections.value.training.SPECIAL = NaN;
  assert.ok(editor.dirty('training'));
  await editor.save('training');
  assert.equal(editor.calls.length, 0);
  assert.match(editor.feedback.value.training.error, /分值格式/);
  editor.sections.value.leave.SICK_LEAVE.other = 0;
  await editor.save('leave');
  assert.equal(editor.calls.length, 1);
  assert.ok(editor.dirty('training'));
});
