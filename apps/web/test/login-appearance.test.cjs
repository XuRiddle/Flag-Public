const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const output = {};
new Function('exports', ts.transpileModule(readFileSync(path.resolve(__dirname, '../src/login-appearance.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(output);
const baseline = { revision: 3, crimsonStyle: 'ribbon-orbit', dawnStyle: 'group-static' };

test('全站登录外观仅接受已经实现的两种赤红模式和当前晨曦静态图', () => {
  for (const crimsonStyle of ['trio-reveal', 'ribbon-orbit']) {
    assert.deepEqual(output.parseLoginAppearance({ ...baseline, crimsonStyle }), { ...baseline, crimsonStyle });
  }
  for (const value of [null, [], 'ribbon-orbit', {}, { ...baseline, crimsonStyle: 'unknown' },
    { ...baseline, crimsonStyle: null }, { ...baseline, dawnStyle: 'formation-motion' },
    { ...baseline, dawnStyle: null }, { revision: 3, crimsonStyle: 'trio-reveal' }]) {
    assert.equal(output.parseLoginAppearance(value), undefined);
  }
});

test('无效版本或继承字段不能成为可保存的全站配置', () => {
  for (const revision of [0, -1, .5, NaN, Infinity, '3', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(output.parseLoginAppearance({ ...baseline, revision }), undefined);
  }
  assert.equal(output.parseLoginAppearance(Object.create(baseline)), undefined);
  assert.equal(output.parseLoginAppearance({ crimsonStyle: 'trio-reveal', dawnStyle: 'group-static' }), undefined);
});

test('小程序海报开关可保存布尔值，并兼容尚未提供开关的旧后端', () => {
  for (const enabled of [true, false]) {
    const current = { ...baseline, miniPosterMotionEnabled: enabled };
    assert.deepEqual(output.parseLoginAppearance(current), current);
  }
  assert.deepEqual(output.parseLoginAppearance(baseline), baseline);
  assert.equal(output.parseLoginAppearance({ ...baseline, miniPosterMotionEnabled: 'false' }), undefined);
  assert.equal(output.parseLoginAppearance({ ...baseline, miniPosterMotionEnabled: null }), undefined);
});

test('响应只投影公开配置字段，读取备用值不能被意外改写或当作服务器版本', () => {
  const input = { ...baseline, updatedBy: 'private-user', message: 'saved' };
  const parsed = output.parseLoginAppearance(input);
  assert.deepEqual(Object.keys(parsed).sort(), ['crimsonStyle', 'dawnStyle', 'revision']);
  input.crimsonStyle = 'trio-reveal';
  assert.equal(parsed.crimsonStyle, 'ribbon-orbit');
  assert.equal(output.DEFAULT_LOGIN_APPEARANCE.revision, 0);
  assert.equal(output.parseLoginAppearance(output.DEFAULT_LOGIN_APPEARANCE), undefined);
  assert.equal(Object.isFrozen(output.DEFAULT_LOGIN_APPEARANCE), true);
});
