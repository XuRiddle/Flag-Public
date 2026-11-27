import { isEmail } from 'class-validator';
import { CLOTHING_SIZE_VALUES, EU_SHOE_SIZE_VALUES, normalizePoliticalStatus, POLITICAL_STATUS_VALUES } from './personal-info.dto';
import { COLLEGES, type College } from './volunteer-policy';

export const IMPORT_HEADER_FIELDS = [
  { key: 'displayName', label: '姓名', aliases: ['姓名', '队员姓名', 'name', 'fullname'] },
  { key: 'studentNo', label: '学号', aliases: ['学号', '学生学号', 'studentno', 'studentnumber', 'studentid'] },
  { key: 'orgUnit', label: '部门', aliases: ['部门', '所属部门', '组别', '所属组别'] },
  { key: 'cohort', label: '所属中队', aliases: ['所属中队', '中队', '中队编号'] },
  { key: 'phone', label: '手机号', aliases: ['电话', '联系电话', '手机号', '手机号码', '手机', '联系方式', 'phone', 'mobile', 'tel'] },
  { key: 'email', label: '邮箱', aliases: ['邮箱', '电子邮箱', '电子邮件', 'email', 'emailaddress'] },
  { key: 'gender', label: '性别', aliases: ['性别', 'gender', 'sex'] },
  { key: 'heightCm', label: '身高', aliases: ['身高', '身高cm', '身高厘米', '身高厘米cm', 'height', 'heightcm'] },
  { key: 'weightKg', label: '体重', aliases: ['体重', '体重kg', '体重千克', '体重公斤', '体重千克kg', '体重公斤kg', 'weight', 'weightkg'] },
  { key: 'clothingSize', label: '衣服尺码', aliases: ['衣服尺码', '衣服尺码两种规格', '服装尺码', '服装尺寸', '衣服尺寸', '尺码', '衣码', '上衣尺码', '上衣尺寸', '衣服大小', '衣服码数', '服装码数', '服装号型', '衣服型号', 'clothingSize', 'shirtSize'] },
  { key: 'trouserSize', label: '裤子尺码', aliases: ['裤码', '裤子尺码', '裤子尺寸', '裤子码数', '裤子型号', '裤装尺码', '裤装号型', '裤子号型', 'trouserSize', 'pantsSize'] },
  { key: 'shoeSize', label: '鞋码', aliases: ['鞋码', '鞋码欧码', '鞋码eu', '鞋码欧码eu', '鞋子尺码', '鞋子码数', '欧码', 'shoeSize', 'shoeSizeeu'] },
  { key: 'headCircumferenceCm', label: '头围', aliases: ['头围', '头围cm', '头围厘米', '头围厘米cm', 'headCircumference', 'headCircumferencecm'] },
  { key: 'college', label: '书院', aliases: ['书院', '所属书院', 'college'] },
  { key: 'dormitory', label: '宿舍', aliases: ['宿舍', '宿舍门牌号', '宿舍具体到门牌号', '宿舍具体到宿舍门牌号', '宿舍地址', 'dormitory'] },
  { key: 'politicalStatus', label: '政治面貌', aliases: ['政治面貌', 'politicalstatus'] },
  { key: 'ethnicity', label: '民族', aliases: ['民族', 'ethnicity'] },
  { key: 'shoulderWidthCm', label: '肩宽', aliases: ['肩宽', '肩宽cm', '肩宽厘米', '肩宽厘米cm', 'shoulderwidth', 'shoulderwidthcm'] },
  { key: 'sleeveLengthCm', label: '袖长', aliases: ['袖长', '袖长cm', '袖长厘米', '袖长cm不分左右', '袖长不分左右cm', '袖长厘米不分左右', '袖长不分左右厘米', '袖长不分左右', '袖长厘米cm', 'sleevelength', 'sleevelengthcm'] },
  { key: 'chestCircumferenceCm', label: '胸围', aliases: ['胸围', '胸围cm', '胸围厘米', '胸围厘米cm', 'chestcircumference', 'chestcircumferencecm'] },
  { key: 'waistCircumferenceCm', label: '腰围', aliases: ['腰围', '腰围cm', '腰围厘米', '腰围厘米cm', 'waistcircumference', 'waistcircumferencecm'] },
  { key: 'hipCircumferenceCm', label: '臀围', aliases: ['臀围', '臀围cm', '臀围厘米', '臀围厘米cm', 'hipcircumference', 'hipcircumferencecm'] },
  { key: 'trouserLengthCm', label: '裤长', aliases: ['裤长', '裤长cm', '裤长厘米', '裤长厘米cm', 'trouserlength', 'trouserlengthcm'] },
  { key: 'calfCircumferenceCm', label: '小腿围', aliases: ['小腿围', '小腿围cm', '小腿围厘米', '小腿围厘米cm', 'calfcircumference', 'calfcircumferencecm'] },
  { key: 'footLengthCm', label: '脚长', aliases: ['脚长', '脚长cm', '脚长厘米', '脚长厘米cm', 'footlength', 'footlengthcm'] },
] as const;
type ImportColumnKey = typeof IMPORT_HEADER_FIELDS[number]['key'];

// Questionnaire exports may prefix labels with a required marker and question number.
// Keep unit text intact so incompatible units still cannot match a measurement column.
const normalizedHeader = (text: string) => text.normalize('NFKC').trim()
  .replace(/^\*+\s*/, '').replace(/^(?:\d+\s*[.、:)]|\(\s*\d+\s*\))\s*/, '')
  .toLowerCase().replace(/[\s_*()\[\]【】,:：/·-]/g, '');

export function resolveImportColumns(headers: string[]) {
  const columns = {} as Record<ImportColumnKey, number>;
  const matchedColumns: Array<{ header: string; label: string }> = [];
  const columnWarnings: string[] = [];
  for (const field of IMPORT_HEADER_FIELDS) {
    const matches = headers.map((header, index) => ({ header, column: index + 1 }))
      .filter((item) => field.aliases.some((alias) => normalizedHeader(alias) === normalizedHeader(item.header)));
    columns[field.key] = matches.length === 1 ? matches[0].column : 0;
    if (matches.length === 1) matchedColumns.push({ header: matches[0].header, label: field.label });
    if (matches.length > 1) columnWarnings.push(`${field.label}匹配到多列（${matches.map((item) => item.header).join('、')}），请合并为一列；本次该栏目留空。`);
  }
  return { columns, matchedColumns, columnWarnings };
}

function textValue(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return typeof value === 'string' && value.length <= 200 ? value.normalize('NFKC').trim() : '';
}

const clothingByLetter: Record<string, string> = {
  S: '165', M: '170', L: '175', XL: '180', XXL: '185', '2XL': '185',
  XXXL: '190', '3XL': '190', XXXXL: '195', '4XL': '195',
};

export function matchImportedClothingSize(value: unknown): string | null {
  const text = textValue(value).toUpperCase().replace(/\s/g, '')
    .replace(/(X{2,4}L)\(([2-4]XL)\)/g, (original, first: string, second: string) => clothingByLetter[first] === clothingByLetter[second] ? first : original);
  if (text.includes('(') !== text.includes(')')) return null;
  if (clothingByLetter[text]) return clothingByLetter[text];
  if (CLOTHING_SIZE_VALUES.includes(text as typeof CLOTHING_SIZE_VALUES[number])) return text;
  const national = '(165|170|175|180|185|190|195)(?:/\\d{2,3}[A-CY]?)?';
  const letter = '(S|M|L|X{1,4}L|[2-4]XL)';
  const sizeOnly = text.match(new RegExp(`^${national}(?:CM|厘米)?$`));
  if (sizeOnly) return sizeOnly[1];
  const before = text.match(new RegExp(`^${letter}(?:/|-|\\()?${national}\\)?$`));
  if (before) return clothingByLetter[before[1]] === before[2] ? before[2] : null;
  const after = text.match(new RegExp(`^${national}(?:/|-|\\()?${letter}\\)?$`));
  if (after) return clothingByLetter[after[2]] === after[1] ? after[1] : null;
  return null;
}

function matchNumber(value: unknown, min: number, max: number, units: string) {
  const match = textValue(value).match(new RegExp(`^(\\d+(?:\\.\\d+)?)(?:\\s*(?:${units}))?$`, 'i'));
  if (!match) return null;
  const number = Number(match[1]);
  const decimal = match[1].split('.')[1]?.replace(/0+$/, '') ?? '';
  return Number.isFinite(number) && number >= min && number <= max && decimal.length <= 1 ? number : null;
}

export function matchImportedTrouserSize(value: unknown): string | null {
  const direct = matchImportedClothingSize(value);
  if (direct) return direct;
  const text = textValue(value).toUpperCase().replace(/\s/g, '');
  // A waist measurement alone cannot identify a height-based preset.
  const combined = text.match(/^((?:S|M|L|X{1,4}L|[2-4]XL)(?:\([2-4]XL\))?)\/(?:W)?\d{2,3}\/(.+)$/);
  if (combined) return matchImportedClothingSize(`${combined[1]}/${combined[2]}`);
  const waistAndHeight = text.match(/^(?:W)?\d{2,3}\/((?:165|170|175|180|185|190|195)(?:\/\d{2,3}[A-CY]?)?)$/);
  return waistAndHeight ? matchImportedClothingSize(waistAndHeight[1]) : null;
}

function matchShoeSize(value: unknown) {
  const text = textValue(value).toUpperCase();
  const match = text.match(/^(?:(?:EU|欧码)\s*)?(\d+(?:\.\d+)?)(?:\s*(?:码|EU|欧码|\(欧码\)|\(EU\)))?$/);
  if (!match) return null;
  const size = String(Number(match[1]));
  return EU_SHOE_SIZE_VALUES.includes(size) ? size : null;
}

const parsers = {
  dormitory: (value: unknown) => { const text = textValue(value); return text && text.length <= 120 ? text : null; },
  politicalStatus: (value: unknown) => { const text = normalizePoliticalStatus(textValue(value)); return typeof text === 'string' && POLITICAL_STATUS_VALUES.includes(text as typeof POLITICAL_STATUS_VALUES[number]) ? text : null; },
  ethnicity: (value: unknown) => { const text = textValue(value); return text && text.length <= 30 ? text : null; },
  phone: (value: unknown) => { const text = textValue(value); return /^[+\d][\d ()+-]{4,29}$/.test(text) ? text : null; },
  email: (value: unknown) => { const text = textValue(value); return text.length <= 120 && isEmail(text) ? text : null; },
  gender: (value: unknown) => ({ 男: 'MALE', 男生: 'MALE', 男性: 'MALE', M: 'MALE', MALE: 'MALE', 女: 'FEMALE', 女生: 'FEMALE', 女性: 'FEMALE', F: 'FEMALE', FEMALE: 'FEMALE', 其他: 'OTHER', OTHER: 'OTHER' } as Record<string, string>)[textValue(value).toUpperCase()] ?? null,
  heightCm: (value: unknown) => matchNumber(value, 50, 250, 'cm|厘米'),
  weightKg: (value: unknown) => matchNumber(value, 10, 300, 'kg|千克|公斤'),
  clothingSize: matchImportedClothingSize,
  trouserSize: matchImportedTrouserSize,
  shoeSize: matchShoeSize,
  headCircumferenceCm: (value: unknown) => matchNumber(value, 30, 80, 'cm|厘米'),
  shoulderWidthCm: (value: unknown) => matchNumber(value, 5, 100, 'cm|厘米'),
  sleeveLengthCm: (value: unknown) => matchNumber(value, 5, 120, 'cm|厘米'),
  chestCircumferenceCm: (value: unknown) => matchNumber(value, 20, 250, 'cm|厘米'),
  waistCircumferenceCm: (value: unknown) => matchNumber(value, 20, 250, 'cm|厘米'),
  hipCircumferenceCm: (value: unknown) => matchNumber(value, 20, 250, 'cm|厘米'),
  trouserLengthCm: (value: unknown) => matchNumber(value, 20, 160, 'cm|厘米'),
  calfCircumferenceCm: (value: unknown) => matchNumber(value, 5, 100, 'cm|厘米'),
  footLengthCm: (value: unknown) => matchNumber(value, 5, 50, 'cm|厘米'),
  college: (value: unknown) => { const text = textValue(value); return COLLEGES.includes(text as College) ? text as College : null; },
};

export interface ImportedPersonalInfo {
  dormitory: string | null; politicalStatus: string | null; ethnicity: string | null;
  shoulderWidthCm: number | null; sleeveLengthCm: number | null; chestCircumferenceCm: number | null;
  waistCircumferenceCm: number | null; hipCircumferenceCm: number | null; trouserLengthCm: number | null;
  calfCircumferenceCm: number | null; footLengthCm: number | null;
  phone: string | null; email: string | null; gender: string | null;
  heightCm: number | null; weightKg: number | null; clothingSize: string | null;
  trouserSize: string | null; shoeSize: string | null; headCircumferenceCm: number | null; college: College | null;
}

export function normalizeImportedPersonalInfo(source: Record<string, unknown>) {
  const warnings: string[] = [];
  const values = Object.fromEntries(Object.entries(parsers).map(([key, parse]) => {
    const value = parse(source[key]);
    if (value === null && source[key] != null && (typeof source[key] !== 'string' || source[key].trim())) {
      const label = IMPORT_HEADER_FIELDS.find((field) => field.key === key)!.label;
      warnings.push(`${label}格式无法识别，已留空`);
    }
    return [key, value];
  })) as unknown as ImportedPersonalInfo;
  return { values, warnings };
}
