import assert from 'node:assert/strict';
import test from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { assertMeasurementFormats, CLOTHING_SIZE_VALUES, TROUSER_SIZE_VALUES, EU_SHOE_SIZE_VALUES, MeasurementsDto, personalInfoValues } from './personal-info.dto';

test('政治面貌五类可保存和清空，旧名称兼容归类，未知文字和非文本仍拒绝', () => {
  for (const politicalStatus of ['群众', '共青团员', '党员', '预备党员', '其他', null, '']) {
    const dto = plainToInstance(MeasurementsDto, { politicalStatus });
    assert.deepEqual(validateSync(dto), []);
    assert.equal(dto.politicalStatus, politicalStatus === '' ? null : politicalStatus);
  }
  for (const [original, expected] of [[' 中共党员 ', '党员'], ['中共预备党员', '预备党员'], ['民盟盟员', '其他'], ['无党派人士', '其他']]) {
    const dto = plainToInstance(MeasurementsDto, { politicalStatus: original });
    assert.deepEqual(validateSync(dto), []);
    assert.equal(dto.politicalStatus, expected);
    const snapshot = { politicalStatus: original, dormitory: '测试楼 101' };
    assert.equal(personalInfoValues(snapshot).politicalStatus, expected);
    assert.equal(snapshot.politicalStatus, original);
  }
  for (const politicalStatus of ['未知类别', '申请入党', 1, true, {}]) {
    assert.ok(validateSync(plainToInstance(MeasurementsDto, { politicalStatus })).length > 0);
  }
});

test('基础信息数值使用真正的数字，按厘米与千克校验范围及一位小数', () => {
  const valid = plainToInstance(MeasurementsDto, { heightCm: 175.5, weightKg: 65.5, headCircumferenceCm: 57.5 });
  assert.deepEqual(validateSync(valid), []);
  for (const value of [{ heightCm: '175' }, { heightCm: '175cm' }, { weightKg: '65kg' }, { heightCm: 175.55 }, { weightKg: -1 }, { headCircumferenceCm: 81 }, { heightCm: Infinity }]) {
    assert.ok(validateSync(plainToInstance(MeasurementsDto, value)).length > 0);
  }
});

test('身份与住宿和新增身体尺寸均可选填、清空，并拒绝越界或带单位的字符串', () => {
  const details = { dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族',
    shoulderWidthCm: 43.5, sleeveLengthCm: 60, chestCircumferenceCm: 95, waistCircumferenceCm: 78,
    hipCircumferenceCm: 96, trouserLengthCm: 104, calfCircumferenceCm: 35, footLengthCm: 26.5 };
  assert.deepEqual(validateSync(plainToInstance(MeasurementsDto, details)), []);
  assert.deepEqual(validateSync(plainToInstance(MeasurementsDto, {})), []);
  const cleared = plainToInstance(MeasurementsDto, Object.fromEntries(Object.keys(details).map(key => [key, ''])));
  assert.deepEqual(validateSync(cleared), []);
  for (const key of Object.keys(details)) assert.equal(cleared[key as keyof MeasurementsDto], null);
  for (const key of Object.keys(details).filter(key => key.endsWith('Cm'))) {
    for (const value of [-1, 999, 43.55, '43.5', '43.5cm', NaN]) {
      assert.ok(validateSync(plainToInstance(MeasurementsDto, { [key]: value })).length > 0, `${key}: ${value}`);
    }
  }
  for (const value of [{ dormitory: 'a'.repeat(121) }, { ethnicity: 'a'.repeat(31) }, { politicalStatus: '未定义的类别' }]) {
    assert.ok(validateSync(plainToInstance(MeasurementsDto, value)).length > 0);
  }
});

test('新衣服尺码使用165至195预设，鞋码只接受欧码及半码，单位标识与毫米值不混入新资料', () => {
  assert.deepEqual(CLOTHING_SIZE_VALUES, ['165', '170', '175', '180', '185', '190', '195']);
  for (const clothingSize of CLOTHING_SIZE_VALUES) assert.doesNotThrow(() => assertMeasurementFormats({ clothingSize }));
  assert.deepEqual(TROUSER_SIZE_VALUES, CLOTHING_SIZE_VALUES);
  for (const trouserSize of TROUSER_SIZE_VALUES) assert.doesNotThrow(() => assertMeasurementFormats({ trouserSize }));
  for (const trouserSize of ['L', '32', '175/80A', '167', '175 / L']) assert.throws(() => assertMeasurementFormats({ trouserSize }), /裤子尺码/);
  for (const shoeSize of ['30', '42', '42.5', '50']) assert.doesNotThrow(() => assertMeasurementFormats({ shoeSize }));
  for (const clothingSize of ['S', '175/96A', '167', '175 / L']) assert.throws(() => assertMeasurementFormats({ clothingSize }), /衣服尺码/);
  for (const shoeSize of ['265', '265mm', '42.5（欧码）', '29.5', '50.5', '42.25']) assert.throws(() => assertMeasurementFormats({ shoeSize }), /鞋码/);
  assert.equal(EU_SHOE_SIZE_VALUES.length, 41);
});

test('原有文字尺码仅允许原样保留，不能借历史兼容写入新的任意格式，支持清空与标准化', () => {
  const previous = { clothingSize: 'L / 175/96A', trouserSize: 'L / 32 / 175/80A', shoeSize: '265（mm）' };
  assert.doesNotThrow(() => assertMeasurementFormats(previous, previous));
  assert.doesNotThrow(() => assertMeasurementFormats({ clothingSize: null, trouserSize: null, shoeSize: null }, previous));
  assert.doesNotThrow(() => assertMeasurementFormats({ clothingSize: '175', trouserSize: '180', shoeSize: '42.5' }, previous));
  assert.throws(() => assertMeasurementFormats({ shoeSize: '270（mm）' }, previous), /鞋码/);
  assert.throws(() => assertMeasurementFormats({ clothingSize: 'XL' }, previous), /衣服尺码/);
  assert.throws(() => assertMeasurementFormats({ trouserSize: 'XL / 34 / 180/84A' }, previous), /裤子尺码/);
});
