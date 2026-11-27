export type TaskSize = 'LARGE' | 'SMALL';
export const taskSizeLabels = { LARGE: '大任务', SMALL: '小任务' } as const;
export const defaultTaskRewards = () => ({ LARGE: 3, SMALL: 1 });

export function taskDateSuggestions(size: TaskSize, today: string, semester: { startsOn: string; endsOn: string }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return [];
  const date = new Date(`${today}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return [];
  // Recommendations always start after today; a later semester can start on its first eligible day.
  date.setUTCDate(date.getUTCDate() + 1);
  if (date.toISOString().slice(0, 10) < semester.startsOn) date.setTime(Date.parse(`${semester.startsOn}T00:00:00Z`));
  const dates: string[] = [];
  for (let offset = 0; offset < 14; offset++, date.setUTCDate(date.getUTCDate() + 1)) {
    const iso = date.toISOString().slice(0, 10), weekday = date.getUTCDay();
    if (iso > semester.endsOn) break;
    if (size === 'LARGE' ? weekday === 1 : weekday >= 2 && weekday <= 5) dates.push(iso);
    if (dates.length === (size === 'LARGE' ? 2 : 4)) break;
  }
  return dates;
}

export function recommendTaskDate(size: TaskSize, today: string, semester: { startsOn: string; endsOn: string }) {
  return taskDateSuggestions(size, today, semester)[0] ?? '';
}
