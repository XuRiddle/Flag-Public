const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = readFileSync(path.join(__dirname, '../src/asset-display.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const context = vm.createContext({ exports: {}, Intl, Map, Set, Date }); vm.runInContext(code, context);
const { sortInventoryCards, moveAssetKey, effectivePinnedKeys } = context.exports;
const cards = [{ id: 'z', name: '作战靴', createdAt: '2026-01-01' }, { id: 'l', name: '礼服', createdAt: '2026-03-01' }, { id: 'n', name: '内腰带', createdAt: '2026-02-01' }];
const ids = (value) => Array.from(value, (item) => item.id);
test('库存默认以中文拼音首字母排序，创建时间及个人自定义排序不改变原数组', () => {
  assert.deepEqual(ids(sortInventoryCards(cards, 'INITIAL', [])), ['l', 'n', 'z']);
  assert.deepEqual(ids(sortInventoryCards(cards, 'CREATED', [])), ['z', 'n', 'l']);
  assert.deepEqual(ids(sortInventoryCards(cards, 'CUSTOM', ['n', 'deleted', 'l'])), ['n', 'l', 'z']);
  assert.deepEqual(ids(cards), ['z', 'l', 'n']);
});
test('全置顶按公共顺序固定在前，个人列表无法取消或改变全置顶，新旧重叠仅显示一次', () => {
  assert.deepEqual(Array.from(effectivePinnedKeys(['global-b', 'global-a'], [], new Set(['global-a', 'global-b']))), ['global-b', 'global-a']);
  assert.deepEqual(Array.from(effectivePinnedKeys(['global-b', 'global-a'], ['own', 'global-a', 'deleted'], new Set(['own', 'global-a', 'global-b']))), ['global-b', 'global-a', 'own']);
});
test('拖动及上下移动保留所有卡片，非法来源和目标不改变列表', () => {
  assert.deepEqual(Array.from(moveAssetKey(['a', 'b', 'c'], 'a', 'c')), ['b', 'c', 'a']);
  assert.deepEqual(Array.from(moveAssetKey(['a', 'b', 'c'], 'c', 'a')), ['c', 'a', 'b']);
  assert.deepEqual(Array.from(moveAssetKey(['a', 'b'], 'unknown', 'a')), ['a', 'b']);
});
