const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

function load(name, resolveImport) {
  const source = readFileSync(path.join(__dirname, '../src', `${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', compiled)(exports, resolveImport);
  return exports;
}

const dates = load('date-display');
const { inboxDescription } = load('inbox-display', () => dates);

test('纯日期和旧斜杠格式统一为中文，保留空值和无效日期的备用文字', () => {
  for (const value of ['2026-03-04', '2026/03/04', '2026/3/4日']) {
    assert.equal(dates.formatChineseDate(value), '2026年3月4日');
  }
  assert.equal(dates.formatChineseMonthDay('2026-03-04'), '3月4日');
  assert.equal(dates.formatChineseDate('2024-02-29'), '2024年2月29日');
  assert.equal(dates.formatChineseDate('2026-02-29'), '—');
  assert.equal(dates.formatChineseDate(null, '未设置'), '未设置');
});

test('跨日时间戳转为北京时间，表单日期时间按原来输入的墙上时间显示', () => {
  assert.equal(dates.formatChineseDateTime('2026-11-24T16:05:09Z'), '2026年11月25日 00:05:09');
  assert.equal(dates.formatChineseDateTime('2026-11-25T07:30', { seconds: false }), '2026年11月25日 07:30');
  assert.equal(dates.formatShanghaiTime('2026-11-25T15:04:00+08:00'), '15:04');
  assert.equal(dates.formatChineseDateTime('invalid', { fallback: '时间待定' }), '时间待定');
});

test('系统校验提示会显示中文日期，普通比例和标识按原文显示', () => {
  assert.equal(dates.formatChineseDatesInMessage('有效范围（2026-09-01 至 2027/1/31日），数量 2/3，批次 X2026-09-01'),
    '有效范围（2026年9月1日 至 2027年1月31日），数量 2/3，批次 X2026-09-01');
});

test('待办仅格式化系统添加的日期片段，备注中的日期保持原样', () => {
  assert.equal(inboxDescription({ type: 'LEAVE', description: '2026-11-25 · 原备注 2026/10/5' }), '2026年11月25日 · 原备注 2026/10/5');
  assert.equal(inboxDescription({ type: 'LOAN', description: '训练 · 应还 2026-12-01' }), '训练 · 应还 2026年12月1日');
  assert.equal(inboxDescription({ type: 'ASSET_NOTE', description: '2026-11-25 · 核对库存' }), '2026-11-25 · 核对库存');
});
