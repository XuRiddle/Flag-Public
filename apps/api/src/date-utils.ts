export function dayOfWeekForIsoDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return Number.NaN;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

export function isoDatesMatchingWeekdays(startDate: string, endDate: string, weekdays: number[]) {
  const startDay = dayOfWeekForIsoDate(startDate);
  const endDay = dayOfWeekForIsoDate(endDate);
  if (Number.isNaN(startDay) || Number.isNaN(endDay) || endDate < startDate) return [];

  const selectedDays = new Set(weekdays);
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  const result: string[] = [];
  for (let value = start; value <= end; value += 24 * 60 * 60 * 1000) {
    const date = new Date(value);
    if (selectedDays.has(date.getUTCDay())) result.push(date.toISOString().slice(0, 10));
  }
  return result;
}

export function shanghaiToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function shanghaiDateKey(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return shanghaiToday(date);
}

export function shanghaiWeekStart(now = new Date()) {
  const today = shanghaiToday(now);
  const weekday = dayOfWeekForIsoDate(today);
  const daysSinceMonday = (weekday + 6) % 7;
  const mondayUtc = Date.parse(`${today}T00:00:00Z`) - daysSinceMonday * 24 * 60 * 60 * 1000;
  const monday = new Date(mondayUtc).toISOString().slice(0, 10);
  return new Date(`${monday}T00:00:00+08:00`);
}
