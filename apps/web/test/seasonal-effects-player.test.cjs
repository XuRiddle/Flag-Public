const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const compiled = ts.transpileModule(readFileSync(path.resolve(__dirname, '../src/animations/seasonal-effects/player.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const defaults = { enabled: true, effect: 'snow', density: 45, speed: 70, size: 100, opacity: 65, wind: 10 };

function browser(width = 1440, height = 900, dpr = 1) {
  const bounds = { width, height };
  const gradients = { addColorStop() {} };
  const contexts = [];
  const makeContext = () => {
    const state = { draws: 0, translations: [], clears: 0 };
    const context = new Proxy(state, {
      get(target, key) {
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => gradients;
        if (key === 'drawImage') return () => { target.draws++; };
        if (key === 'translate') return (x, y) => { target.translations.push([x, y]); };
        if (key === 'clearRect') return () => { target.clears++; };
        return target[key] ?? (() => {});
      },
      set(target, key, value) { target[key] = value; return true; },
    });
    contexts.push(context);
    return context;
  };
  const canvases = [];
  const makeCanvas = () => {
    const context = makeContext();
    const canvas = { width: 300, height: 150, getContext: () => context, getBoundingClientRect: () => bounds };
    canvases.push(canvas);
    return canvas;
  };
  const root = makeCanvas();
  let nextId = 0;
  const frames = new Map();
  const listeners = new Map();
  const observers = [];
  class ResizeObserverMock {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const output = {};
  new Function('exports', 'window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', compiled)(
    output,
    { innerWidth: width, innerHeight: height, devicePixelRatio: dpr,
      addEventListener: (type, callback) => listeners.set(type, callback),
      removeEventListener: (type, callback) => { if (listeners.get(type) === callback) listeners.delete(type); },
    },
    { createElement: () => makeCanvas() },
    callback => { frames.set(++nextId, callback); return nextId; },
    id => frames.delete(id),
    ResizeObserverMock,
  );
  return { ...output, root, bounds, canvases, context: contexts[0], frames, listeners, observers,
    step(now) { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)); },
  };
}

test('季节特效按屏幕面积控制数量，手机与高分屏有独立硬上限', () => {
  for (const [width, height, effect, cap] of [[1440, 900, 'snow', 220], [390, 844, 'snow', 90], [1440, 900, 'ginkgo', 70], [390, 844, 'ginkgo', 28], [390, 844, 'maple', 28]]) {
    const env = browser(width, height, 4);
    const player = env.createSeasonalEffectsPlayer(env.root, { ...defaults, effect, density: 100 });
    assert.ok(player.particleCount > 0);
    assert.ok(player.particleCount <= cap);
    assert.ok(env.root.width * env.root.height <= 4_000_000);
    assert.ok(env.root.width <= width * 1.5);
    player.destroy();
  }
  const huge = browser(6000, 4000, 3);
  const player = huge.createSeasonalEffectsPlayer(huge.root, { ...defaults, density: 100 });
  assert.ok(huge.root.width * huge.root.height <= 4_000_000);
  assert.equal(player.particleCount, 220);
  player.destroy();
});

test('开关、切换材质与调参不会叠加动画循环或无限累积精灵', () => {
  const env = browser();
  const player = env.createSeasonalEffectsPlayer(env.root, { ...defaults, enabled: false });
  assert.equal(player.particleCount, 0);
  player.resume();
  assert.equal(env.frames.size, 0);
  player.update(defaults);
  assert.equal(player.playing, false);
  player.resume(); player.resume(); player.resume();
  assert.equal(env.frames.size, 1);
  const firstSprites = env.canvases.slice(1, 4);
  player.update({ ...defaults, effect: 'ginkgo' });
  assert.equal(env.frames.size, 1);
  assert.ok(firstSprites.every(canvas => canvas.width === 0 && canvas.height === 0));
  assert.equal(env.canvases.length, 7);
  player.update({ ...defaults, effect: 'ginkgo', speed: 180, size: 150 });
  assert.equal(env.canvases.length, 7);
  assert.equal(env.frames.size, 1);
  player.update({ ...defaults, enabled: false });
  assert.equal(player.playing, false);
  assert.equal(player.particleCount, 0);
  assert.equal(env.frames.size, 0);
  player.destroy();
});

test('暂停和后台恢复不快进粒子，销毁后释放事件、画布和帧回调', () => {
  const env = browser();
  const player = env.createSeasonalEffectsPlayer(env.root, defaults);
  player.resume(); env.step(0); env.step(40);
  assert.ok(env.context.draws > 0);
  const priorDraws = env.context.draws;
  player.pause();
  assert.equal(env.frames.size, 0);
  env.step(10_000);
  assert.equal(env.context.draws, priorDraws);
  player.resume(); env.step(20_000);
  assert.equal(env.context.draws, priorDraws);
  env.step(20_040);
  assert.ok(env.context.draws > priorDraws);
  player.destroy(); player.destroy();
  assert.equal(env.listeners.size, 0);
  assert.ok(env.observers.every(observer => observer.disconnected));
  assert.equal(env.root.width, 0);
  assert.equal(env.root.height, 0);
  assert.equal(env.frames.size, 0);
  assert.equal(player.particleCount, 0);
  player.update(defaults); player.resize(); player.resume(); env.step(30_000);
  assert.equal(player.playing, false);
  assert.equal(env.frames.size, 0);
});

test('视口缩到手机会减少粒子，非有限参数不会污染画布变换', () => {
  const env = browser();
  const player = env.createSeasonalEffectsPlayer(env.root, { ...defaults, effect: 'maple', density: 100 });
  assert.equal(player.particleCount, 70);
  env.bounds.width = 390; env.bounds.height = 844; player.resize();
  assert.ok(player.particleCount <= 28);
  player.update({ ...defaults, effect: 'maple', density: NaN, size: Infinity, speed: NaN, opacity: NaN, wind: Infinity });
  player.resume(); env.step(0); env.step(40);
  assert.ok(env.context.translations.every(pair => pair.every(Number.isFinite)));
  player.destroy();
});
