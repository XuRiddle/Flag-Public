import assert from 'node:assert/strict';
import test from 'node:test';
import { matchImportedClothingSize, matchImportedTrouserSize, normalizeImportedPersonalInfo, resolveImportColumns } from './member-import';
const extraKeys = ['dormitory', 'politicalStatus', 'ethnicity', 'shoulderWidthCm', 'sleeveLengthCm', 'chestCircumferenceCm', 'waistCircumferenceCm', 'hipCircumferenceCm', 'trouserLengthCm', 'calfCircumferenceCm', 'footLengthCm'];
const extraEmpty = Object.fromEntries(extraKeys.map(key => [key, null]));

test('Excel政治面貌使用五类并识别旧分类，未知或缺失内容仍按选填处理', () => {
  const samples = [['群众', '群众'], ['共青团员', '共青团员'], ['党员', '党员'], ['预备党员', '预备党员'], ['其他', '其他'],
    [' 中共党员 ', '党员'], ['中共预备党员', '预备党员'],
    ...['民革党员', '民盟盟员', '民建会员', '民进会员', '农工党党员', '致公党党员', '九三学社社员', '台盟盟员', '无党派人士'].map(value => [value, '其他'])];
  for (const [politicalStatus, expected] of samples) {
    const result = normalizeImportedPersonalInfo({ politicalStatus });
    assert.equal(result.values.politicalStatus, expected);
    assert.deepEqual(result.warnings, []);
  }
  for (const politicalStatus of [undefined, null, '']) {
    const result = normalizeImportedPersonalInfo({ politicalStatus });
    assert.equal(result.values.politicalStatus, null); assert.deepEqual(result.warnings, []);
  }
  const invalid = normalizeImportedPersonalInfo({ politicalStatus: '申请入党' });
  assert.equal(invalid.values.politicalStatus, null); assert.match(invalid.warnings[0], /政治面貌.*留空/);
});

test('花名册保留原有列，自动匹配常见别名、英文和带正确单位的表头', () => {
  const headers = ['姓名', '学号', '部门', '所属中队', ' 手机号码 ', 'E-mail', 'gender', '身高（cm）', '体重（千克 kg）', '服装号型', '鞋码（欧码 EU）', '头围/厘米', '裤子尺码', '所属书院'];
  const result = resolveImportColumns(headers);
  assert.deepEqual(result.columns, { ...Object.fromEntries(extraKeys.map(key => [key, 0])), displayName: 1, studentNo: 2, orgUnit: 3, cohort: 4, phone: 5, email: 6, gender: 7, heightCm: 8, weightKg: 9, clothingSize: 10, trouserSize: 13, shoeSize: 11, headCircumferenceCm: 12, college: 14 });
  assert.equal(result.matchedColumns.length, headers.length); assert.deepEqual(result.columnWarnings, []);
  assert.equal(result.matchedColumns.find((item) => item.header === '裤子尺码')?.label, '裤子尺码');
});

test('选填表头重复时整个栏目留空，未知单位不能误识别为厘米、千克或欧码', () => {
  const result = resolveImportColumns(['姓名', '学号', '电话', '手机号', '身高（米）', '体重（斤）', '鞋码（mm）', '邮箱']);
  assert.equal(result.columns.phone, 0); assert.equal(result.columns.heightCm, 0); assert.equal(result.columns.weightKg, 0); assert.equal(result.columns.shoeSize, 0);
  assert.equal(result.columns.email, 8); assert.match(result.columnWarnings[0], /手机号.*多列.*留空/);
});

test('带题号、必填星号和换行的截图表头可匹配，原始表头仍用于预检展示', () => {
  const headers = ['*1. 姓名', '＊2．性别', '3、书院', '(4) 宿舍（具体到门牌号）', '*5. 政治面貌', '6：学号',
    '7. 手机号', '8. 民族', '9. 身高（cm）', '10. 体重（kg）', '11. 头围（cm）', '12. 肩宽（cm）',
    '13. 袖长（cm）\n（不分左右）', '14. 胸围（cm）', '15. 腰围（cm）', '16. 臀围（cm）', '17. 裤长（cm）',
    '18. 小腿围（cm）', '19. 脚长（cm）', '20. 鞋码', '21. 衣服尺码（两种规格）'];
  const keys = ['displayName', 'gender', 'college', 'dormitory', 'politicalStatus', 'studentNo', 'phone', 'ethnicity',
    'heightCm', 'weightKg', 'headCircumferenceCm', 'shoulderWidthCm', 'sleeveLengthCm', 'chestCircumferenceCm',
    'waistCircumferenceCm', 'hipCircumferenceCm', 'trouserLengthCm', 'calfCircumferenceCm', 'footLengthCm', 'shoeSize', 'clothingSize'];
  const result = resolveImportColumns(headers);
  keys.forEach((key, index) => assert.equal(result.columns[key as keyof typeof result.columns], index + 1, key));
  assert.equal(result.matchedColumns.length, headers.length); assert.deepEqual(result.columnWarnings, []);
  assert.equal(result.matchedColumns.find((column) => column.label === '袖长')?.header, headers[12]);
});

test('新增尺寸列支持厘米和英文表头，但未知单位和重复别名不能误匹配', () => {
  const chinese = ['宿舍（具体到门牌号）', '政治面貌', '民族', '肩宽/厘米', '袖长（cm，不分左右）',
    '胸围（厘米）', '腰围（厘米）', '臀围（厘米）', '裤长（厘米）', '小腿围（厘米）', '脚长（厘米）'];
  const english = ['dormitory', 'political status', 'ethnicity', 'shoulder width (cm)', 'sleeve length (cm)',
    'chest circumference (cm)', 'waist circumference (cm)', 'hip circumference (cm)', 'trouser length (cm)',
    'calf circumference (cm)', 'foot length (cm)'];
  for (const headers of [chinese, english, [...chinese.slice(0, 4), '袖长（不分左右）（厘米）', ...chinese.slice(5)]]) {
    const result = resolveImportColumns(headers);
    extraKeys.forEach((key, index) => assert.equal(result.columns[key as keyof typeof result.columns], index + 1, key));
    assert.deepEqual(result.columnWarnings, []);
  }
  const result = resolveImportColumns(['*12. 肩宽（米）', '13. 袖长（mm）', '19. 脚长（毫米）', '*4. 宿舍', '宿舍地址',
    '14. 胸围（cm）', '胸围（厘米）']);
  for (const key of ['shoulderWidthCm', 'sleeveLengthCm', 'footLengthCm', 'dormitory', 'chestCircumferenceCm'] as const) assert.equal(result.columns[key], 0, key);
  assert.equal(result.columnWarnings.length, 2);
});

test('字母、165至195、国标号型和组合写法均匹配衣服选项，冲突和超范围留空', () => {
  const samples: Array<[unknown, string]> = [[165, '165'], ['S', '165'], ['170', '170'], ['m', '170'], ['175/96A', '175'], [' L / 175/96A ', '175'], ['180(XL)', '180'], ['XL（180/100A）', '180'], ['2XL', '185'], ['185 / XXL（2XL）', '185'], ['xxxl', '190'], ['190/3XL', '190'], ['4XL', '195'], ['１９５', '195']];
  for (const [input, expected] of samples) assert.equal(matchImportedClothingSize(input), expected, String(input));
  for (const input of ['XS', 160, 167, 200, '均码', '175 / XL', 'XL(185)', '175和180', 'L(175', null, {}, true]) assert.equal(matchImportedClothingSize(input), null, String(input));
});

test('基础信息按统一格式保存数字、联系方式、欧码及选填书院', () => {
  const result = normalizeImportedPersonalInfo({ gender: '女', phone: 13800000000, email: ' test@example.org ', heightCm: '175.50cm', weightKg: '65.5 kg', clothingSize: 'L', trouserSize: '32 / 175/80A', shoeSize: '42.5（欧码）', headCircumferenceCm: '57.5厘米', college: '第二书院' });
  assert.deepEqual(result.values, { ...extraEmpty, gender: 'FEMALE', phone: '13800000000', email: 'test@example.org', heightCm: 175.5, weightKg: 65.5, clothingSize: '175', trouserSize: '175', shoeSize: '42.5', headCircumferenceCm: 57.5, college: '第二书院' });
  assert.deepEqual(result.warnings, []);
});

test('截图中的新增身份及尺寸列按文本、枚举和厘米数字导入，错误单位不能改变数值', () => {
  const columns = resolveImportColumns(['宿舍（具体到宿舍门牌号）', '政治面貌', '民族', '肩宽（cm）', '袖长（cm）（不分左右）', '胸围（cm）', '腰围（cm）', '臀围（cm）', '裤长（cm）', '小腿围（cm）', '脚长（cm）']);
  for (const [index, key] of extraKeys.entries()) assert.equal(columns.columns[key as keyof typeof columns.columns], index + 1);
  assert.deepEqual(columns.columnWarnings, []);
  const values = { dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族', shoulderWidthCm: 43.5, sleeveLengthCm: 60,
    chestCircumferenceCm: 95, waistCircumferenceCm: 78, hipCircumferenceCm: 96, trouserLengthCm: 104, calfCircumferenceCm: 35, footLengthCm: 26.5 };
  const source = { ...values, dormitory: ' 测试楼 101 ', shoulderWidthCm: '43.5厘米', footLengthCm: '26.5 cm' };
  const result = normalizeImportedPersonalInfo(source);
  for (const key of extraKeys) assert.equal(result.values[key as keyof typeof result.values], values[key as keyof typeof values]);
  assert.deepEqual(result.warnings, []);
  const invalid = normalizeImportedPersonalInfo({ politicalStatus: '未定义类别', footLengthCm: '265mm', sleeveLengthCm: '0.6m', shoulderWidthCm: '43.55cm' });
  for (const key of ['politicalStatus', 'footLengthCm', 'sleeveLengthCm', 'shoulderWidthCm'] as const) assert.equal(invalid.values[key], null);
  assert.equal(invalid.warnings.length, 4);
});

test('不合法的选填值逐项留空，其他有效资料仍然保留，不猜测单位或性别编码', () => {
  const result = normalizeImportedPersonalInfo({ gender: 1, phone: 'invalid', email: 'not-mail', heightCm: '1.75m', weightKg: '120斤', clothingSize: '175 / XL', shoeSize: '265mm', headCircumferenceCm: 57.55, trouserSize: 'L', college: '未知书院' });
  assert.equal(result.values.trouserSize, '175');
  for (const [key, value] of Object.entries(result.values)) if (key !== 'trouserSize') assert.equal(value, null, key);
  assert.equal(result.warnings.length, 9);
  const empty = normalizeImportedPersonalInfo({}); assert.ok(Object.values(empty.values).every((value) => value === null)); assert.deepEqual(empty.warnings, []);
});

test('裤子尺码匹配相同预设，兼容旧表头和明确的腰围组合，拒绝单独腰围与冲突写法', () => {
  for (const [value, expected] of [['S', '165'], ['180', '180'], ['175/80A', '175'], ['L / 32 / 175/80A', '175'], ['W32/175/80A', '175'], ['185/XXL（2XL）', '185'], ['XXL（2XL）/34/185/90A', '185']]) assert.equal(matchImportedTrouserSize(value), expected, value);
  for (const value of ['32', 'W32', 'XL / 32 / 175/80A', '175 / XL', '160', '167', '200', '均码']) assert.equal(matchImportedTrouserSize(value), null, value);
  assert.equal(resolveImportColumns(['姓名', '学号', '裤码']).columns.trouserSize, 3);
  const duplicate = resolveImportColumns(['姓名', '学号', '裤码', '裤子尺码']);
  assert.equal(duplicate.columns.trouserSize, 0); assert.match(duplicate.columnWarnings[0], /裤子尺码.*多列/);
});

test('确认导入使用的转换同样拦截对象、布尔、非有限数字和超长值', () => {
  for (const bad of [null, {}, true, Infinity, 'bad', 'x'.repeat(500)]) {
    const result = normalizeImportedPersonalInfo({ heightCm: bad, shoeSize: bad, clothingSize: bad });
    assert.equal(result.values.heightCm, null); assert.equal(result.values.shoeSize, null); assert.equal(result.values.clothingSize, null);
  }
});
