import type { MemberType } from './types';

export const gradeOptions = ['大一', '大二', '大三', '大四'];
export const memberLabels: Record<MemberType, string> = {
  reserve_first: '预备役', reserve_second: '预备役', formal: '正式役', retained: '留队', retired: '已退队',
};
export const memberCategories = [
  { value: '', label: '全部类别' },
  { value: 'reserve', label: memberLabels.reserve_first },
  { value: 'formal', label: memberLabels.formal },
  { value: 'retained', label: memberLabels.retained },
  { value: 'retired', label: memberLabels.retired },
] as const;

export type MemberCategory = typeof memberCategories[number]['value'];
export type TrainingAttendanceCategory = Extract<MemberCategory, '' | 'reserve' | 'formal'>;

export function matchesMemberCategory(type: MemberType, category: MemberCategory) {
  if (category === 'reserve') return type === 'reserve_first' || type === 'reserve_second';
  return category === '' || type === category;
}

export function defaultMemberType(grade: string): MemberType {
  return grade === '大一' ? 'reserve_first' : grade === '大二' ? 'formal' : 'retained';
}
export function twoYearsAfter(date: string): string {
  if (!date) return '';
  const [year, month, day] = date.split('-').map(Number);
  return `${year + 2}-${String(month).padStart(2,'0')}-${String(Math.min(day,new Date(Date.UTC(year + 2,month,0)).getUTCDate())).padStart(2,'0')}`;
}
