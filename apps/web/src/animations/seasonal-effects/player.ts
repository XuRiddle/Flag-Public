export type SeasonalEffectKind = 'snow' | 'ginkgo' | 'maple';

export interface SeasonalEffectPlayerSettings {
  enabled: boolean;
  effect: SeasonalEffectKind;
  density: number;
  speed: number;
  size: number;
  opacity: number;
  wind: number;
}

export interface SeasonalEffectsPlayer {
  update(settings: SeasonalEffectPlayerSettings): void;
  resize(): void;
  pause(): void;
  resume(): void;
  destroy(): void;
  readonly particleCount: number;
  readonly playing: boolean;
}

interface Particle {
  x: number;
  y: number;
  depth: number;
  size: number;
  fall: number;
  sway: number;
  frequency: number;
  phase: number;
  angle: number;
  spin: number;
  flip: number;
  sprite: number;
}

const FRAME_INTERVAL = 1000 / 30;
const MAX_BUFFER_PIXELS = 4_000_000;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const finite = (n: number, fallback: number) => Number.isFinite(n) ? n : fallback;
const between = (a: number, b: number) => a + Math.random() * (b - a);

function normalize(settings: SeasonalEffectPlayerSettings): SeasonalEffectPlayerSettings {
  return {
    enabled: settings.enabled === true,
    effect: settings.effect === 'ginkgo' || settings.effect === 'maple' ? settings.effect : 'snow',
    density: clamp(finite(settings.density, 45), 10, 100),
    speed: clamp(finite(settings.speed, 70), 20, 200),
    size: clamp(finite(settings.size, 100), 50, 180),
    opacity: clamp(finite(settings.opacity, 65), 10, 100),
    wind: clamp(finite(settings.wind, 10), -100, 100),
  };
}

function particleTarget(settings: SeasonalEffectPlayerSettings, width: number, height: number): number {
  if (!settings.enabled) return 0;
  const mobile = width < 768;
  const limit = settings.effect === 'snow' ? (mobile ? 90 : 220) : (mobile ? 28 : 70);
  const area = clamp(Math.sqrt(width * height / (1440 * 900)), .45, 1.35);
  return Math.max(1, Math.round(Math.min(limit, limit * settings.density / 100 * area)));
}

function snowSprite(context: CanvasRenderingContext2D, variant: number) {
  context.translate(64, 64);
  if (variant === 0) {
    const soft = context.createRadialGradient(0, 0, 0, 0, 0, 22);
    soft.addColorStop(0, '#ffffff');
    soft.addColorStop(.42, '#f2f9ff');
    soft.addColorStop(1, 'rgba(182,210,230,0)');
    context.fillStyle = soft;
    context.beginPath(); context.arc(0, 0, 22, 0, 2 * Math.PI); context.fill();
    return;
  }
  // A subtle blue edge keeps the six-armed crystal legible on pale pages.
  for (const [stroke, width] of [['rgba(87,128,157,.34)', 5.5], ['#f4fbff', 3]] as const) {
    context.strokeStyle = stroke;
    context.lineWidth = width;
    context.lineCap = 'round';
    context.beginPath();
    for (let arm = 0; arm < 6; arm++) {
      const angle = arm * Math.PI / 3;
      const point = (x: number, y: number): [number, number] => [Math.cos(angle) * x - Math.sin(angle) * y, Math.sin(angle) * x + Math.cos(angle) * y];
      context.moveTo(0, 0); context.lineTo(...point(43, 0));
      for (const distance of variant === 1 ? [22, 32] : [26]) {
        context.moveTo(...point(distance - 8, -9)); context.lineTo(...point(distance, 0)); context.lineTo(...point(distance - 8, 9));
      }
    }
    context.stroke();
  }
}

function ginkgoSprite(context: CanvasRenderingContext2D, variant: number) {
  context.translate(64, 65);
  const palettes = [['#ffe77c', '#e0a32b'], ['#f8cf42', '#b97a1c'], ['#ffe6a0', '#d99624']];
  const [top, bottom] = palettes[variant]!;
  const color = context.createLinearGradient(-20, -40, 18, 25);
  color.addColorStop(0, top!); color.addColorStop(1, bottom!);
  context.fillStyle = color;
  context.strokeStyle = 'rgba(131,83,15,.6)'; context.lineWidth = 1.1;
  context.beginPath();
  context.moveTo(0, 20);
  context.bezierCurveTo(-14, 7, -43, 4, -49, -13);
  context.bezierCurveTo(-54, -28, -32, -47, -12, -42);
  context.bezierCurveTo(-5, -40, -5, -30, 0, -26);
  context.bezierCurveTo(6, -32, 3, -40, 12, -43);
  context.bezierCurveTo(35, -48, 55, -28, 50, -12);
  context.bezierCurveTo(45, 5, 15, 9, 0, 20);
  context.closePath(); context.fill(); context.stroke();
  context.strokeStyle = 'rgba(154,107,28,.46)'; context.lineWidth = .8;
  for (let vein = -4; vein <= 4; vein++) {
    const x = vein * 10;
    context.beginPath(); context.moveTo(0, 18);
    context.quadraticCurveTo(x * .6, -6, x, -38 + Math.abs(vein) * 4);
    context.stroke();
  }
  context.strokeStyle = '#ad791d'; context.lineWidth = 2;
  context.beginPath(); context.moveTo(0, 18); context.quadraticCurveTo(4, 31, 0, 45); context.stroke();
}

function mapleSprite(context: CanvasRenderingContext2D, variant: number) {
  context.translate(64, 66);
  const palettes = [['#ffb85b', '#c55232'], ['#ee8b47', '#ae3533'], ['#e8a249', '#c05b26']];
  const [top, bottom] = palettes[variant]!;
  const color = context.createLinearGradient(-20, -45, 20, 26);
  color.addColorStop(0, top!); color.addColorStop(1, bottom!);
  context.fillStyle = color;
  context.strokeStyle = 'rgba(122,48,28,.62)'; context.lineWidth = 1.1;
  context.beginPath();
  context.moveTo(0, 25);
  const edge = [[-6, 12], [-27, 19], [-23, 8], [-46, 3], [-35, -8], [-45, -27], [-25, -23], [-23, -42], [-11, -29], [0, -57], [12, -29], [25, -43], [26, -23], [46, -28], [36, -8], [48, 3], [25, 9], [28, 20], [6, 13]];
  for (const [x, y] of edge) context.lineTo(x!, y!);
  context.closePath(); context.fill(); context.stroke();
  context.strokeStyle = 'rgba(126,53,25,.6)'; context.lineWidth = 1.2;
  context.beginPath(); context.moveTo(0, 24); context.lineTo(0, -48);
  for (const [x, y] of [[-34, -21], [-20, -33], [20, -33], [35, -21], [-33, 5], [34, 5]]) {
    context.moveTo(0, 11); context.quadraticCurveTo(x! * .45, y! * .25, x!, y!);
  }
  context.stroke();
  context.strokeStyle = '#96532b'; context.lineWidth = 2.2;
  context.beginPath(); context.moveTo(0, 22); context.quadraticCurveTo(-5, 35, -1, 46); context.stroke();
}

function createSprites(effect: SeasonalEffectKind): HTMLCanvasElement[] {
  return Array.from({ length: 3 }, (_, variant) => {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 128;
    const context = sprite.getContext('2d');
    if (!context) throw new Error('浏览器无法绘制季节特效素材。');
    if (effect === 'snow') snowSprite(context, variant);
    else if (effect === 'ginkgo') ginkgoSprite(context, variant);
    else mapleSprite(context, variant);
    return sprite;
  });
}

/** A decorative, initially paused overlay. The host controls visibility and motion preferences. */
export function createSeasonalEffectsPlayer(canvas: HTMLCanvasElement, initial: SeasonalEffectPlayerSettings): SeasonalEffectsPlayer {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器不支持季节特效画布。');
  let settings = normalize(initial);
  let particles: Particle[] = [];
  let sprites = createSprites(settings.effect);
  let width = 1;
  let height = 1;
  let elapsed = 0;
  let frame = 0;
  let running = false;
  let destroyed = false;
  let lastPaint: number | undefined;
  let observer: ResizeObserver | undefined;

  function makeParticle(startInside: boolean): Particle {
    const snow = settings.effect === 'snow';
    const depth = between(.45, 1);
    return {
      x: between(-30, width + 30), y: startInside ? between(-40, height) : -60,
      depth, size: snow ? between(7, 17) : between(24, 45),
      fall: (snow ? between(26, 58) : between(34, 70)) * depth,
      sway: snow ? between(8, 20) : between(18, 40),
      frequency: between(.6, 1.4), phase: between(0, 2 * Math.PI),
      angle: between(0, Math.PI * 2), spin: between(-.7, .7), flip: between(.7, 1.6),
      sprite: snow && Math.random() < .5 ? 0 : Math.floor(between(0, 3)),
    };
  }

  function syncParticles() {
    const target = particleTarget(settings, width, height);
    if (particles.length > target) particles.length = target;
    while (particles.length < target) particles.push(makeParticle(true));
  }

  function render() {
    context!.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    context!.clearRect(0, 0, width, height);
    if (!settings.enabled) return;
    const snow = settings.effect === 'snow';
    for (const particle of particles) {
      const size = particle.size * particle.depth * settings.size / 100;
      const flip = snow ? 1 : .22 + .78 * Math.abs(Math.cos(elapsed * particle.flip + particle.phase));
      context!.save();
      context!.translate(particle.x, particle.y);
      context!.rotate(particle.angle);
      context!.scale(flip, 1);
      context!.globalAlpha = settings.opacity / 100 * (.48 + .52 * particle.depth);
      context!.drawImage(sprites[particle.sprite]!, -size / 2, -size / 2, size, size);
      context!.restore();
    }
  }

  function advance(delta: number) {
    const factor = settings.speed / 100;
    elapsed += delta * factor;
    for (const particle of particles) {
      particle.x += (settings.wind * .7 * particle.depth + Math.cos(elapsed * particle.frequency + particle.phase) * particle.sway) * delta * factor;
      particle.y += particle.fall * delta * factor;
      particle.angle += particle.spin * delta * factor;
      const margin = Math.max(70, particle.size * settings.size / 100);
      if (particle.y > height + margin) Object.assign(particle, makeParticle(false));
      if (particle.x < -margin) particle.x = width + margin;
      else if (particle.x > width + margin) particle.x = -margin;
    }
  }

  function tick(now: number) {
    if (!running || destroyed) return;
    if (lastPaint === undefined) lastPaint = now;
    const interval = now - lastPaint;
    if (interval >= FRAME_INTERVAL - .5) {
      // Background tabs never fast-forward a screen full of leaves on resume.
      advance(Math.min(interval / 1000, .05));
      lastPaint = now;
      render();
    }
    frame = requestAnimationFrame(tick);
  }

  function pause() {
    running = false;
    cancelAnimationFrame(frame);
    frame = 0;
    lastPaint = undefined;
  }

  function resume() {
    if (destroyed || running || !settings.enabled) return;
    running = true;
    lastPaint = undefined;
    frame = requestAnimationFrame(tick);
  }

  function resize() {
    if (destroyed) return;
    const box = canvas.getBoundingClientRect();
    const nextWidth = Math.max(1, finite(box.width, 0) || window.innerWidth || 1);
    const nextHeight = Math.max(1, finite(box.height, 0) || window.innerHeight || 1);
    const density = Math.min(1.5, Math.max(1, finite(window.devicePixelRatio, 1)), Math.sqrt(MAX_BUFFER_PIXELS / (nextWidth * nextHeight)));
    const previousWidth = width, previousHeight = height;
    width = nextWidth; height = nextHeight;
    const bufferWidth = Math.max(1, Math.floor(width * density));
    const bufferHeight = Math.max(1, Math.floor(height * density));
    if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
      canvas.width = bufferWidth;
      canvas.height = bufferHeight;
    }
    for (const particle of particles) { particle.x *= width / previousWidth; particle.y *= height / previousHeight; }
    syncParticles();
    render();
  }

  function update(next: SeasonalEffectPlayerSettings) {
    if (destroyed) return;
    const previous = settings;
    settings = normalize(next);
    if (previous.effect !== settings.effect) {
      for (const sprite of sprites) sprite.width = sprite.height = 0;
      sprites = createSprites(settings.effect);
      particles = [];
      elapsed = 0;
    }
    syncParticles();
    if (!settings.enabled) pause();
    render();
  }

  function destroy() {
    if (destroyed) return;
    pause(); destroyed = true;
    observer?.disconnect();
    window.removeEventListener('resize', resize);
    for (const sprite of sprites) sprite.width = sprite.height = 0;
    sprites = [];
    particles = [];
    context!.setTransform(1, 0, 0, 1, 0, 0);
    context!.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = canvas.height = 0;
  }

  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
  }
  window.addEventListener('resize', resize);
  resize();
  return { update, resize, pause, resume, destroy,
    get particleCount() { return particles.length; },
    get playing() { return running; },
  };
}
