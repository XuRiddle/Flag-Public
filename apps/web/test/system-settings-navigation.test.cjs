const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '../src/system-settings-navigation.ts'), 'utf8');
const settings = {};
new Function('exports', ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(settings);

test('系统设置旧锚点会打开对应子页并保留查询参数', () => {
  const query = { source: 'report' };
  const cases = [
    ['#semester-archives', 'settings'],
    ['#volunteer-policy', 'settings-volunteer-policy'],
    ['#training-defaults', 'settings-training-defaults'],
    ['#mail-image-settings', 'settings-mail-images'],
  ];
  for (const [hash, name] of cases) {
    for (const root of ['/settings', '/settings/']) {
      assert.deepEqual(settings.legacySystemSettingsRedirect(root, query, hash), { name, query, replace: true });
    }
    assert.equal(settings.legacySystemSettingsRedirect('/settings/volunteer-policy', query, hash), null);
    assert.equal(settings.legacySystemSettingsRedirect('/scoring', query, hash), null);
  }
  assert.equal(settings.legacySystemSettingsRedirect('/settings', query, ''), null);
  assert.equal(settings.legacySystemSettingsRedirect('/settings', query, '#unknown'), null);
});
