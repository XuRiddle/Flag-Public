import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AppAuthGuard } from './auth';
import { AuthorizationService } from './authorization';
import { DatabaseService } from './database.service';
import { LoginAppearancePublicController, LoginAppearanceDeveloperController } from './login-appearance.controller';
import { UpdateLoginAppearanceDto, type LoginAppearanceSettings } from './login-appearance.dto';
import { LoginAppearanceService } from './login-appearance.service';
import type { AuthUser } from './types';

const DEVELOPER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const actor = (systemAccessLevel: 'TEAM' | 'DEVELOPER' = 'DEVELOPER', role: AuthUser['role'] = 'member'): AuthUser => ({
  id: DEVELOPER_ID, username: 'fixture', displayName: '测试开发者', role, memberType: 'formal',
  orgUnit: null, capabilities: [], systemAccessLevel,
});
const change = (expectedRevision = 1): UpdateLoginAppearanceDto => ({ expectedRevision, crimsonStyle: 'trio-reveal', dawnStyle: 'group-static' });
const appearance = (revision: number, crimsonStyle: LoginAppearanceSettings['crimsonStyle'], miniPosterMotionEnabled = true): LoginAppearanceSettings => ({
  revision, crimsonStyle, dawnStyle: 'group-static', miniPosterMotionEnabled,
});

function fixture() {
  let row: (LoginAppearanceSettings & { updatedBy: string }) | null = {
    ...appearance(1, 'ribbon-orbit'), updatedBy: 'not-public',
  };
  const audits: { actor: unknown; details: unknown }[] = [];
  let failAudit = false;
  let transactionCount = 0;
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
    if (sql.includes('SELECT') && sql.includes('FROM login_appearance_settings')) return { rows: row ? [{ ...row }] : [] };
    if (sql.startsWith('UPDATE login_appearance_settings')) {
      if (!row || row.revision !== params[4]) return { rows: [] };
      row = { revision: row.revision + 1, crimsonStyle: params[0] as LoginAppearanceSettings['crimsonStyle'],
        dawnStyle: params[1] as 'group-static', miniPosterMotionEnabled: params[2] as boolean, updatedBy: params[3] as string };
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
      const previous = pending;
      pending = previous.then(() => permit);
      await previous;
      const before = structuredClone(row), auditCount = audits.length;
      try { return await callback({ query }); }
      catch (error) { row = before; audits.splice(auditCount); throw error; }
      finally { release(); }
    },
  } as unknown as DatabaseService;
  return { db, service: new LoginAppearanceService(db), audits,
    get row() { return row; }, get transactionCount() { return transactionCount; },
    missing() { row = null; }, failAudit(value = true) { failAudit = value; } };
}

test('公开读取只返回外观枚举和revision，不返回修改人', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.get(), appearance(1, 'ribbon-orbit'));
  f.missing();
  await assert.rejects(f.service.get(), (error: any) => error.getStatus() === 503);
});

test('非开发者即使是admin也不能写，且不会开始事务', async () => {
  const f = fixture();
  for (const role of ['member', 'leader', 'admin', 'observer'] as const) {
    await assert.rejects(f.service.update(actor('TEAM', role), change()), (error: any) => error.getStatus() === 403);
  }
  assert.equal(f.transactionCount, 0);
  assert.equal(f.row?.revision, 1);
});

test('有效更新与审计同事务，匿名读取可见新值，同值保存不增加版本', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.update(actor(), change()), appearance(2, 'trio-reveal'));
  assert.deepEqual(await f.service.get(), appearance(2, 'trio-reveal'));
  assert.deepEqual(await new LoginAppearanceService(f.db).get(), appearance(2, 'trio-reveal'));
  assert.equal(f.audits.length, 1);
  assert.deepEqual(f.audits[0].details, {
    before: appearance(1, 'ribbon-orbit'),
    after: appearance(2, 'trio-reveal'),
  });
  assert.equal((await f.service.update(actor(), change(2))).revision, 2);
  assert.equal(f.audits.length, 1);
});

test('单独关闭海报动效会保存，旧客户端切换样式仍保留关闭状态', async () => {
  const f = fixture();
  const off: UpdateLoginAppearanceDto = { ...change(), crimsonStyle: 'ribbon-orbit', miniPosterMotionEnabled: false };
  assert.deepEqual(await f.service.update(actor(), off), appearance(2, 'ribbon-orbit', false));
  assert.deepEqual(await f.service.update(actor(), change(2)), appearance(3, 'trio-reveal', false));
  assert.deepEqual(await f.service.get(), appearance(3, 'trio-reveal', false));
  assert.equal((await f.service.update(actor(), { ...change(3), miniPosterMotionEnabled: false })).revision, 3);
  assert.equal(f.audits.length, 2);
});

test('相同revision的并发写入只能有一项成功，旧revision即使同值也冲突', async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.service.update(actor(), change()), f.service.update(actor(), change())]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.getStatus(), 409);
  assert.equal(f.row?.revision, 2);
  assert.equal(f.audits.length, 1);
});

test('审计失败回滚配置和版本', async () => {
  const f = fixture(); f.failAudit();
  await assert.rejects(f.service.update(actor(), change()), /fixture audit failure/);
  assert.equal(f.row?.revision, 1);
  assert.equal(f.row?.crimsonStyle, 'ribbon-orbit');
  assert.equal(f.audits.length, 0);
});

test('服务拒绝未开发晨曦、未知值、缺失字段及非整数revision', async () => {
  const f = fixture();
  for (const input of [
    { ...change(), dawnStyle: 'formation-motion' }, { ...change(), crimsonStyle: 'url' },
    { ...change(), expectedRevision: 0 }, { ...change(), expectedRevision: 1.5 },
    { ...change(), expectedRevision: 2147483648 }, { ...change(), imageUrl: 'unexpected' },
    { ...change(), miniPosterMotionEnabled: null }, { ...change(), miniPosterMotionEnabled: 'false' },
    { crimsonStyle: 'trio-reveal', dawnStyle: 'group-static' },
  ]) await assert.rejects(f.service.update(actor(), input as UpdateLoginAppearanceDto), (error: any) => error.getStatus() === 400);
  assert.equal(f.transactionCount, 0);
});

test('HTTP DTO拒绝额外字段、null、字符串revision和未开放动效', async () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
  for (const input of [
    { ...change(), userId: ADMIN_ID }, { ...change(), crimsonStyle: null },
    { ...change(), expectedRevision: '1' }, { ...change(), dawnStyle: 'formation-motion' },
    { ...change(), miniPosterMotionEnabled: null }, { ...change(), miniPosterMotionEnabled: 'false' }, {},
  ]) await assert.rejects(pipe.transform(input, { type: 'body', metatype: UpdateLoginAppearanceDto }));
  const validated = await pipe.transform(change(), { type: 'body', metatype: UpdateLoginAppearanceDto });
  const { miniPosterMotionEnabled, ...originalFields } = validated;
  assert.equal(miniPosterMotionEnabled, undefined);
  assert.deepEqual(originalFields, change());
  const disabled = await pipe.transform({ ...change(), miniPosterMotionEnabled: false }, { type: 'body', metatype: UpdateLoginAppearanceDto });
  assert.equal(disabled.miniPosterMotionEnabled, false);
});

test('HTTP权限：匿名可读、写入和开发者读取须认证、普通admin禁止、开发者可保存', async () => {
  const f = fixture();
  const jwt = new JwtService({ secret: 'login-appearance-test-only' });
  // tsx does not emit TypeScript DI metadata; compiled tsc output already has it.
  if (!Reflect.hasMetadata('design:paramtypes', AppAuthGuard)) {
    Reflect.defineMetadata('design:paramtypes', [JwtService, DatabaseService, Reflector, AuthorizationService], AppAuthGuard);
  }
  if (!Reflect.hasMetadata('design:paramtypes', LoginAppearanceDeveloperController.prototype, 'update')) {
    Reflect.defineMetadata('design:paramtypes', [Object, UpdateLoginAppearanceDto], LoginAppearanceDeveloperController.prototype, 'update');
  }
  @Module({
    controllers: [LoginAppearancePublicController, LoginAppearanceDeveloperController],
    providers: [
      { provide: LoginAppearanceService, useValue: f.service },
      { provide: JwtService, useValue: jwt }, { provide: DatabaseService, useValue: f.db },
      { provide: Reflector, useValue: new Reflector() },
      { provide: AuthorizationService, useValue: { getGlobalCapabilities: async () => [] } }, AppAuthGuard,
    ],
  }) class HttpFixtureModule {}
  const app = await NestFactory.create(HttpFixtureModule, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, '127.0.0.1');
  try {
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api`;
    const request = (url: string, token?: string, body?: unknown) => fetch(base + url, {
      method: body === undefined ? 'GET' : 'PATCH',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const publicRead = await request('/public/login-appearance');
    assert.equal(publicRead.status, 200);
    assert.equal(publicRead.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await publicRead.json(), appearance(1, 'ribbon-orbit'));
    assert.equal((await request('/developer/login-appearance')).status, 401);
    assert.equal((await request('/developer/login-appearance', undefined, change())).status, 401);
    assert.equal((await request('/public/login-appearance', undefined, change())).status, 404);
    for (const id of [ADMIN_ID, MEMBER_ID]) {
      const token = await jwt.signAsync({ sub: id, ver: 1 });
      assert.equal((await request('/developer/login-appearance', token)).status, 403);
      assert.equal((await request('/developer/login-appearance', token, change())).status, 403);
    }
    const token = await jwt.signAsync({ sub: DEVELOPER_ID, ver: 1 });
    assert.equal((await request('/developer/login-appearance', token)).status, 200);
    for (const body of [{ ...change(), imageUrl: 'unexpected' }, { ...change(), dawnStyle: 'formation-motion' }]) {
      assert.equal((await request('/developer/login-appearance', token, body)).status, 400);
    }
    const saved = await request('/developer/login-appearance', token, { ...change(), miniPosterMotionEnabled: false });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), appearance(2, 'trio-reveal', false));
    assert.equal((await request('/developer/login-appearance', token, change())).status, 409);
    f.failAudit();
    assert.equal((await request('/developer/login-appearance', token, { expectedRevision: 2, crimsonStyle: 'ribbon-orbit', dawnStyle: 'group-static' })).status, 500);
    assert.deepEqual(await (await request('/public/login-appearance')).json(), appearance(2, 'trio-reveal', false));
  } finally { await app.close(); }
});
