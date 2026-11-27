import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleTutorialModules, pendingTutorialModules } from './tutorial-policy';
import type { AuthUser } from './types';

function user(capabilities: AuthUser['capabilities'], role: AuthUser['role'] = 'member'): AuthUser {
  return { id: 'user', username: 'user', displayName: '测试', role, memberType: 'formal', orgUnit: null, capabilities };
}

test('普通队员只获得基础与本人日常自助教程', () => {
  const modules = eligibleTutorialModules(user(['leave.submit', 'asset.loan.submit', 'score.read.own']));
  assert.deepEqual(modules.map((item) => item.code), ['BASICS', 'SELF_SERVICE']);
});

test('预备役新增我的分队教程，已读基础模块不会再次待办', () => {
  const reserve = user(['leave.submit', 'organization.squad.join']);
  reserve.memberType = 'reserve_first';
  const eligible = eligibleTutorialModules(reserve);
  const pending = pendingTutorialModules(eligible, [
    { moduleCode: 'BASICS', moduleVersion: 1 },
    { moduleCode: 'SELF_SERVICE', moduleVersion: 9 },
  ]);
  assert.deepEqual(pending.map((item) => item.code), ['SQUAD_MEMBER']);
});

test('分队长和刀手按新增能力获得审批教程', () => {
  const modules = eligibleTutorialModules(user([
    'organization.squad.manage', 'organization.squad.read.managed',
    'leave.review.squad', 'leave.review.formal',
  ]));
  assert.deepEqual(modules.map((item) => item.code), ['BASICS', 'SQUAD_CAPTAIN', 'LEAVE_APPROVAL']);
});

test('后勤组长比普通后勤队员多获得礼服出库教程', () => {
  const logistics = eligibleTutorialModules(user(['asset.uniform.review', 'asset.stock.manage', 'asset.note.manage']));
  const lead = eligibleTutorialModules(user(['asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage']));
  assert.equal(logistics.some((item) => item.code === 'UNIFORM_DISPATCH'), false);
  assert.equal(lead.some((item) => item.code === 'UNIFORM_DISPATCH'), true);
});

test('系统管理员获得队务管理教程，操作日志教程按开发者身份开放', () => {
  const modules = eligibleTutorialModules(user([], 'admin')).map((item) => item.code);
  assert.equal(modules.includes('MEMBER_MANAGEMENT'), true);
  assert.equal(modules.includes('SEMESTER_MANAGEMENT'), true);
  assert.equal(modules.includes('AUDIT_REVIEW'), false);
  assert.equal(modules.includes('SQUAD_MEMBER'), false);
});

test('开发者可学习操作日志，旧日志能力和参观者身份不能获得该教程', () => {
  assert.equal(eligibleTutorialModules(user(['audit.read'])).some((item) => item.code === 'AUDIT_REVIEW'), false);
  const developer = { ...user([]), systemAccessLevel: 'DEVELOPER' } as const;
  assert.equal(eligibleTutorialModules(developer).some((item) => item.code === 'AUDIT_REVIEW'), true);
  assert.equal(eligibleTutorialModules({ ...developer, role: 'observer' }).some((item) => item.code === 'AUDIT_REVIEW'), false);
});

test('借用教程更新后只补充变更模块，不重复已完成的基础教程', () => {
  const eligible = eligibleTutorialModules(user(['asset.loan.submit', 'asset.uniform.review', 'asset.uniform.dispatch', 'asset.stock.manage']));
  const pending = pendingTutorialModules(eligible, [
    { moduleCode: 'BASICS', moduleVersion: 1 },
    { moduleCode: 'SELF_SERVICE', moduleVersion: 1 },
    { moduleCode: 'UNIFORM_REVIEW', moduleVersion: 1 },
    { moduleCode: 'UNIFORM_DISPATCH', moduleVersion: 1 },
    { moduleCode: 'INVENTORY_MANAGEMENT', moduleVersion: 2 },
  ]);
  assert.deepEqual(pending.map((module) => `${module.code}@${module.version}`), [
    'SELF_SERVICE@9', 'UNIFORM_REVIEW@3', 'UNIFORM_DISPATCH@3', 'INVENTORY_MANAGEMENT@5',
  ]);
});

test('备赛功能更新后重新提示训练教程，完成最新版后消除待办', () => {
  const eligible = eligibleTutorialModules(user(['attendance.manage']));
  const finished = [
    { moduleCode: 'BASICS', moduleVersion: 1 },
    { moduleCode: 'TRAINING_MANAGEMENT', moduleVersion: 3 },
  ];
  assert.deepEqual(pendingTutorialModules(eligible, finished).map((item) => `${item.code}@${item.version}`), ['TRAINING_MANAGEMENT@8']);
  finished.push({ moduleCode: 'TRAINING_MANAGEMENT', moduleVersion: 8 });
  assert.deepEqual(pendingTutorialModules(eligible, finished), []);
});

test('组织页面拆分后只补充队员和组织教程，完成新指引后消除待办', () => {
  const eligible = eligibleTutorialModules(user([], 'admin'));
  const finished = eligible.map((module) => ({ moduleCode: module.code,
    moduleVersion: module.code === 'MEMBER_MANAGEMENT' ? 3 : module.code === 'ORGANIZATION_MANAGEMENT' ? 2 : module.version }));
  const pending = pendingTutorialModules(eligible, finished);
  assert.deepEqual(pending.map((module) => `${module.code}@${module.version}`), ['MEMBER_MANAGEMENT@7', 'ORGANIZATION_MANAGEMENT@3']);
  assert.deepEqual(pendingTutorialModules(eligible, [...finished, ...pending.map((module) => ({ moduleCode: module.code, moduleVersion: module.version }))]), []);
});

test('完成旧版教程的管理员只收到任务与尺码相关更新，完成后消除待办', () => {
  const eligible = eligibleTutorialModules(user([], 'admin'));
  const previous = { SELF_SERVICE: 3, TRAINING_MANAGEMENT: 5, SEMESTER_MANAGEMENT: 1, MEMBER_MANAGEMENT: 2 };
  const finished = eligible.map((module) => ({ moduleCode: module.code,
    moduleVersion: previous[module.code as keyof typeof previous] ?? module.version }));
  const pending = pendingTutorialModules(eligible, finished);
  assert.deepEqual(pending.map((module) => `${module.code}@${module.version}`),
    ['SELF_SERVICE@9', 'TRAINING_MANAGEMENT@8', 'MEMBER_MANAGEMENT@7', 'SEMESTER_MANAGEMENT@2']);
  const completed = [...finished, ...pending.map((module) => ({ moduleCode: module.code, moduleVersion: module.version }))];
  assert.deepEqual(pendingTutorialModules(eligible, completed), []);
});

test('已完成上一版全部教程的管理员只补充本人尺码与人员导出指引', () => {
  const eligible = eligibleTutorialModules(user([], 'admin'));
  const previous = eligible.map((module) => ({ moduleCode: module.code,
    moduleVersion: module.code === 'SELF_SERVICE' ? 4 : module.code === 'MEMBER_MANAGEMENT' ? 2 : module.version }));
  assert.deepEqual(pendingTutorialModules(eligible, previous).map((module) => `${module.code}@${module.version}`),
    ['SELF_SERVICE@9', 'MEMBER_MANAGEMENT@7']);
});

test('完成旧版训练教程的管理人员只需补充最新训练指引', () => {
  const eligible = eligibleTutorialModules(user(['attendance.manage']));
  const finished = [{ moduleCode: 'BASICS', moduleVersion: 1 }, { moduleCode: 'TRAINING_MANAGEMENT', moduleVersion: 6 }];
  assert.deepEqual(pendingTutorialModules(eligible, finished).map((module) => `${module.code}@${module.version}`), ['TRAINING_MANAGEMENT@8']);
});

test('完成训练教程第七版的管理人员会获得独立发布页面与考勤统计指引', () => {
  const eligible = eligibleTutorialModules(user(['attendance.manage']));
  const finished = [{ moduleCode: 'BASICS', moduleVersion: 1 }, { moduleCode: 'TRAINING_MANAGEMENT', moduleVersion: 7 }];
  assert.deepEqual(pendingTutorialModules(eligible, finished).map((module) => `${module.code}@${module.version}`), ['TRAINING_MANAGEMENT@8']);
});

test('物资页面拆分后只补充自助与物资模块，完成后消除待办', () => {
  const eligible = eligibleTutorialModules(user([], 'admin'));
  const previous = { SELF_SERVICE: 7, UNIFORM_REVIEW: 2, UNIFORM_DISPATCH: 2, INVENTORY_MANAGEMENT: 4, PUBLICITY_ASSETS: 1 };
  const finished = eligible.map((module) => ({ moduleCode: module.code,
    moduleVersion: previous[module.code as keyof typeof previous] ?? module.version }));
  const pending = pendingTutorialModules(eligible, finished);
  assert.deepEqual(pending.map((module) => `${module.code}@${module.version}`), [
    'SELF_SERVICE@9', 'UNIFORM_REVIEW@3', 'UNIFORM_DISPATCH@3', 'INVENTORY_MANAGEMENT@5', 'PUBLICITY_ASSETS@2',
  ]);
  assert.deepEqual(pendingTutorialModules(eligible, [...finished, ...pending.map((module) => ({ moduleCode: module.code, moduleVersion: module.version }))]), []);
});
