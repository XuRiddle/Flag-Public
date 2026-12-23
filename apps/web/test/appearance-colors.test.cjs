const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const read = name => readFileSync(path.join(__dirname, '../src', name), 'utf8');
const styles = read('styles.css'), controls = read('ui-controls.css'), appearance = read('appearance.css');
const skins = ['crimson-documentary', 'dawn-formation', 'minimal'];
const darkSelector = "html[data-color-mode='dark']";

function variables(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = css.match(new RegExp(escaped + '\\s*\\{([^}]+)\\}'))?.[1] ?? '';
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
}

function paletteFor(skin, mode) {
  const selector = `html[data-theme='${skin}']`;
  return {
    ...variables(styles, ':root'),
    ...variables(controls, ':root'),
    ...variables(styles, selector),
    ...variables(controls, selector),
    ...variables(appearance, selector),
    ...(mode === 'dark' ? {
      ...variables(appearance, darkSelector),
      ...variables(appearance, selector + "[data-color-mode='dark']"),
    } : {}),
  };
}

function luminance(hex) {
  const value = hex.slice(1); const full = value.length === 3 ? [...value].map(c => c + c).join('') : value;
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255)
    .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    .reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
}
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }

function paletteColor(palette, name) {
  const value = palette[name] ?? name;
  const token = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  const color = token ? palette[token] : value;
  assert.match(color ?? '', /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, `Invalid palette color: ${name}`);
  return color;
}

function assertContrast(palette, foreground, background, context, minimum = 4.5) {
  const ratio = contrast(paletteColor(palette, foreground), paletteColor(palette, background));
  assert.ok(ratio >= minimum, `${context}: ${foreground} on ${background}: ${ratio.toFixed(2)} < ${minimum}`);
}

test('六种外观的正文、辅助文字和主按钮在常态及悬停时清晰可读', () => {
  for (const skin of skins) {
    for (const mode of ['light', 'dark']) {
      const palette = paletteFor(skin, mode);
      const context = `${skin}/${mode}`;
      const surfaces = ['surface', 'page-background', 'action-tint'];
      if (mode === 'dark' || palette['surface-raised']) surfaces.push('surface-raised');
      for (const background of surfaces) {
        for (const text of ['ink', 'muted']) assertContrast(palette, text, background, context);
      }
      for (const background of ['action-accent', 'action-accent-hover']) assertContrast(palette, '#fff', background, context);
      if (skin === 'dawn-formation') {
        for (const background of ['featured-action', 'featured-action-hover']) assertContrast(palette, '#fff', background, context);
        assert.notEqual(palette['featured-action'], palette['action-accent']);
      }
    }
  }
});

test('暗夜审批、借用和警告提示保持可区分且可读的语义色', () => {
  const kinds = ['success', 'warning', 'danger', 'info'];
  for (const skin of skins) {
    const palette = paletteFor(skin, 'dark');
    for (const kind of kinds) assertContrast(palette, `${kind}-copy`, `${kind}-surface`, skin);
    assert.equal(new Set(kinds.map(kind => paletteColor(palette, `${kind}-copy`))).size, kinds.length, skin);
  }
});

test('三套暗夜皮肤的强调区、重点卡片和焦点轮廓保持可读与可见', () => {
  for (const skin of skins) {
    const palette = paletteFor(skin, 'dark');
    for (const foreground of ['ink', 'muted', 'brand-highlight']) assertContrast(palette, foreground, 'brand-tint', skin);
    assertContrast(palette, 'brand-highlight', 'surface', skin);
    for (const foreground of ['ink', 'muted', 'spotlight-copy']) assertContrast(palette, foreground, 'spotlight-surface', skin);
    assertContrast(palette, 'spotlight-copy', 'action-tint', skin);
    assertContrast(palette, 'control-border', 'surface-raised', skin, 3);
    for (const background of ['page-background', 'surface', 'surface-raised', 'action-tint', 'brand-tint']) {
      assertContrast(palette, 'focus-ring', background, skin, 3);
    }
  }
});
