export interface Measurements {
  dormitory?: string | null;
  politicalStatus?: string | null;
  ethnicity?: string | null;
  gender?: string | null;
  heightCm?: number | null;
  weightKg?: number | null;
  clothingSize?: string | null;
  trouserSize?: string | null;
  shoeSize?: string | null;
  headCircumferenceCm?: number | null;
  shoulderWidthCm?: number | null;
  sleeveLengthCm?: number | null;
  chestCircumferenceCm?: number | null;
  waistCircumferenceCm?: number | null;
  hipCircumferenceCm?: number | null;
  trouserLengthCm?: number | null;
  calfCircumferenceCm?: number | null;
  footLengthCm?: number | null;
}

export interface MeasurementsForm {
  dormitory: string;
  politicalStatus: string;
  ethnicity: string;
  gender: string;
  heightCm: number | '';
  weightKg: number | '';
  clothingSize: string;
  trouserSize: string;
  shoeSize: string;
  headCircumferenceCm: number | '';
  shoulderWidthCm: number | '';
  sleeveLengthCm: number | '';
  chestCircumferenceCm: number | '';
  waistCircumferenceCm: number | '';
  hipCircumferenceCm: number | '';
  trouserLengthCm: number | '';
  calfCircumferenceCm: number | '';
  footLengthCm: number | '';
}

export const politicalStatusOptions = ['群众', '共青团员', '党员', '预备党员', '其他'] as const;
export const numericMeasurementFields = [
  { key: 'heightCm', label: '身高', unit: 'cm', min: 50, max: 250 },
  { key: 'weightKg', label: '体重', unit: 'kg', min: 10, max: 300 },
  { key: 'headCircumferenceCm', label: '头围', unit: 'cm', min: 30, max: 80 },
  { key: 'shoulderWidthCm', label: '肩宽', unit: 'cm', min: 5, max: 100 },
  { key: 'sleeveLengthCm', label: '袖长', unit: 'cm', min: 5, max: 120 },
  { key: 'chestCircumferenceCm', label: '胸围', unit: 'cm', min: 20, max: 250 },
  { key: 'waistCircumferenceCm', label: '腰围', unit: 'cm', min: 20, max: 250 },
  { key: 'hipCircumferenceCm', label: '臀围', unit: 'cm', min: 20, max: 250 },
  { key: 'trouserLengthCm', label: '裤长', unit: 'cm', min: 20, max: 160 },
  { key: 'calfCircumferenceCm', label: '小腿围', unit: 'cm', min: 5, max: 100 },
  { key: 'footLengthCm', label: '脚长', unit: 'cm', min: 5, max: 50 },
] as const;
export const measurementKeys = ['gender', 'dormitory', 'politicalStatus', 'ethnicity', 'heightCm', 'weightKg', 'clothingSize', 'trouserSize', 'shoeSize', 'headCircumferenceCm', 'shoulderWidthCm', 'sleeveLengthCm', 'chestCircumferenceCm', 'waistCircumferenceCm', 'hipCircumferenceCm', 'trouserLengthCm', 'calfCircumferenceCm', 'footLengthCm'] as const;
export const sizingKeys = measurementKeys.filter((key) => key.endsWith('Cm') || key === 'weightKg' || ['clothingSize', 'trouserSize', 'shoeSize'].includes(key));

export const clothingSizeOptions = [
  { value: '165', label: '165 / S' }, { value: '170', label: '170 / M' },
  { value: '175', label: '175 / L' }, { value: '180', label: '180 / XL' },
  { value: '185', label: '185 / XXL（2XL）' }, { value: '190', label: '190 / XXXL（3XL）' },
  { value: '195', label: '195 / XXXXL（4XL）' },
] as const;
export const trouserSizeOptions = clothingSizeOptions;
export const euShoeSizeOptions = Array.from({ length: 41 }, (_, index) => String(30 + index * 0.5));

export function measurementsForm(source?: Measurements | Partial<MeasurementsForm> | null): MeasurementsForm {
  return {
    dormitory: source?.dormitory ?? '', politicalStatus: source?.politicalStatus ?? '', ethnicity: source?.ethnicity ?? '',
    gender: source?.gender ?? '', heightCm: source?.heightCm ?? '', weightKg: source?.weightKg ?? '',
    clothingSize: source?.clothingSize ?? '', trouserSize: source?.trouserSize ?? '', shoeSize: source?.shoeSize ?? '',
    headCircumferenceCm: source?.headCircumferenceCm ?? '',
    shoulderWidthCm: source?.shoulderWidthCm ?? '', sleeveLengthCm: source?.sleeveLengthCm ?? '',
    chestCircumferenceCm: source?.chestCircumferenceCm ?? '', waistCircumferenceCm: source?.waistCircumferenceCm ?? '',
    hipCircumferenceCm: source?.hipCircumferenceCm ?? '', trouserLengthCm: source?.trouserLengthCm ?? '',
    calfCircumferenceCm: source?.calfCircumferenceCm ?? '', footLengthCm: source?.footLengthCm ?? '',
  };
}

export function measurementsPayload(form: MeasurementsForm) {
  return Object.fromEntries(measurementKeys.map((key) => {
    const value = form[key];
    return [key, typeof value === 'string' ? value.trim() || null : value];
  }));
}

export function sizingFilled(source: Measurements) {
  return sizingKeys.filter((key) => source[key] !== undefined && source[key] !== null && source[key] !== '').length;
}
