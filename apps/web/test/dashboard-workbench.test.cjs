const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '../src/dashboard-workbench.ts'), 'utf8');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: exportsObject });
const { buildWorkbench, pendingWorkbenchItems } = exportsObject;
const base = ['leave.submit', 'asset.loan.submit', 'score.read.own'];
const user = (capabilities = [], extra = {}) => ({ id: 'test', displayName: '测试队员', username: 'test', role: 'member', memberType: 'formal', orgUnit: '训练组', capabilities: [...base, ...capabilities], ...extra });
const ids = (profile) => Array.from(profile.actions, (action) => action.id);
const dailyIds = (profile) => Array.from(profile.dailyActions, (action) => action.id);

test('借用、归还和库存工作台入口进入对应页面，并保留快捷操作及逾期筛选', () => {
  const logistics = buildWorkbench(user(['asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage', 'asset.loan.return.manage']));
  const targets = new Map(logistics.actions.map((action) => [action.id, action.to]));
  assert.equal(logistics.dailyActions.find((action) => action.id === 'uniform-apply').to, '/asset-borrow?apply=uniform');
  assert.equal(targets.get('uniform-dispatch'), '/asset-borrow');
  assert.equal(targets.get('stock'), '/assets?action=stock');
  assert.equal(targets.get('returns'), '/asset-return');
  assert.equal(targets.get('overdue'), '/asset-return?loanStatus=OVERDUE');
  const publicity = buildWorkbench(user(['asset.non_uniform.issue', 'asset.non_uniform.consume', 'asset.loan.return.manage']));
  assert.equal(publicity.actions.find((action) => action.id === 'issue').to, '/asset-borrow?action=issue');
  assert.equal(publicity.actions.find((action) => action.id === 'consume').to, '/assets?action=consume');
});

test('普通队员优先显示个人流程，预备役额外显示我的分队', () => {
  const normal = buildWorkbench(user());
  assert.equal(normal.kind, 'member');
  assert.deepEqual(dailyIds(normal), ['leave', 'uniform-apply']);
  assert.deepEqual(ids(normal), ['loans', 'score']);
  assert.equal(normal.personalActions.find((item) => item.id === 'score').to, '/scoring?tab=attendance');
  assert.ok(!ids(normal).some((id) => ['attendance', 'uniform-review', 'stock', 'squads'].includes(id)));
  assert.ok(ids(buildWorkbench(user(['organization.squad.join'], { memberType: 'reserve_first' }))).includes('my-squad'));
});

test('刀手独立保留日常事务，并增加排期、考勤和审批按钮；兼任分队长合并职权', () => {
  const profile = buildWorkbench(user(['attendance.manage', 'attendance.read.managed', 'leave.review.formal', 'organization.squad.manage', 'organization.squad.read.managed']));
  assert.deepEqual(dailyIds(profile), ['leave', 'uniform-apply']);
  assert.deepEqual(ids(profile).slice(0, 5), ['schedule', 'schedule-task', 'attendance', 'task-attendance', 'leave-review']);
  assert.ok(ids(profile).includes('squads'));
  assert.equal(new Set(ids(profile)).size, ids(profile).length);
  assert.equal(profile.actions.find((item) => item.id === 'schedule').to, '/calendar?action=schedule');
  assert.equal(profile.actions.find((item) => item.id === 'schedule-task').to, '/calendar?action=schedule-task');
  assert.equal(profile.actions.find((item) => item.id === 'attendance').to, '/training-attendance');
  assert.equal(profile.actions.find((item) => item.id === 'task-attendance').to, '/task-attendance');
  assert.deepEqual(Array.from(profile.duties), ['刀手', '分队长']);
});

test('刀手拥有志愿计分查看权限后，工作台的个人考勤仍直达个人记录', () => {
  const profile = buildWorkbench(user(['leave.review.formal', 'score.workspace.read']));
  assert.equal(profile.personalActions.find((item) => item.id === 'score').to, '/scoring?tab=attendance');
  assert.equal(profile.actions.find((item) => item.id === 'team-score').to, '/scoring?tab=attendance');
});

test('分队长从主页快捷入口直接打开志愿计分的我的考勤页签', () => {
  const profile = buildWorkbench(user(['organization.squad.manage', 'organization.squad.read.managed', 'score.workspace.read.squad']));
  assert.equal(profile.personalActions.find((item) => item.id === 'score').to, '/scoring?tab=attendance');
  assert.equal(profile.actions.find((item) => item.id === 'team-score').to, '/scoring?tab=attendance');
});

test('分队长仅显示已有管理功能，不开放训练或新建分队', () => {
  const profile = buildWorkbench(user(['leave.review.squad', 'organization.squad.manage', 'organization.squad.read.managed']));
  assert.equal(profile.kind, 'squad');
  assert.ok(ids(profile).includes('leave-review'));
  assert.ok(ids(profile).includes('squads'));
  assert.ok(!ids(profile).some((id) => ['schedule', 'attendance', 'organization'].includes(id)));
});

test('有分队考勤权限时主页提供两个考勤入口，排期仍需要场次管理权限', () => {
  const profile = buildWorkbench(user(['organization.squad.manage', 'organization.squad.read.managed', 'attendance.records.manage.squad']));
  assert.equal(profile.kind, 'squad');
  assert.equal(profile.actions.find(item => item.id === 'attendance').to, '/training-attendance');
  assert.equal(profile.actions.find(item => item.id === 'task-attendance').to, '/task-attendance');
  assert.ok(!ids(profile).some(id => ['schedule', 'schedule-task'].includes(id)));
});

test('后勤组员可审批但不维护库存，只有组长显示库存维护与礼服出库', () => {
  const capabilities = ['asset.uniform.review', 'asset.loan.return.manage'];
  const member = buildWorkbench(user(capabilities));
  assert.deepEqual(dailyIds(member), ['leave', 'uniform-apply']);
  assert.deepEqual(ids(member).slice(0, 2), ['uniform-review', 'returns']);
  assert.ok(!ids(member).includes('stock'));
  assert.ok(!ids(member).includes('uniform-dispatch'));
  const leader = buildWorkbench(user([...capabilities, 'asset.uniform.dispatch', 'asset.stock.manage']));
  assert.ok(ids(leader).includes('uniform-dispatch'));
  assert.ok(ids(leader).includes('stock'));
  assert.equal(leader.duties[0], '后勤组组长');
});

test('活动宣教组显示非礼服经办流程，组长身份不额外获得仓库或审批权限', () => {
  const profile = buildWorkbench(user(['asset.non_uniform.issue', 'asset.non_uniform.consume', 'asset.loan.return.manage']), { dutyGroup: 'PUBLICITY', positionCodes: ['PUBLICITY_LEAD'] });
  assert.equal(profile.duties[0], '活动宣教组组长');
  assert.deepEqual(dailyIds(profile), ['leave', 'uniform-apply']);
  assert.deepEqual(ids(profile), ['issue', 'consume', 'returns']);
  assert.ok(!ids(profile).some((id) => ['stock', 'uniform-review', 'uniform-dispatch'].includes(id)));
});

test('非主席团各岗位均独立保留请假销假和礼服借用，不占用职权按钮的位置', () => {
  const roles = [
    { name: '预备役第一学期', memberType: 'reserve_first', capabilities: ['organization.squad.join'] },
    { name: '预备役第二学期', memberType: 'reserve_second', capabilities: ['organization.squad.join'] },
    { name: '普通正式役', memberType: 'formal', capabilities: [] },
    { name: '留队队员', memberType: 'retained', capabilities: [] },
    { name: '退役队员', memberType: 'retired', capabilities: [] },
    { name: '刀手', capabilities: ['attendance.manage', 'attendance.read.managed', 'leave.review.formal'] },
    { name: '分队长', role: 'leader', capabilities: ['leave.review.squad', 'organization.squad.manage', 'organization.squad.read.managed'] },
    { name: '后勤组员', capabilities: ['asset.uniform.review', 'asset.loan.return.manage'] },
    { name: '后勤组长', capabilities: ['asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage', 'asset.loan.return.manage'] },
    { name: '活动宣教组员', capabilities: ['asset.non_uniform.issue', 'asset.non_uniform.consume', 'asset.loan.return.manage'] },
    { name: '活动宣教组长', capabilities: ['asset.non_uniform.issue', 'asset.non_uniform.consume', 'asset.loan.return.manage'], positions: ['PUBLICITY_LEAD'] },
    { name: '兼任多个岗位', capabilities: ['attendance.manage', 'attendance.read.managed', 'leave.review.formal', 'organization.squad.manage', 'organization.squad.read.managed', 'asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage', 'asset.loan.return.manage'] },
  ];
  for (const role of roles) {
    const profile = buildWorkbench(user(role.capabilities, { role: role.role ?? 'member', memberType: role.memberType ?? 'formal' }), { dutyGroup: null, positionCodes: role.positions ?? [] });
    assert.deepEqual(dailyIds(profile), ['leave', 'uniform-apply'], role.name);
    assert.equal(profile.dailyActions[0].to, '/leaves', role.name);
    assert.equal(profile.dailyActions[1].to, '/asset-borrow?apply=uniform', role.name);
    const all = [...dailyIds(profile), ...ids(profile)];
    assert.equal(new Set(all).size, all.length, role.name);
  }
});

test('组合岗位保留超过六项职权按钮，不挤掉日常事务或后续岗位操作', () => {
  const profile = buildWorkbench(user(['attendance.manage', 'attendance.read.managed', 'leave.review.formal', 'organization.squad.manage', 'organization.squad.read.managed', 'asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage', 'asset.loan.return.manage']));
  assert.deepEqual(dailyIds(profile), ['leave', 'uniform-apply']);
  assert.deepEqual(ids(profile), ['schedule', 'schedule-task', 'attendance', 'task-attendance', 'leave-review', 'squads', 'uniform-review', 'uniform-dispatch', 'stock', 'returns', 'overdue', 'team-score']);
});

test('固定入口仍遵循当前个人权限，不重新显示已撤销的操作', () => {
  for (const revoked of ['leave.submit', 'asset.loan.submit']) {
    const profile = buildWorkbench(user([], { capabilities: ['leave.review.formal', ...base.filter((code) => code !== revoked)] }));
    const hidden = revoked === 'leave.submit' ? 'leave' : 'uniform-apply';
    const retained = hidden === 'leave' ? 'uniform-apply' : 'leave';
    assert.ok(!dailyIds(profile).includes(hidden));
    assert.equal(dailyIds(profile)[0], retained);
    assert.ok(ids(profile).includes('leave-review'));
  }
});

test('已失效或被拒绝的能力不会因岗位名再次显示', () => {
  const profile = buildWorkbench(user(['leave.review.formal']), { dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'] });
  assert.ok(!ids(profile).includes('attendance'));
  assert.ok(!ids(profile).includes('schedule'));
  assert.ok(!ids(buildWorkbench(user(['attendance.manage']))).includes('attendance'));
  assert.ok(!ids(buildWorkbench(user([], { orgUnit: '后勤组' }))).includes('stock'));
});

test('主席团显示综合管理入口，参观者即使带有旧写权限仍只显示查看入口', () => {
  const all = ['attendance.read.managed', 'attendance.manage', 'asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage', 'leave.review.formal'];
  const admin = buildWorkbench(user(all, { role: 'admin' }));
  assert.equal(ids(admin)[0], 'all-todos');
  assert.deepEqual(dailyIds(admin), []);
  const observer = buildWorkbench(user(all, { role: 'observer' }));
  assert.equal(observer.kind, 'observer');
  assert.deepEqual(dailyIds(observer), []);
  assert.ok(ids(observer).every((id) => id.endsWith('-read')));
  assert.ok(observer.actions.every((action) => !action.to.includes('action=') && !action.to.includes('apply=')));
  assert.ok(!Array.from(observer.personalActions, (action) => action.id).includes('uniform-apply'));
  assert.deepEqual(Array.from(observer.actions, (action) => action.to).sort(), ['/attendance', '/members', '/organization', '/squads']);
  assert.ok(!JSON.stringify(observer).includes('监督者'));
  for (const role of ['member', 'leader']) {
    const profile = buildWorkbench(user(all, { role }));
    assert.equal(profile.personalActions.find((action) => action.id === 'score').label, '我的考勤');
    assert.ok(!JSON.stringify(profile).includes('查看本学期分数'));
  }
});

test('待办排除通知和已完成记录，先逾期再按时间排序且不修改原数组', () => {
  const items = [
    { key: 'old', priority: 'ACTION', createdAt: '2026-09-01', isCompleted: false },
    { key: 'info', priority: 'INFO', createdAt: '2026-09-11', isCompleted: false },
    { key: 'done', priority: 'URGENT', createdAt: '2026-09-11', isCompleted: true },
    { key: 'new', priority: 'ACTION', createdAt: '2026-09-10', isCompleted: false },
    { key: 'urgent', priority: 'URGENT', createdAt: '2026-08-01', isCompleted: false },
  ];
  const before = JSON.stringify(items);
  assert.deepEqual(Array.from(pendingWorkbenchItems(items), (item) => item.key), ['urgent', 'new', 'old']);
  assert.equal(JSON.stringify(items), before);
});
