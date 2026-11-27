import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { PoolClient } from 'pg';
import { BadRequestException } from '@nestjs/common';

export const CLOTHING_SIZE_VALUES = ['165', '170', '175', '180', '185', '190', '195'] as const;
export const TROUSER_SIZE_VALUES = CLOTHING_SIZE_VALUES;
export const EU_SHOE_SIZE_VALUES = Array.from({ length: 41 }, (_, index) => String(30 + index * 0.5));
export const POLITICAL_STATUS_VALUES = ['群众', '共青团员', '党员', '预备党员', '其他'] as const;
const legacyPoliticalStatusAliases = new Map<string, string>([
  ['中共党员', '党员'], ['中共预备党员', '预备党员'],
  ...['民革党员', '民盟盟员', '民建会员', '民进会员', '农工党党员', '致公党党员', '九三学社社员', '台盟盟员', '无党派人士']
    .map((status) => [status, '其他'] as [string, string]),
]);

// Keep old application snapshots intact while exposing and saving the current categories.
export function normalizePoliticalStatus(value: unknown) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text ? legacyPoliticalStatusAliases.get(text) ?? text : null;
}

export function assertMeasurementFormats(source: { clothingSize?: string | null; trouserSize?: string | null; shoeSize?: string | null }, previous?: { clothingSize?: string | null; trouserSize?: string | null; shoeSize?: string | null }) {
  if (source.clothingSize != null && source.clothingSize !== previous?.clothingSize?.trim()
    && !CLOTHING_SIZE_VALUES.includes(source.clothingSize as typeof CLOTHING_SIZE_VALUES[number])) {
    throw new BadRequestException('衣服尺码请从 165–195 的预设选项中选择');
  }
  if (source.trouserSize != null && source.trouserSize !== previous?.trouserSize?.trim()
    && !TROUSER_SIZE_VALUES.includes(source.trouserSize as typeof TROUSER_SIZE_VALUES[number])) {
    throw new BadRequestException('裤子尺码请从 165–195 的预设选项中选择');
  }
  if (source.shoeSize != null && source.shoeSize !== previous?.shoeSize?.trim() && !EU_SHOE_SIZE_VALUES.includes(source.shoeSize)) {
    throw new BadRequestException('鞋码请使用欧码 30–50，支持半码（如 42.5）');
  }
}

const NullableText = () => Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() || null : value);
const NullableNumber = () => Transform(({ value }: { value: unknown }) => value === '' ? null : value);

export class MeasurementsDto {
  @NullableText() @IsOptional() @IsIn(['MALE', 'FEMALE', 'OTHER']) gender?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(120) dormitory?: string | null;
  @Transform(({ value }: { value: unknown }) => normalizePoliticalStatus(value)) @IsOptional() @IsIn(POLITICAL_STATUS_VALUES) politicalStatus?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) ethnicity?: string | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(50) @Max(250) heightCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(10) @Max(300) weightKg?: number | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) clothingSize?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) trouserSize?: string | null;
  @NullableText() @IsOptional() @IsString() @MaxLength(30) shoeSize?: string | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(30) @Max(80) headCircumferenceCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(5) @Max(100) shoulderWidthCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(5) @Max(120) sleeveLengthCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(20) @Max(250) chestCircumferenceCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(20) @Max(250) waistCircumferenceCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(20) @Max(250) hipCircumferenceCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(20) @Max(160) trouserLengthCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(5) @Max(100) calfCircumferenceCm?: number | null;
  @NullableNumber() @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(5) @Max(50) footLengthCm?: number | null;
}

export class PersonalInfoDto extends MeasurementsDto {
  @NullableText() @IsOptional() @IsString() @Matches(/^[+\d][\d ()+-]{4,29}$/, { message: '手机号格式不正确' }) phone?: string | null;
  @NullableText() @IsOptional() @IsEmail() @MaxLength(120) email?: string | null;
}

export const MEASUREMENT_COLUMNS = {
  dormitory: 'dormitory', politicalStatus: 'political_status', ethnicity: 'ethnicity',
  gender: 'gender', heightCm: 'height_cm', weightKg: 'weight_kg', clothingSize: 'clothing_size',
  trouserSize: 'trouser_size', shoeSize: 'shoe_size', headCircumferenceCm: 'head_circumference_cm',
  shoulderWidthCm: 'shoulder_width_cm', sleeveLengthCm: 'sleeve_length_cm',
  chestCircumferenceCm: 'chest_circumference_cm', waistCircumferenceCm: 'waist_circumference_cm',
  hipCircumferenceCm: 'hip_circumference_cm', trouserLengthCm: 'trouser_length_cm',
  calfCircumferenceCm: 'calf_circumference_cm', footLengthCm: 'foot_length_cm',
} as const;
export const PERSONAL_INFO_COLUMNS = { ...MEASUREMENT_COLUMNS, phone: 'phone', email: 'email' } as const;
export const measurementKeys = Object.keys(MEASUREMENT_COLUMNS) as Array<keyof MeasurementsDto>;
export const personalInfoKeys = Object.keys(PERSONAL_INFO_COLUMNS) as Array<keyof PersonalInfoDto>;
const numericKeys = new Set(measurementKeys.filter((key) => key.endsWith('Cm') || key === 'weightKg'));

export function measurementsSelect(alias: string) {
  return measurementKeys.map((key) => `${alias}.${MEASUREMENT_COLUMNS[key]}${numericKeys.has(key) ? '::double precision' : ''} AS "${key}"`).join(',');
}

export function personalInfoValues(source: PersonalInfoDto) {
  return Object.fromEntries(personalInfoKeys.filter((key) => source[key] !== undefined)
    .map((key) => [key, key === 'politicalStatus' ? normalizePoliticalStatus(source[key]) : source[key]]));
}

export async function savePersonalInfo(client: PoolClient, userId: string, source: PersonalInfoDto, trustedPrevious?: PersonalInfoDto) {
  const keys = personalInfoKeys.filter((key) => source[key] !== undefined);
  if (!keys.length) return;
  // Retain unchanged legacy sizes, but never accept a new free-form size through an API.
  const previous = trustedPrevious ?? ((source.clothingSize != null || source.trouserSize != null || source.shoeSize != null)
    ? (await client.query<PersonalInfoDto>('SELECT clothing_size AS "clothingSize", trouser_size AS "trouserSize", shoe_size AS "shoeSize" FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0]
    : undefined);
  assertMeasurementFormats(source, previous);
  await client.query(`UPDATE users SET ${keys.map((key, i) => `${PERSONAL_INFO_COLUMNS[key]}=$${i + 2}`).join(',')},updated_at=NOW() WHERE id=$1`,
    [userId, ...keys.map((key) => key === 'politicalStatus' ? normalizePoliticalStatus(source[key]) : source[key])]);
}
