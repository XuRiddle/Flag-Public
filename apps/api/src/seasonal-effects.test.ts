import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AppAuthGuard } from './auth';
import { AuthorizationService } from './authorization';
import { DatabaseService } from './database.service';
import { SeasonalEffectsPublicController, SeasonalEffectsDeveloperController } from './seasonal-effects.controller';
import { UpdateSeasonalEffectsDto, type SeasonalEffectSettings } from './seasonal-effects.dto';
import { SeasonalEffectsService } from './seasonal-effects.service';
import type { AuthUser } from './types';

const DEVELOPER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const initial: SeasonalEffectSettings = {
  revision: 1, enabled: false, effect: 'snow', density: 45, speed: 70, size: 100, opacity: 65, wind: 10,
};
const actor = (systemAccessLevel: 'TEAM' | 'DEVELOPER' = 'DEVELOPER', role: AuthUser['role'] = 'member'): AuthUser => ({
  id: DEVELOPER_ID, username: 'fixture', displayName: '测试开发者', role, memberType: 'formal',
  orgUnit: null, capabilities: [], systemAccessLevel,
});
const change = (expectedRevision = 1): UpdateSeasonalEffectsDto => ({
  expectedRevision, enabled: true, effect: 'maple', density: 45, speed: 70, size: 100, opacity: 65, wind: 10,
});

function fixture() {
  let row: (SeasonalEffectSettings & { updatedBy: string }) | null = { ...initial, updatedBy: 'not-public' };
  const audits: { actor: unknown; details: unknown }[] = [];
  let failAudit = false, transactionCount = 0;
  let pending = Promise.resolve();
  const users = new Map([
    [DEVELOPER_ID, { system_access_level: 'DEVELOPER', role: 'member' }],
    [ADMIN_ID, { system_access_level: 'TEAM', role: 'admin' }],
    [MEMBER_ID, { system_access_level: 'TEAM', role: 'member' }],
  ]);
  async function query(sql: string, params: unknown[] = []) {
    if (sql.includes('FROM users WHERE id = $1')) {
      const user = users.get(params[0] as string);
      return { rows: user ? [{ id: params[0], username: 'fixture', display_name: '测试账号', member_type: 'formal', org_unit: null,
        is_active: true, account_expired: false, must_change_password: false, auth_version: 1,
        ui_theme: 'crimson-documentary', ui_color_mode: 'light', ...user }] : [] };
    }
    if (sql.includes('SELECT') && sql.includes('FROM seasonal_effect_settings')) return { rows: row ? [{ ...row }] : [] };
    if (sql.startsWith('UPDATE seasonal_effect_settings')) {
      if (!row || row.revision !== params[8]) return { rows: [] };
      row = { revision: row.revision + 1, enabled: params[0] as boolean, effect: params[1] as SeasonalEffectSettings['effect'],
        density: params[2] as number, speed: params[3] as number, size: params[4] as number,
        opacity: params[5] as number, wind: params[6] as number, updatedBy: params[7] as string };
      return { rows: [{ ...row }] };
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      if (failAudit) throw new Error('fixture audit failure');
      audits.push({ actor: params[0], details: JSON.parse(params[1] as string) });
      return { rows: [] };
    }
    throw new Error('Unexpected fixture query');
  }
  const db = {
    query,
    async transaction(callback: (client: unknown) => Promise<unknown>) {
      transactionCount++;
      let release!: () => void;
      const permit = new Promise<void>(resolve => { release = resolve; });
      const previous = pending; pending = previous.then(() => permit); await previous;
      const before = structuredClone(row), auditCount = audits.length;
      try { return await callback({ query }); }
      catch (error) { row = before; audits.splice(auditCount); throw error; }
      finally { release(); }
    },
  } as unknown as DatabaseService;
  return { db, service: new SeasonalEffectsService(db), audits,
    get row() { return row; }, get transactionCount() { return transactionCount; },
    missing() { row = null; }, failAudit() { failAudit = true; } };
}

test('季节特效公开读取仅返回视觉参数，默认关闭，配置缺失报告503', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.get(), initial);
  f.missing();
  await assert.rejects(f.service.get(), (error: any) => error.getStatus() === 503);
});

test('季节特效非开发者包括admin禁止写入且不进入事务', async () => {
  const f = fixture();
  for (const role of ['member', 'leader', 'admin', 'observer'] as const) {
    await assert.rejects(f.service.update(actor('TEAM', role), change()), (error: any) => error.getStatus() === 403);
  }
  assert.equal(f.transactionCount, 0);
  assert.equal(f.row?.enabled, false);
});

test('季节特效保存持久可读并审计，同值保存不递增版本', async () => {
  const f = fixture();
  const expected = { ...initial, revision: 2, enabled: true, effect: 'maple' };
  assert.deepEqual(await f.service.update(actor(), change()), expected);
  assert.deepEqual(await new SeasonalEffectsService(f.db).get(), expected);
  assert.deepEqual(f.audits, [{ actor: DEVELOPER_ID, details: { before: initial, after: expected } }]);
  assert.equal((await f.service.update(actor(), change(2))).revision, 2);
  assert.equal(f.audits.length, 1);
  const disabled = await f.service.update(actor(), { ...change(2), enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.effect, 'maple');
  assert.equal(disabled.revision, 3);
});

test('季节特效相同版本并发仅一项成功，旧版本同值也冲突', async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.service.update(actor(), change()), f.service.update(actor(), change())]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.getStatus(), 409);
  assert.equal(f.audits.length, 1);
});

test('季节特效审计失败时配置及版本一并回滚', async () => {
  const f = fixture(); f.failAudit();
  await assert.rejects(f.service.update(actor(), change()), /fixture audit failure/);
  assert.deepEqual(await f.service.get(), initial);
  assert.equal(f.audits.length, 0);
});

test('季节特效服务拒绝额外或缺失字段、未知类型、越界和非整数', async () => {
  const f = fixture();
  const invalid: unknown[] = [null, [], {}, { ...change(), url: 'unexpected' }, { ...change(), enabled: 'false' },
    { ...change(), effect: 'rain' }, { ...change(), effect: null }, { ...change(), expectedRevision: '1' }];
  for (const [key, min, max] of [['expectedRevision', 1, 2147483647], ['density', 10, 100], ['speed', 20, 200],
    ['size', 50, 180], ['opacity', 10, 100], ['wind', -100, 100]] as const) {
    for (const value of [min-1, max+1, min+.5, Number.NaN, Number.POSITIVE_INFINITY, null, String(min)]) invalid.push({ ...change(), [key]: value });
  }
  for (const input of invalid) await assert.rejects(f.service.update(actor(), input as UpdateSeasonalEffectsDto), (error: any) => error.getStatus() === 400);
  assert.equal(f.transactionCount, 0);
  for (const effect of ['snow', 'ginkgo', 'maple'] as const) {
    const current = f.row!.revision;
    assert.equal((await f.service.update(actor(), { ...change(current), effect, density: 10, speed: 200, size: 50, opacity: 100, wind: -100 })).effect, effect);
  }
});

test('季节特效HTTP DTO严格验证boolean、数值和白名单', async () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
  for (const input of [{ ...change(), url: 'unexpected' }, { ...change(), enabled: null }, { ...change(), enabled: 'false' },
    { ...change(), expectedRevision: '1' }, { ...change(), density: 101 }, { ...change(), speed: 1 },
    { ...change(), size: 181 }, { ...change(), opacity: 0 }, { ...change(), wind: 101 }, { ...change(), effect: 'rain' }, {}]) {
    await assert.rejects(pipe.transform(input, { type: 'body', metatype: UpdateSeasonalEffectsDto }));
  }
  assert.deepEqual({ ...await pipe.transform(change(), { type: 'body', metatype: UpdateSeasonalEffectsDto }) }, change());
});

test('季节特效真实HTTP守卫：匿名只读、普通管理员403、开发者可保存且冲突409', async () => {
  const f = fixture();
  const jwt = new JwtService({ secret: 'seasonal-effects-test-only' });
  if (!Reflect.hasMetadata('design:paramtypes', AppAuthGuard)) {
    Reflect.defineMetadata('design:paramtypes', [JwtService, DatabaseService, Reflector, AuthorizationService], AppAuthGuard);
  }
  if (!Reflect.hasMetadata('design:paramtypes', SeasonalEffectsDeveloperController.prototype, 'update')) {
    Reflect.defineMetadata('design:paramtypes', [Object, UpdateSeasonalEffectsDto], SeasonalEffectsDeveloperController.prototype, 'update');
  }
  @Module({
    controllers: [SeasonalEffectsPublicController, SeasonalEffectsDeveloperController],
    providers: [{ provide: SeasonalEffectsService, useValue: f.service },
      { provide: JwtService, useValue: jwt }, { provide: DatabaseService, useValue: f.db },
      { provide: Reflector, useValue: new Reflector() },
      { provide: AuthorizationService, useValue: { getGlobalCapabilities: async () => [] } }, AppAuthGuard],
  }) class HttpFixtureModule {}
  const app = await NestFactory.create(HttpFixtureModule, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, '127.0.0.1');
  try {
    const address = app.getHttpServer().address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api`;
    const request = (url: string, token?: string, body?: unknown) => fetch(base + url, {
      method: body === undefined ? 'GET' : 'PATCH',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const publicRead = await request('/public/seasonal-effects');
    assert.equal(publicRead.status, 200); assert.equal(publicRead.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await publicRead.json(), initial);
    assert.equal((await request('/developer/seasonal-effects')).status, 401);
    assert.equal((await request('/developer/seasonal-effects', undefined, change())).status, 401);
    assert.equal((await request('/public/seasonal-effects', undefined, change())).status, 404);
    for (const id of [ADMIN_ID, MEMBER_ID]) {
      const token = await jwt.signAsync({ sub: id, ver: 1 });
      assert.equal((await request('/developer/seasonal-effects', token)).status, 403);
      assert.equal((await request('/developer/seasonal-effects', token, change())).status, 403);
    }
    const token = await jwt.signAsync({ sub: DEVELOPER_ID, ver: 1 });
    assert.equal((await request('/developer/seasonal-effects', token)).status, 200);
    for (const body of [{ ...change(), extra: true }, { ...change(), enabled: 'false' }, { ...change(), wind: 101 }]) {
      assert.equal((await request('/developer/seasonal-effects', token, body)).status, 400);
    }
    const saved = await request('/developer/seasonal-effects', token, change()); assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ...initial, enabled: true, effect: 'maple', revision: 2 });
    assert.equal((await request('/developer/seasonal-effects', token, change())).status, 409);
    f.failAudit();
    assert.equal((await request('/developer/seasonal-effects', token, { ...change(2), enabled: false })).status, 500);
    assert.equal((await (await request('/public/seasonal-effects')).json()).enabled, true);
  } finally { await app.close(); }
});
