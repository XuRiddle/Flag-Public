const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

const read = (file) => readFileSync(path.join(__dirname, '../src', file), 'utf8');
const modules = new Map();
function moduleExports(file) {
  if (!modules.has(file)) {
    const exports = {};
    const compiled = ts.transpileModule(read(file + '.ts'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    vm.runInNewContext(compiled, { exports, require: (id) => moduleExports(id.replace(/^\.\//, '')) });
    modules.set(file, exports);
  }
  return modules.get(file);
}

test('任务逐场默认筛选正式役，切换视图后保留各自设置的队员类别', () => {
  const component = read('views/TaskAssignmentReferenceView.vue').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('assignment.ts', component, ts.ScriptTarget.Latest, true);
  const source = ast.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(ast)).join('\n');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const data = [
    { id: 'formal', displayName: '正式役队员', username: '001', memberType: 'formal' },
    { id: 'reserve', displayName: '预备役队员', username: '002', memberType: 'reserve_first' },
  ].map((member) => ({ ...member, taskCandidate: true, training: {}, task: {} }));
  const report = vue.ref({ sessions: [] });
  const context = {
    ...vue, ...moduleExports('member-profile'), ...moduleExports('task-assignment'),
    IconFlag: {}, IconCalendarCheck: {}, IconUsers: {}, displayAccountId: (id) => id,
    useParticipationReport: () => ({ semesters: vue.ref([{ id: 'active', isActive: true }]),
      selectedSemesterId: vue.ref('active'), members: vue.ref(data), report }),
  };
  vm.runInNewContext(compiled + '\nthis.state={view,memberCategory,visibleMembers};', context);
  const { view, memberCategory, visibleMembers } = context.state;
  const ids = () => Array.from(visibleMembers.value, (member) => member.id).sort();
  assert.equal(memberCategory.value, 'formal');
  assert.deepEqual(ids(), ['formal']);
  view.value = 'TRAINING';
  assert.equal(memberCategory.value, '');
  assert.deepEqual(ids(), ['formal', 'reserve']);
  memberCategory.value = 'reserve';
  assert.deepEqual(ids(), ['reserve']);
  view.value = 'TASK';
  assert.equal(memberCategory.value, 'formal');
  memberCategory.value = '';
  assert.deepEqual(ids(), ['formal', 'reserve']);
  view.value = 'TRAINING';
  assert.equal(memberCategory.value, 'reserve');
  report.value = {};
  assert.equal(memberCategory.value, '');
  assert.deepEqual(ids(), ['formal', 'reserve']);
});
