import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ScoringController } from './scoring.controller';
import { achievementFactors, defaultManualScores, leavePoints, manualEventPoints, volunteerHours } from './scoring-policy';
import type { AuthUser } from './types';

test('病假审批通过后不扣分', () => {
  assert.equal(leavePoints('reserve_first', 'WEEKEND', 'SICK'), 0);
  assert.equal(leavePoints('formal', 'WEEKDAY', 'SICK'), 0);
});

test('普通请假和志愿时长仍按现行规则计算', () => {
  assert.equal(leavePoints('reserve_first', 'WEEKEND', 'PRIVATE'), -6);
  assert.equal(leavePoints('formal', 'WEEKDAY', 'PRIVATE'), -3);
  assert.equal(volunteerHours('formal', 20, 80), 20);
});

test('未自定义的手动事项保留原分值、预备役范围和竞赛等级', () => {
  assert.equal(manualEventPoints('reserve_first', 'MUNICIPAL_COMPETITION', 'FIRST'), 30);
  assert.equal(manualEventPoints('reserve_second', 'MUNICIPAL_COMPETITION', 'SECOND'), 24);
  assert.equal(manualEventPoints('formal', 'MUNICIPAL_COMPETITION', 'THIRD'), 15);
  assert.equal(manualEventPoints('formal', 'NATIONAL_COMPETITION'), 20);
  assert.equal(manualEventPoints('retained', 'COLLEGE_SUPPORT', 'THIRD'), 3);
});

test('手动事项按身份采用有符号的预设，竞赛系数只应用于竞赛，半分位对称舍入', () => {
  const policy = { manualScores: defaultManualScores(), achievementFactors: { ...achievementFactors, FIRST: 0.5, THIRD: 0 } };
  policy.manualScores.NATIONAL_COMPETITION = { reserve: -2.01, other: 2.01 };
  policy.manualScores.COLLEGE_SUPPORT = { reserve: 0, other: -3.75 };
  assert.equal(manualEventPoints('reserve_second', 'NATIONAL_COMPETITION', 'FIRST', undefined, policy), -1.01);
  assert.equal(manualEventPoints('formal', 'NATIONAL_COMPETITION', 'FIRST', undefined, policy), 1.01);
  assert.equal(manualEventPoints('reserve_first', 'NATIONAL_COMPETITION', 'THIRD', undefined, policy), 0);
  assert.equal(manualEventPoints('formal', 'COLLEGE_SUPPORT', 'THIRD', 50, policy), -3.75);
  assert.equal(manualEventPoints('reserve_first', 'COLLEGE_SUPPORT', undefined, undefined, policy), 0);
  assert.equal(manualEventPoints('formal', 'MANUAL_ADJUSTMENT', 'THIRD', 1.25, policy), 1.25);
  assert.equal(defaultManualScores().COLLEGE_SUPPORT.other, 3);
});

test('计分事项预览与实际入账采用同一版本，负分仍须检查扣分权限', async () => {
  const config = { manualScores: defaultManualScores(), achievementFactors: { ...achievementFactors, FIRST: 0.5 } };
  config.manualScores.NATIONAL_COMPETITION = { reserve: 0, other: -7 };
  const policy = async () => ({ config, version: 'cfg-2' });
  const inserted: number[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('FROM semesters')) return { rows: [{ id: 'term', starts_on: '2026-01-01', ends_on: '2026-12-31' }] };
      if (sql.includes('FROM semester_memberships')) return { rows: [{ member_type: params[0] }] };
      if (sql.includes('INSERT INTO score_events')) {
        inserted.push(params[3] as number);
        return { rows: [{ id: 'record' }] };
      }
      if (sql.includes('INSERT INTO audit_logs')) return { rows: [] };
      throw new Error('意外的数据库操作');
    },
  };
  const db = { transaction: (run: (connection: typeof client) => Promise<unknown>) => run(client) };
  let authorized = false;
  const deductions = { async assert() { if (!authorized) throw new ForbiddenException(); } };
  const controller = new ScoringController(db as never, {} as never, { current: policy, get: policy } as never, deductions as never);
  const actor = { id: 'admin', role: 'admin', capabilities: ['score.manage'] } as AuthUser;
  const options = await controller.options();
  const event = options.eventTypes.find(item => item.value === 'NATIONAL_COMPETITION');
  assert.ok(event && 'pointsByLevel' in event);
  assert.deepEqual(event.pointsByLevel.FIRST, { reserve: 0, other: -3.5 });
  const body = { eventType: 'NATIONAL_COMPETITION', userId: 'formal', occurredOn: '2026-12-13', achievementLevel: 'FIRST', expectedVersion: options.policyVersion } as const;
  await assert.rejects(controller.create(actor, { ...body, expectedVersion: 'cfg-1' }), ConflictException);
  await assert.rejects(controller.create(actor, { ...body, userId: 'reserve_second' }), BadRequestException);
  await assert.rejects(controller.create(actor, { ...body, customPoints: 10 }), ForbiddenException);
  assert.deepEqual(inserted, []);
  authorized = true;
  assert.equal((await controller.create(actor, body)).points, -3.5);
  assert.deepEqual(inserted, [-3.5]);
});
