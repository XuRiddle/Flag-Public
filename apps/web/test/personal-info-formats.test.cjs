const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const code = ts.transpileModule(readFileSync(path.join(__dirname, '../src/personal-info.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const context = vm.createContext({ exports: {} }); vm.runInContext(code, context);
const { clothingSizeOptions, trouserSizeOptions, euShoeSizeOptions, measurementsForm, measurementsPayload } = context.exports;

test('截图中缺少的身份和尺寸字段能载入、保存及清空，住宿不参与尺码完成度', () => {
  const original = { dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族',
    shoulderWidthCm: 43.5, sleeveLengthCm: 60, chestCircumferenceCm: 95, waistCircumferenceCm: 78,
    hipCircumferenceCm: 96, trouserLengthCm: 104, calfCircumferenceCm: 35, footLengthCm: 26.5 };
  const form = measurementsForm(original), payload = measurementsPayload(form);
  for (const [key, value] of Object.entries(original)) assert.equal(payload[key], value);
  assert.equal(context.exports.sizingFilled({ dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族' }), 0);
  assert.equal(context.exports.sizingFilled(original), 8);
  for (const key of Object.keys(original)) form[key] = '';
  for (const key of Object.keys(original)) assert.equal(measurementsPayload(form)[key], null);
});
test('衣服下拉包含165至195并显示S到4XL参考，鞋码预设仅包含欧码数字及半码', () => {
  assert.deepEqual(Array.from(clothingSizeOptions, (item) => item.value), ['165', '170', '175', '180', '185', '190', '195']);
  assert.deepEqual(Array.from(trouserSizeOptions, (item) => [item.value, item.label]), Array.from(clothingSizeOptions, (item) => [item.value, item.label]));
  assert.match(clothingSizeOptions[0].label, /S/); assert.match(clothingSizeOptions[3].label, /XL/); assert.match(clothingSizeOptions[6].label, /4XL/);
  assert.equal(euShoeSizeOptions[0], '30'); assert.equal(euShoeSizeOptions.at(-1), '50'); assert.equal(euShoeSizeOptions.includes('42.5'), true);
  assert.ok(euShoeSizeOptions.every((value) => /^\d+(?:\.5)?$/.test(value)));
});
test('已有衣服和鞋码标识不会在载入表单时被转换，数字字段与选填清空保持正确类型', () => {
  const original = { clothingSize: 'L / 175/96A', trouserSize: 'L / 32 / 175/80A', shoeSize: '265（mm）', heightCm: 175.5, weightKg: 65.5, headCircumferenceCm: 57.5 };
  const form = measurementsForm(original), payload = measurementsPayload(form);
  for (const [key, value] of Object.entries(original)) assert.equal(payload[key], value);
  form.clothingSize = '180'; form.trouserSize = '185'; form.shoeSize = '42.5'; form.headCircumferenceCm = '';
  const updated = measurementsPayload(form);
  assert.equal(updated.clothingSize, '180'); assert.equal(updated.shoeSize, '42.5'); assert.equal(updated.headCircumferenceCm, null); assert.equal(typeof updated.heightCm, 'number');
  assert.equal(updated.trouserSize, '185'); form.trouserSize = ''; assert.equal(measurementsPayload(form).trouserSize, null);
});
