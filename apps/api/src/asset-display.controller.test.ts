import assert from 'node:assert/strict';
import test from 'node:test';
import { AssetDisplayController, validateDisplayKeys } from './asset-display.controller';
import { AssetBorrowPolicyService } from './asset-borrow-policy.service';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';
const categoryId = '00000000-0000-4000-8000-000000000001';
const key = `category:${categoryId}`;
function fixture() {
  const preferences = new Map<string, { sortMode: string; customCategoryIds: string[]; personalPinnedKeys: string[]; version: number }>();
  let global = { keys: [] as string[], version: 0 };
  const audits: unknown[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM asset_categories')) return { rows: [{ id: categoryId, overviewGroup: '礼服' }] };
    if (sql.startsWith('INSERT INTO asset_display_preferences')) {
      if (!preferences.has(params[0] as string)) preferences.set(params[0] as string, { sortMode: 'INITIAL', customCategoryIds: [], personalPinnedKeys: [], version: 0 });
      return { rows: [] };
    }
    if (sql.includes('FROM asset_display_preferences')) return { rows: preferences.has(params[0] as string) ? [structuredClone(preferences.get(params[0] as string)!)] : [] };
    if (sql.startsWith('UPDATE asset_display_preferences')) {
      const old = preferences.get(params[0] as string)!;
      const next = { sortMode: params[1] as string, customCategoryIds: params[2] as string[], personalPinnedKeys: params[3] as string[], version: old.version + 1 };
      preferences.set(params[0] as string, next); return { rows: [structuredClone(next)] };
    }
    if (sql.includes('FROM asset_display_settings')) return { rows: [structuredClone(global)] };
    if (sql.startsWith('UPDATE asset_display_settings')) { global = { keys: params[0] as string[], version: global.version + 1 }; return { rows: [structuredClone(global)] }; }
    if (sql.startsWith('INSERT INTO audit_logs')) { audits.push(params); return { rows: [] }; }
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  const db = { transaction: async (handler: (client: { query: typeof query }) => Promise<unknown>) => {
    const snapshot = structuredClone(preferences), beforeGlobal = structuredClone(global), auditLength = audits.length;
    try { return await handler({ query }); } catch (error) { preferences.clear(); for (const [id, value] of snapshot) preferences.set(id, value); global = beforeGlobal; audits.length = auditLength; throw error; }
  } } as unknown as DatabaseService;
  const policy = { canManage: async (user: AuthUser) => user.role === 'admin' || user.id === 'lead',
    assertCanManage: async (user: AuthUser) => { if (user.role !== 'admin' && user.id !== 'lead') throw new Error('forbidden'); } } as unknown as AssetBorrowPolicyService;
  return { controller: new AssetDisplayController(db, policy), preferences, audits };
}
const actor = (id: string, role: 'member' | 'admin' = 'member') => ({ id, role, capabilities: [] } as unknown as AuthUser);

test('物资显示偏好只写当前账号，局部更新保留其他偏好，过期版本不覆盖', async () => {
  const { controller, preferences } = fixture();
  await controller.savePreferences(actor('a'), { sortMode: 'CUSTOM', customCategoryIds: [categoryId], expectedVersion: 0 });
  await controller.savePreferences(actor('a'), { personalPinnedKeys: [key], expectedVersion: 1 });
  assert.deepEqual(preferences.get('a'), { sortMode: 'CUSTOM', customCategoryIds: [categoryId], personalPinnedKeys: [key], version: 2 });
  assert.equal((await controller.settings(actor('b'))).preferences.sortMode, 'INITIAL');
  await assert.rejects(controller.savePreferences(actor('a'), { sortMode: 'CREATED', expectedVersion: 1 }), /其他页面更新/);
  await assert.rejects(controller.savePreferences(actor('a'), { userId: 'b', sortMode: 'INITIAL', expectedVersion: 2 } as never), /设置无效/);
  assert.equal(preferences.has('b'), false);
});

test('全置顶及顺序属于公共设置，个人空列表不能取消，普通队员无权修改', async () => {
  const { controller, audits } = fixture();
  await controller.saveGlobalPins(actor('lead'), { keys: ['group:礼服', key], expectedVersion: 0 });
  await controller.savePreferences(actor('member'), { personalPinnedKeys: [], expectedVersion: 0 });
  const settings = await controller.settings(actor('member'));
  assert.deepEqual(settings.globalPinnedKeys, ['group:礼服', key]); assert.equal(settings.canManageGlobalPins, false);
  await assert.rejects(controller.saveGlobalPins(actor('member'), { keys: [], expectedVersion: 1 }), /forbidden/);
  await assert.rejects(controller.saveGlobalPins(actor('admin', 'admin'), { keys: [key], expectedVersion: 0 }), /其他管理人员更新/);
  assert.deepEqual((await controller.settings(actor('lead'))).globalPinnedKeys, ['group:礼服', key]); assert.equal(audits.length, 1);
});

test('置顶与排序拒绝重复、无效和已删除的类别，并清理读取时的过期显示引用', async () => {
  for (const value of [null, [key, key], ['category:bad'], [1], new Array(501).fill(key)]) assert.throws(() => validateDisplayKeys(value), /无效|重复|过多/);
  const { controller, preferences } = fixture();
  await assert.rejects(controller.savePreferences(actor('a'), { customCategoryIds: [categoryId, categoryId], expectedVersion: 0 }), /无效|重复/);
  await assert.rejects(controller.savePreferences(actor('a'), { personalPinnedKeys: ['group:已删除'], expectedVersion: 0 }), /目录已变化/);
  assert.equal(preferences.size, 0);
  preferences.set('a', { sortMode: 'CUSTOM', customCategoryIds: [categoryId, 'deleted'], personalPinnedKeys: [key, 'group:已删除'], version: 3 });
  const settings = await controller.settings(actor('a'));
  assert.deepEqual(settings.preferences.customCategoryIds, [categoryId]); assert.deepEqual(settings.preferences.personalPinnedKeys, [key]);
});
