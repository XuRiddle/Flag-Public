import type { MemberType } from './types';

export function twoYearsAfter(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year + 2, month, 0)).getUTCDate();
  return `${year + 2}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

// Academic terms start in spring (February) and autumn (August).
// Keep the stored scoring type when an old account has no reliable entry date.
export function reserveTypeForSemester(type: MemberType, joinedOn: string | null | undefined, startsOn: string): MemberType {
  if (!type.startsWith('reserve') || !joinedOn) return type;
  const term = (value: string) => {
    const [year, month] = value.slice(0, 10).split('-').map(Number);
    return year * 2 + (month >= 8 ? 1 : month >= 2 ? 0 : -1);
  };
  return term(startsOn) > term(joinedOn) ? 'reserve_second' : 'reserve_first';
}
