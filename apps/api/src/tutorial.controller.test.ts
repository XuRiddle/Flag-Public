import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseService } from './database.service';
import { TutorialController } from './tutorial.controller';
import { eligibleTutorialModules } from './tutorial-policy';
import type { AuthUser } from './types';

function user(role: AuthUser['role'] = 'member'): AuthUser {
  return { id: 'new-user', username: 'new-user', displayName: '新账号', role,
    memberType: 'formal', orgUnit: null, capabilities: ['leave.submit', 'asset.loan.submit', 'score.read.own'] };
}

function fixture(rows: object[] = []) {
  let writes = 0;
  const db = {
    query: async () => ({ rows }),
    transaction: async () => { writes++; },
  } as unknown as DatabaseService;
  return { controller: new TutorialController(db), writes: () => writes };
}

test('新账号没有任何教程进度时也不会自动启动，全部适用模块仍可手动学习', async () => {
  for (const role of ['member', 'admin', 'observer'] as const) {
    for (const mustChangePassword of [true, false]) {
      const actor = { ...user(role), mustChangePassword }, state = fixture();
      const result = await state.controller.context(actor);
      assert.equal(result.shouldAutoStart, false);
      assert.deepEqual(result.modules.map((module) => module.code), eligibleTutorialModules(actor).map((module) => module.code));
      assert.ok(result.modules.length > 0);
      assert.ok(result.modules.every((module) => module.status === null));
      assert.equal(result.pendingModules.length, result.modules.length);
      assert.equal(state.writes(), 0);
    }
  }
});

test('已有完成与跳过进度保留，未完成的新版本模块仍只作为可选教程提供', async () => {
  const actor = user();
  const state = fixture([
    { moduleCode: 'BASICS', moduleVersion: 1, status: 'COMPLETED', finishedAt: new Date() },
    { moduleCode: 'SELF_SERVICE', moduleVersion: 1, status: 'SKIPPED', finishedAt: new Date() },
  ]);
  const result = await state.controller.context(actor);
  assert.equal(result.shouldAutoStart, false);
  assert.equal(result.modules.find((module) => module.code === 'BASICS')?.status, 'COMPLETED');
  assert.deepEqual(result.pendingModules.map((module) => module.code), ['SELF_SERVICE']);
  assert.equal(state.writes(), 0);

  const finished = fixture(result.modules.map((module) => ({
    moduleCode: module.code, moduleVersion: module.version, status: 'SKIPPED', finishedAt: new Date(),
  })));
  const replay = await finished.controller.context(actor);
  assert.equal(replay.shouldAutoStart, false);
  assert.deepEqual(replay.pendingModules, []);
  assert.equal(replay.modules.length, result.modules.length);
  assert.ok(replay.modules.every((module) => module.status === 'SKIPPED'));
});
