import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { AuthService, UpdatePreferencesDto } from './auth';
import type { DatabaseService } from './database.service';
import type { AuthUser, UiColorMode, UiFontSize, UiTheme } from './types';

function fixture() {
  const users = new Map<string, { ui_theme: UiTheme; ui_color_mode: UiColorMode; ui_font_size: UiFontSize }>([
    ['a', { ui_theme: 'dawn-formation', ui_color_mode: 'dark', ui_font_size: 'larger' }],
    ['b', { ui_theme: 'crimson-documentary', ui_color_mode: 'light', ui_font_size: 'default' }],
  ]);
  const audits: unknown[][] = [];
  let failAudit = false;
  const db = { transaction: async (callback: (client: unknown) => Promise<unknown>) => {
    const before = structuredClone(users);
    try { return await callback({ query: async (sql: string, params: unknown[]) => {
      if (sql.startsWith('UPDATE users')) {
        const row = users.get(params[3] as string);
        if (!row) return { rows: [] };
        if (params[0] !== null) row.ui_theme = params[0] as UiTheme;
        if (params[1] !== null) row.ui_color_mode = params[1] as UiColorMode;
        if (params[2] !== null) row.ui_font_size = params[2] as UiFontSize;
        return { rows: [{ ...row }] };
      }
      if (failAudit) throw new Error('audit unavailable');
      audits.push(params);
      return { rows: [] };
    } }); } catch (error) { users.clear(); for (const [key, value] of before) users.set(key, value); throw error; }
  } } as unknown as DatabaseService;
  return { users, audits, service: new AuthService(db, {} as never, {} as never), failAudit: () => { failAudit = true; } };
}
const actor = (id = 'a') => ({ id, role: 'observer' } as AuthUser);

test('旧请求只更新皮肤，保留日夜模式且只修改当前账号', async () => {
  const f = fixture();
  const result = await f.service.updatePreferences(actor(), { uiTheme: 'minimal' });
  assert.equal(result.uiTheme, 'minimal'); assert.equal(result.uiColorMode, 'dark');
  assert.equal(result.uiFontSize, 'larger');
  assert.deepEqual(f.users.get('b'), { ui_theme: 'crimson-documentary', ui_color_mode: 'light', ui_font_size: 'default' });
  assert.equal(f.audits[0][0], 'a');
  assert.deepEqual(JSON.parse(f.audits[0][1] as string), { uiTheme: 'minimal', uiColorMode: 'dark', uiFontSize: 'larger' });
});
test('只更新日夜模式时保留皮肤', async () => {
  const f = fixture(); const result = await f.service.updatePreferences(actor(), { uiColorMode: 'light' });
  assert.equal(result.uiTheme, 'dawn-formation'); assert.equal(result.uiColorMode, 'light');
  assert.equal(result.uiFontSize, 'larger');
});
test('单独修改五档字号时保留本人皮肤、日夜模式与其他账号的字号', async () => {
  const f = fixture();
  for (const uiFontSize of ['small', 'smaller', 'default', 'larger', 'large'] as const) {
    const result = await f.service.updatePreferences(actor(), { uiFontSize });
    assert.equal(result.uiFontSize, uiFontSize);
    assert.equal(result.uiTheme, 'dawn-formation');
    assert.equal(result.uiColorMode, 'dark');
    assert.equal(f.users.get('b')?.ui_font_size, 'default');
  }
});
test('三种皮肤分别接受白昼与暗夜组合', async () => {
  const f = fixture();
  for (const uiTheme of ['crimson-documentary', 'dawn-formation', 'minimal'] as const) {
    for (const uiColorMode of ['light', 'dark', 'auto', 'system'] as const) {
      const result = await f.service.updatePreferences(actor(), { uiTheme, uiColorMode });
      assert.equal(result.uiTheme, uiTheme); assert.equal(result.uiColorMode, uiColorMode);
    }
  }
});
test('空请求、未知值和 null 均拒绝且不写入', async () => {
  const f = fixture();
  for (const body of [{}, { uiTheme: 'unknown' }, { uiColorMode: 'solar' }, { uiTheme: null }, { uiColorMode: null },
    { uiFontSize: 'huge' }, { uiFontSize: null }, { uiTheme: 'minimal', uiFontSize: null }]) {
    await assert.rejects(f.service.updatePreferences(actor(), body as UpdatePreferencesDto));
  }
  assert.equal(f.audits.length, 0); assert.equal(f.users.get('a')?.ui_theme, 'dawn-formation');
});
test('HTTP DTO 禁止通过 userId 修改其他账号且拒绝未知值', async () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
  for (const body of [{ uiTheme: 'minimal', userId: 'b' }, { uiColorMode: 'unknown' }, { uiFontSize: 'unknown' }, { uiFontSize: 3 }]) {
    await assert.rejects(pipe.transform(body, { type: 'body', metatype: UpdatePreferencesDto }));
  }
  const result = await pipe.transform({ uiColorMode: 'dark' }, { type: 'body', metatype: UpdatePreferencesDto });
  assert.equal(result.uiColorMode, 'dark');
});
test('账号不存在时不产生外观审计记录', async () => {
  const f = fixture(); await assert.rejects(f.service.updatePreferences(actor('missing'), { uiTheme: 'minimal' }));
  assert.equal(f.audits.length, 0);
});
test('审计失败回滚外观变更', async () => {
  const f = fixture(); f.failAudit();
  await assert.rejects(f.service.updatePreferences(actor(), { uiTheme: 'minimal', uiColorMode: 'light', uiFontSize: 'small' }));
  assert.deepEqual(f.users.get('a'), { ui_theme: 'dawn-formation', ui_color_mode: 'dark', ui_font_size: 'larger' });
});
