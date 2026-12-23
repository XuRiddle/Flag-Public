<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ChristmasDecorSettings } from '../christmas-decor';

const props = defineProps<{ density: number; speed: number; lights: boolean; festival?: ChristmasDecorSettings['festival'] }>();
const canvas = ref<HTMLCanvasElement | null>(null);
const playing = ref(false);

type Particle = {
  x: number;
  y: number;
  depth: number;
  phase: number;
  kind: 'snow' | 'star' | 'bauble' | 'petal' | 'blossom' | 'glint';
  color: string;
};

const particles: Particle[] = [];
const ornamentColors = ['#db464f', '#d69837', '#3ca884'];
let context: CanvasRenderingContext2D | null | undefined;
let preference: MediaQueryList | undefined;
let width = 0;
let height = 0;
let frame: number | null = null;
let lastPaint = 0;
let springTime = 0;
let hiddenByPage = false;
let printing = false;

const cap = (value: number, min: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

function makeParticle(y: number): Particle {
  const select = Math.random();
  if (props.festival === 'spring-festival') {
    const kind = select < .69 ? 'petal' : select < .79 ? 'blossom' : 'glint';
    const distance = .02 + Math.random() * (width < 620 ? .16 : .23);
    const edge = Math.random() < .5 ? distance : 1 - distance;
    const x = kind === 'petal' && Math.random() < .24 ? Math.random() : edge;
    return {
      x: x * width, y, depth: .25 + Math.random() * .75,
      phase: Math.random() * Math.PI * 2, kind, color: Math.random() < .5 ? '#ed4b41' : '#ef8290',
    };
  }
  const kind = select < .78 ? 'snow' : select < .94 ? 'star' : 'bauble';
  const left = Math.random() < .5;
  // Stronger ornaments stay towards the sides, leaving the main reading area quiet.
  const x = kind === 'snow' ? Math.random() : left ? .02 + Math.random() * .23 : .75 + Math.random() * .23;
  return {
    x: x * width, y, depth: .25 + Math.random() * .75,
    phase: Math.random() * Math.PI * 2, kind,
    color: ornamentColors[Math.floor(Math.random() * ornamentColors.length)]!,
  };
}

function syncDensity() {
  if (width <= 0 || height <= 0) return;
  const capacity = width < 620 ? 52 : 94;
  const area = Math.max(.42, Math.min(1, Math.sqrt(width * height / 1_260_000)));
  const target = Math.max(8, Math.round(capacity * area * cap(props.density, 10, 100, 45) / 100));
  if (target < particles.length) particles.length = target;
  while (particles.length < target) particles.push(makeParticle(Math.random() * height));
}

function resize() {
  const node = canvas.value;
  if (!node || !context) return;
  const rect = node.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const oldWidth = width;
  const oldHeight = height;
  width = rect.width;
  height = rect.height;
  const ratio = Math.min(window.devicePixelRatio || 1, 1.6, Math.sqrt(2_500_000 / (width * height)));
  node.width = Math.max(1, Math.floor(width * ratio));
  node.height = Math.max(1, Math.floor(height * ratio));
  context.setTransform(node.width / width, 0, 0, node.height / height, 0, 0);
  if (oldWidth && oldHeight) for (const particle of particles) {
    particle.x *= width / oldWidth;
    particle.y *= height / oldHeight;
  }
  syncDensity();
}

function paintStar(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.quadraticCurveTo(x + .46 * radius, y - .46 * radius, x + radius, y);
  ctx.quadraticCurveTo(x + .46 * radius, y + .46 * radius, x, y + radius);
  ctx.quadraticCurveTo(x - .46 * radius, y + .46 * radius, x - radius, y);
  ctx.quadraticCurveTo(x - .46 * radius, y - .46 * radius, x, y - radius);
  ctx.closePath();
  ctx.fill();
}

function paintSpring(ctx: CanvasRenderingContext2D, particle: Particle, dark: boolean) {
  const { depth, phase, kind, y } = particle;
  if (kind === 'glint' && !props.lights) return;
  // Sway around a fixed anchor so long falls never carry clusters onto the text.
  const angle = springTime * (.54 + depth * .32) + phase;
  const x = particle.x + Math.sin(angle) * Math.min(width * .038, 12 + depth * 26);
  const edge = Math.min(1, Math.abs(2 * x / width - 1));
  const alpha = (.29 + depth * .48) * (.24 + .76 * edge);
  if (kind === 'glint') {
    ctx.globalAlpha = alpha * (.7 + .3 * Math.sin(angle * 2));
    ctx.fillStyle = dark ? '#ffda80' : '#da8c14';
    paintStar(ctx, x, y, 1.5 + depth * 3.1);
    return;
  }

  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha * (dark ? 1 : .88);
  ctx.fillStyle = particle.color;
  if (kind === 'blossom') {
    const radius = 4 + depth * 5.5;
    ctx.rotate(angle * .45);
    ctx.scale(radius, radius);
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.ellipse(0, -.55, .39, .49, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.rotate(2 * Math.PI / 5);
    }
    ctx.fillStyle = '#ffd471';
    ctx.beginPath();
    ctx.arc(0, 0, .23, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const radius = 2.4 + depth * 4.2;
    ctx.rotate(phase + .92 * Math.sin(angle) + springTime * .28);
    ctx.scale(radius * (.18 + .82 * Math.abs(Math.cos(angle * 1.35))), radius);
    ctx.beginPath();
    ctx.moveTo(-.17, 1);
    ctx.bezierCurveTo(-1.6, -.53, -.25, -1.38, .45, -.92);
    ctx.bezierCurveTo(1.14, -.46, .52, .55, -.17, 1);
    ctx.fill();
    ctx.fillStyle = '#ffd0ac';
    ctx.globalAlpha *= .65;
    ctx.beginPath();
    ctx.moveTo(-.17, 1);
    ctx.quadraticCurveTo(.38, .12, .45, -.92);
    ctx.bezierCurveTo(1.14, -.46, .52, .55, -.17, 1);
    ctx.fill();
  }
  ctx.restore();
}

function paint(delta: number, time: number) {
  const ctx = context;
  if (!ctx || !width || !height) return;
  ctx.clearRect(0, 0, width, height);
  const dark = document.documentElement.dataset.colorMode === 'dark';
  const pace = cap(props.speed, 20, 200, 70) / 100;
  const spring = props.festival === 'spring-festival';
  if (spring) springTime += delta * pace;
  for (const particle of particles) {
    const { depth, phase, kind } = particle;
    if (spring) {
      particle.y += delta * pace * (12 + depth * 32 + 6 * Math.cos(springTime + phase));
      if (particle.y > height + 12) Object.assign(particle, makeParticle(-12));
      paintSpring(ctx, particle, dark);
      continue;
    }
    particle.x += delta * pace * (4 + Math.sin(time * .44 + phase) * (9 + depth * 12));
    particle.y += delta * pace * (14 + depth * 42) * (kind === 'bauble' ? .65 : 1);
    if (particle.y > height + 10) Object.assign(particle, makeParticle(-10));
    if (particle.x > width + 12) particle.x = -12;
    if (particle.x < -12) particle.x = width + 12;
    const { x, y } = particle;
    const softCenter = .55 + .45 * Math.pow(Math.abs(2 * x / width - 1), .8);
    const alpha = (.3 + depth * .37) * softCenter;
    if (kind === 'star' && props.lights) {
      ctx.globalAlpha = alpha * (.72 + .28 * Math.sin(time * .92 + phase));
      ctx.fillStyle = dark ? '#ffda96' : '#ba792d';
      paintStar(ctx, x, y, 2.5 + depth * 3.5);
    } else if (kind === 'bauble') {
      ctx.globalAlpha = alpha * .58;
      const radius = 1.9 + depth * 2.5;
      ctx.fillStyle = particle.color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dark ? '#e5cba1' : '#a67a44';
      ctx.fillRect(x - radius * .36, y - radius * 1.25, radius * .72, radius * .32);
      ctx.fillStyle = '#fff3d5';
      ctx.beginPath();
      ctx.arc(x - radius * .27, y - radius * .28, radius * .27, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalAlpha = alpha * (dark ? .94 : .63);
      const radius = .75 + depth * 2.05;
      ctx.fillStyle = dark ? '#eefbff' : '#a4bfcc';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (!dark && depth > .65) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x - radius * .16, y - radius * .13, radius * .53, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
}

function tick(now: number) {
  if (!playing.value) return;
  const elapsed = now - lastPaint;
  if (elapsed >= 32) {
    lastPaint = now;
    paint(Math.min(elapsed / 1000, .05), now / 1000);
  }
  frame = requestAnimationFrame(tick);
}

function stop() {
  playing.value = false;
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
  context?.clearRect(0, 0, width, height);
}

function sync() {
  if (!context || hiddenByPage || printing || document.hidden || preference?.matches) { stop(); return; }
  if (playing.value) return;
  resize();
  lastPaint = performance.now();
  playing.value = true;
  paint(0, lastPaint / 1000);
  frame = requestAnimationFrame(tick);
}

function beforePrint() { printing = true; stop(); }
function afterPrint() { printing = false; sync(); }
function onPageHide() { hiddenByPage = true; stop(); }
function onPageShow() { hiddenByPage = false; sync(); }

watch(() => props.density, syncDensity);
watch(() => props.festival, () => {
  particles.length = 0;
  syncDensity();
  if (playing.value) paint(0, performance.now() / 1000);
});
onMounted(() => {
  context = canvas.value?.getContext('2d');
  if (!context) return;
  preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  preference.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  sync();
});
onBeforeUnmount(() => {
  stop();
  preference?.removeEventListener('change', sync);
  document.removeEventListener('visibilitychange', sync);
  window.removeEventListener('resize', resize);
  window.removeEventListener('beforeprint', beforePrint);
  window.removeEventListener('afterprint', afterPrint);
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('pageshow', onPageShow);
  particles.length = 0;
  context = null;
});
</script>

<template>
  <canvas ref="canvas" class="christmas-decor-overlay" aria-hidden="true"
    :data-festival="festival ?? 'christmas'" :data-playing="playing" />
</template>

<style scoped>
.christmas-decor-overlay {
  position: fixed;
  inset: 0;
  z-index: 55;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
  user-select: none;
  contain: strict;
}
@media (prefers-reduced-motion: reduce), print { .christmas-decor-overlay { display: none; } }
</style>
