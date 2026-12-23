const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vue = require('vue');

const source = readFileSync(path.resolve(__dirname, '../src/components/ChristmasDecorOverlay.vue'), 'utf8')
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
const compiled = ts.transpileModule(source + '\nexport { canvas, particles };', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function overlay(width, height, festival) {
  const props = vue.reactive({ density: 100, speed: 70, lights: true, festival });
  const frames = new Set(), listeners = new Map(), fills = new Set();
  const events = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  const media = { ...events, matches: false };
  const document = { ...events, hidden: false, documentElement: { dataset: { colorMode: 'dark' } } };
  const window = { ...events, devicePixelRatio: 3, matchMedia: () => media };
  const ctx = new Proxy({ fill() { fills.add(this.fillStyle); }, clearRect() { fills.clear(); } }, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  const canvas = { getContext: () => ctx, getBoundingClientRect: () => ({ width, height }) };
  const output = {};
  let mount, unmount, seed = 21;
  const hooks = { ...vue, onMounted: fn => { mount = fn; }, onBeforeUnmount: fn => { unmount = fn; } };
  const math = Object.create(Math);
  math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  new Function('exports', 'require', 'defineProps', 'window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'Math', compiled)(
    output, () => hooks, () => props, window, document, fn => { frames.add(fn); return fn; }, fn => frames.delete(fn), math,
  );
  output.canvas.value = canvas;
  mount();
  return { props, media, document, canvas, frames, fills, listeners, unmount, particles: output.particles };
}

test('旧配置默认圣诞，切换春节即换成花瓣、梅花和可关闭的金光', async () => {
  const { particles, props, frames, fills, canvas, unmount } = overlay(3840, 2160);
  const kinds = () => new Set(particles.map(p => p.kind));
  assert.deepEqual(kinds(), new Set(['snow', 'star', 'bauble']));
  props.festival = 'spring-festival';
  await vue.nextTick();
  assert.deepEqual(kinds(), new Set(['petal', 'blossom', 'glint']));
  assert.ok(fills.has('#ffda80'));
  assert.ok(particles.length <= 94 && canvas.width * canvas.height <= 2_500_000);
  const y = particles[0].y;
  props.lights = false;
  [...frames][0](performance.now() + 50);
  assert.equal(fills.has('#ffda80'), false);
  assert.ok(fills.size > 0 && particles[0].y > y);
  props.festival = 'christmas';
  await vue.nextTick();
  assert.deepEqual(kinds(), new Set(['snow', 'star', 'bauble']));
  assert.equal(frames.size, 1);
  unmount();
});

test('手机春节浮屏限制数量，减少动态、隐藏和打印时暂停，离开时清理', () => {
  const { particles, frames, listeners, media, document, unmount } = overlay(390, 844, 'spring-festival');
  assert.ok(particles.length > 0 && particles.length <= 52);
  media.matches = true; listeners.get('change')();
  assert.equal(frames.size, 0);
  media.matches = false; listeners.get('change')();
  assert.equal(frames.size, 1);
  listeners.get('beforeprint')();
  assert.equal(frames.size, 0);
  document.hidden = true; listeners.get('afterprint')();
  assert.equal(frames.size, 0);
  document.hidden = false; listeners.get('visibilitychange')();
  assert.equal(frames.size, 1);
  unmount();
  assert.equal(frames.size + listeners.size + particles.length, 0);
});
