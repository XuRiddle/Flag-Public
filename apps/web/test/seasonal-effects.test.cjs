const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const output = {};
new Function('exports', ts.transpileModule(readFileSync(path.resolve(__dirname, '../src/seasonal-effects.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(output);
const baseline = { revision: 3, enabled: true, effect: 'snow', density: 45, speed: 70, size: 100, opacity: 65, wind: 10 };

test('季节特效读取严格区分三种图案、布尔开关与整数范围', () => {
  for (const effect of ['snow', 'ginkgo', 'maple']) assert.deepEqual(output.parseSeasonalEffects({ ...baseline, effect }), { ...baseline, effect });
  for (const value of [null, [], {}, Object.create(baseline), { ...baseline, enabled: 'true' }, { ...baseline, effect: 'rain' },
    { ...baseline, effect: { toString: () => 'snow' } }, { ...baseline, revision: 0 }, { ...baseline, revision: 2147483648 }]) {
    assert.equal(output.parseSeasonalEffects(value), undefined);
  }
  for (const [key, min, max] of [['density',10,100],['speed',20,200],['size',50,180],['opacity',10,100],['wind',-100,100]]) {
    for (const valid of [min, max]) assert.equal(output.parseSeasonalEffects({ ...baseline, [key]: valid })[key], valid);
    for (const invalid of [min-1, max+1, 1.5, NaN, Infinity, String(min), null]) assert.equal(output.parseSeasonalEffects({ ...baseline, [key]: invalid }), undefined);
  }
});

test('公开配置去掉额外数据，离线备用值默认关闭且不能成为服务器版本', () => {
  assert.deepEqual(output.parseSeasonalEffects({ ...baseline, updatedBy: 'private-user' }), baseline);
  assert.equal(Object.isFrozen(output.DEFAULT_SEASONAL_EFFECTS), true);
  assert.equal(output.DEFAULT_SEASONAL_EFFECTS.enabled, false);
  assert.equal(output.parseSeasonalEffects(output.DEFAULT_SEASONAL_EFFECTS), undefined);
});

test('保存广播仅传有效视觉数据，跨页信号可清理且不依赖本地存储可写', () => {
  const listeners = new Map();
  const stored = [];
  global.window = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
    dispatchEvent: event => { listeners.get(event.type)?.(event); },
    localStorage: { setItem: (key, value) => stored.push([key, value]) },
  };
  const previousCustomEvent = global.CustomEvent;
  global.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  const received = [];
  const unsubscribe = output.subscribeSeasonalEffects(value => received.push(value));
  try {
    output.publishSeasonalEffects(baseline);
    assert.deepEqual(received, [baseline]);
    assert.deepEqual(JSON.parse(stored[0][1]), baseline);
    listeners.get('storage')({ key: stored[0][0], newValue: JSON.stringify({ ...baseline, revision: 4, enabled: false }) });
    assert.equal(received.at(-1).enabled, false);
    listeners.get('storage')({ key: stored[0][0], newValue: '{invalid' });
    output.publishSeasonalEffects({ ...baseline, revision: 0 });
    assert.equal(received.length, 2);
    global.window.localStorage.setItem = () => { throw new Error('storage unavailable'); };
    assert.doesNotThrow(() => output.publishSeasonalEffects({ ...baseline, revision: 5 }));
    assert.equal(received.at(-1).revision, 5);
    unsubscribe();
    assert.equal(listeners.size, 0);
  } finally { delete global.window; global.CustomEvent = previousCustomEvent; }
});
