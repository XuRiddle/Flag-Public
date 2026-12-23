import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AppAuthGuard } from './auth';
import { AuthorizationService } from './authorization';
import { ChristmasDecorDeveloperController, ChristmasDecorPublicController } from './christmas-decor.controller';
import {
  UpdateChristmasDecorDto, UpdateDecorProfilesDto, type ChristmasDecorSettings, type DecorProfile,
} from './christmas-decor.dto';
import { ChristmasDecorService } from './christmas-decor.service';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

const developerId = '11111111-1111-1111-1111-111111111111';
const adminId = '22222222-2222-2222-2222-222222222222';
const christmas: DecorProfile = {
  headerEnabled: false, footerEnabled: false, overlayEnabled: false, snowmenEnabled: false,
  trimScale: 100, density: 45, speed: 70, lightsEnabled: true,
};
const spring: DecorProfile = {
  headerEnabled: true, footerEnabled: false, overlayEnabled: true, snowmenEnabled: true,
  trimScale: 90, density: 55, speed: 85, lightsEnabled: false,
};
const profiles = { christmas, 'spring-festival': spring };
const initial: ChristmasDecorSettings = { revision: 1, festival: 'christmas', ...christmas };
const configured: ChristmasDecorSettings = { revision: 2, festival: 'spring-festival', ...spring };
const change = (expectedRevision = 1): UpdateChristmasDecorDto => {
  const { revision: _revision, ...settings } = configured;
  return { expectedRevision, ...settings };
};
const developer: AuthUser = {
  id: developerId, username: 'dev', displayName: '开发者', role: 'member', memberType: 'formal',
  orgUnit: null, capabilities: [], systemAccessLevel: 'DEVELOPER',
};

function fixture() {
  let row = { ...initial, inactiveProfile: spring, updatedBy: 'internal-only' };
  const audit: unknown[] = [];
  let shouldFailAudit = false;

  async function query(sql: string, params: unknown[] = []) {
    if (sql.includes('FROM users WHERE id = $1')) {
      if (![developerId, adminId].includes(String(params[0]))) return { rows: [] };
      const isDeveloper = params[0] === developerId;
      return { rows: [{ id: params[0], username: 'fixture', display_name: '测试账号', member_type: 'formal', org_unit: null,
        is_active: true, account_expired: false, must_change_password: false, auth_version: 1,
        ui_theme: 'dawn-formation', ui_color_mode: 'light', system_access_level: isDeveloper ? 'DEVELOPER' : 'TEAM',
        role: isDeveloper ? 'member' : 'admin' }] };
    }
    if (sql.includes('FROM christmas_decor_settings')) return { rows: [{ ...row }] };
    if (sql.startsWith('UPDATE christmas_decor_settings')) {
      const [headerEnabled, footerEnabled, overlayEnabled, trimScale, density, speed, lightsEnabled, snowmenEnabled, festival,
        inactiveProfile, updatedBy, revision] = params;
      if (revision !== row.revision) return { rows: [] };
      row = { revision: row.revision + 1, festival: festival as ChristmasDecorSettings['festival'], inactiveProfile: JSON.parse(String(inactiveProfile)),
        headerEnabled: headerEnabled as boolean, footerEnabled: footerEnabled as boolean,
        overlayEnabled: overlayEnabled as boolean, trimScale: trimScale as number, density: density as number,
        speed: speed as number, lightsEnabled: lightsEnabled as boolean, snowmenEnabled: snowmenEnabled as boolean, updatedBy: String(updatedBy) };
      return { rows: [{ ...row }] };
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      assert.match(sql, /developer\.christmas_decor\.update/);
      if (shouldFailAudit) throw new Error('audit failed');
      audit.push({ actor: params[0], changes: JSON.parse(String(params[1])) });
      return { rows: [] };
    }
    throw new Error(`Unexpected fixture query: ${sql}`);
  }

  const db = {
    query,
    async transaction(callback: (client: { query: typeof query }) => Promise<unknown>) {
      const before = row;
      const auditLength = audit.length;
      try { return await callback({ query }); }
      catch (error) { row = before; audit.splice(auditLength); throw error; }
    },
  } as unknown as DatabaseService;
  return { db, audit, service: new ChristmasDecorService(db), failAudit: () => { shouldFailAudit = true; } };
}

test('节日装饰版本、公开字段和审计同时保存，重复提交相同设置不递增版本', async () => {
  const { service, audit, failAudit } = fixture();
  assert.deepEqual(await service.get(), initial);
  assert.deepEqual(await service.update(developer, change()), configured);
  assert.deepEqual(await service.update(developer, change(2)), configured);
  assert.deepEqual(audit, [{ actor: developerId, changes: { before: initial, after: configured } }]);
  await assert.rejects(service.update(developer, change()), { name: 'ConflictException' });
  failAudit();
  await assert.rejects(service.update(developer, { ...change(2), festival: 'christmas' }), /audit failed/);
  assert.deepEqual(await service.get(), configured);
  assert.equal(audit.length, 1);
});

test('旧客户端切换节日时恢复目标参数，省略节日时仅编辑当前配置', async () => {
  const { service, audit } = fixture();
  assert.deepEqual(await service.update(developer, { ...change(), ...christmas }), configured);
  const { festival: _festival, ...legacy } = change(2);
  assert.deepEqual(await service.update(developer, legacy), configured);
  const restored = { ...initial, revision: 3 };
  assert.deepEqual(await service.update(developer, { ...legacy, festival: 'christmas' }), restored);
  assert.deepEqual(audit[1], { actor: developerId, changes: { before: configured, after: restored } });
  assert.equal(audit.length, 2);
  await assert.rejects(service.update(developer, change(2)), { name: 'ConflictException' });
  await assert.rejects(service.update(developer, { ...change(3), festival: 'unknown' } as unknown as UpdateChristmasDecorDto),
    { name: 'BadRequestException' });
  assert.deepEqual(await service.get(), restored);
  await service.update(developer, { ...legacy, expectedRevision: 3, ...christmas, speed: 199 });
  assert.deepEqual(await service.getProfiles(), { revision: 4, festival: 'christmas', profiles: {
    christmas: { ...christmas, speed: 199 }, 'spring-festival': spring,
  } });
});

test('两套装饰独立保存，编辑未启用节日也校验版本并记录审计，切换时恢复各自配置', async () => {
  const { service, audit, failAudit } = fixture();
  const newSpring = { ...spring, speed: 200, density: 10, footerEnabled: true };
  const next = { ...profiles, 'spring-festival': newSpring };
  assert.deepEqual(await service.getProfiles(), { revision: 1, festival: 'christmas', profiles });
  const saved = await service.updateProfiles(developer, { expectedRevision: 1, festival: 'christmas', profiles: next });
  assert.deepEqual(saved, { revision: 2, festival: 'christmas', profiles: next });
  assert.deepEqual(await service.get(), { ...initial, revision: 2 });
  assert.deepEqual(audit, [{ actor: developerId, changes: {
    before: initial, after: { ...initial, revision: 2 },
    profileChanges: { 'spring-festival': { before: spring, after: newSpring } },
  } }]);
  await assert.rejects(service.update(developer, change()), { name: 'ConflictException' });
  assert.deepEqual(await service.updateProfiles(developer, { expectedRevision: 2, festival: 'christmas', profiles: next }), saved);
  assert.deepEqual(await service.updateProfiles(developer, { expectedRevision: 2, festival: 'christmas' }), saved);
  assert.equal(audit.length, 1);
  const switched = await service.updateProfiles(developer, { expectedRevision: 2, festival: 'spring-festival' });
  assert.deepEqual(switched, { revision: 3, festival: 'spring-festival', profiles: next });
  assert.deepEqual(await service.get(), { revision: 3, festival: 'spring-festival', ...newSpring });
  const both = { christmas: { ...christmas, density: 99 }, 'spring-festival': { ...newSpring, trimScale: 130 } };
  const returned = await service.updateProfiles(developer, { expectedRevision: 3, festival: 'christmas', profiles: both });
  assert.deepEqual(returned, { revision: 4, festival: 'christmas', profiles: both });
  assert.deepEqual(await service.get(), { revision: 4, festival: 'christmas', ...both.christmas });
  failAudit();
  await assert.rejects(service.updateProfiles(developer, { expectedRevision: 4, festival: 'spring-festival', profiles }), /audit failed/);
  assert.deepEqual(await service.getProfiles(), returned);
  assert.equal(audit.length, 3);
});

test('节日装饰真实 HTTP 守卫只允许平台开发者修改，并严格校验配置边界', async () => {
  const f = fixture();
  const jwt = new JwtService({ secret: 'christmas-decor-test-only' });
  if (!Reflect.hasMetadata('design:paramtypes', AppAuthGuard)) {
    Reflect.defineMetadata('design:paramtypes', [JwtService, DatabaseService, Reflector, AuthorizationService], AppAuthGuard);
  }
  if (!Reflect.hasMetadata('design:paramtypes', ChristmasDecorDeveloperController.prototype, 'update')) {
    Reflect.defineMetadata('design:paramtypes', [Object, UpdateChristmasDecorDto], ChristmasDecorDeveloperController.prototype, 'update');
  }
  if (!Reflect.hasMetadata('design:paramtypes', ChristmasDecorDeveloperController.prototype, 'updateProfiles')) {
    Reflect.defineMetadata('design:paramtypes', [Object, UpdateDecorProfilesDto], ChristmasDecorDeveloperController.prototype, 'updateProfiles');
  }
  @Module({
    controllers: [ChristmasDecorPublicController, ChristmasDecorDeveloperController],
    providers: [{ provide: ChristmasDecorService, useValue: f.service }, { provide: JwtService, useValue: jwt },
      { provide: DatabaseService, useValue: f.db }, { provide: Reflector, useValue: new Reflector() },
      { provide: AuthorizationService, useValue: { getGlobalCapabilities: async () => [] } }, AppAuthGuard],
  }) class FixtureModule {}

  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, '127.0.0.1');
  try {
    const base = `${await app.getUrl()}/api`;
    const request = (endpoint: string, token?: string, body?: unknown) => fetch(base + endpoint, {
      method: body === undefined ? 'GET' : 'PATCH',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const publicEndpoint = '/public/christmas-decor';
    const developerEndpoint = '/developer/christmas-decor';
    const publicResponse = await request(publicEndpoint);
    assert.equal(publicResponse.status, 200);
    assert.equal(publicResponse.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await publicResponse.json(), initial);
    assert.equal((await request(developerEndpoint)).status, 401);
    assert.equal((await request(developerEndpoint, undefined, change())).status, 401);
    const adminToken = await jwt.signAsync({ sub: adminId, ver: 1 });
    assert.equal((await request(developerEndpoint, adminToken)).status, 403);
    assert.equal((await request(developerEndpoint, adminToken, change())).status, 403);
    const token = await jwt.signAsync({ sub: developerId, ver: 1 });
    assert.deepEqual(await (await request(developerEndpoint, token)).json(), initial);
    for (const invalid of [{ ...change(), trimScale: 131 }, { ...change(), speed: 201 }, { ...change(), density: 9 },
      { ...change(), festival: 'unknown' }, { ...change(), festival: null }, { ...change(), festival: ['spring-festival'] },
      { ...change(), headerEnabled: 'false' }, { ...change(), lightsEnabled: undefined },
      { ...change(), snowmenEnabled: 'false' }, { ...change(), snowmenEnabled: null }, { ...change(), extra: true }]) {
      assert.equal((await request(developerEndpoint, token, invalid)).status, 400);
    }
    const saved = await request(developerEndpoint, token, change());
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), configured);
    assert.deepEqual(await (await request(publicEndpoint)).json(), configured);
    assert.equal((await request(developerEndpoint, token, change())).status, 409);

    const { snowmenEnabled: _snowmenEnabled, festival: _festival, ...legacy } = change(2);
    const legacySave = await request(developerEndpoint, token, { ...legacy, footerEnabled: true });
    assert.equal(legacySave.status, 200);
    const afterLegacySave = { ...configured, revision: 3, footerEnabled: true };
    assert.deepEqual(await legacySave.json(), afterLegacySave);

    const disabled = await request(developerEndpoint, token, { ...legacy, expectedRevision: 3, footerEnabled: true, snowmenEnabled: false });
    assert.equal(disabled.status, 200);
    assert.deepEqual(await (await request(publicEndpoint)).json(), { ...afterLegacySave, revision: 4, snowmenEnabled: false });

    const profilesEndpoint = developerEndpoint + '/profiles';
    const selectChristmas = { expectedRevision: 4, festival: 'christmas' };
    assert.equal((await request(profilesEndpoint)).status, 401);
    assert.equal((await request(profilesEndpoint, undefined, selectChristmas)).status, 401);
    assert.equal((await request(profilesEndpoint, adminToken)).status, 403);
    assert.equal((await request(profilesEndpoint, adminToken, selectChristmas)).status, 403);
    const current = await request(profilesEndpoint, token);
    assert.equal(current.headers.get('cache-control'), 'no-store');
    const previous = { christmas, 'spring-festival': { ...spring, footerEnabled: true, snowmenEnabled: false } };
    assert.deepEqual(await current.json(), { revision: 4, festival: 'spring-festival', profiles: previous });
    for (const invalid of [
      {}, { festival: 'christmas' }, { expectedRevision: 4 }, { ...selectChristmas, festival: 'other' },
      { ...selectChristmas, revision: 4 }, { ...selectChristmas, profiles: null }, { ...selectChristmas, profiles: [] },
      { ...selectChristmas, profiles: { christmas } }, { ...selectChristmas, profiles: { ...profiles, other: spring } },
      { ...selectChristmas, profiles: { ...profiles, christmas: { ...christmas, density: '100' } } },
      { ...selectChristmas, profiles: { ...profiles, christmas: { ...christmas, snowmenEnabled: undefined } } },
      { ...selectChristmas, profiles: { ...profiles, 'spring-festival': { ...spring, speed: 201 } } },
      { ...selectChristmas, profiles: { ...profiles, 'spring-festival': { ...spring, trimScale: 90.5 } } },
      { ...selectChristmas, profiles: { ...profiles, 'spring-festival': { ...spring, lightsEnabled: 1 } } },
      { ...selectChristmas, profiles: { ...profiles, 'spring-festival': { ...spring, revision: 1 } } },
    ]) {
      assert.equal((await request(profilesEndpoint, token, invalid)).status, 400, JSON.stringify(invalid));
    }
    const selected = await request(profilesEndpoint, token, selectChristmas);
    assert.equal(selected.status, 200);
    assert.deepEqual(await selected.json(), { revision: 5, festival: 'christmas', profiles: previous });
    assert.equal((await request(profilesEndpoint, token, selectChristmas)).status, 409);
    const updated = await request(profilesEndpoint, token, { expectedRevision: 5, festival: 'spring-festival', profiles });
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), { revision: 6, festival: 'spring-festival', profiles });
    assert.deepEqual(await (await request(publicEndpoint)).json(), { ...configured, revision: 6 });
    assert.deepEqual(await (await request(developerEndpoint, token)).json(), { ...configured, revision: 6 });
  } finally { await app.close(); }
});
