type DateValue = string | Date | null | undefined;

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour?: string;
  minute?: string;
  second?: string;
}

// Date-only and native datetime-local values are wall dates, not instants.
const wallDate = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:日|[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?)?$/;
const shanghaiClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function dateParts(value: DateValue): DateParts | undefined {
  if (!value) return;
  const match = typeof value === 'string' ? wallDate.exec(value) : null;
  if (match) {
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const check = new Date(`${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00Z`);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return;
    return { year, month, day, hour: match[4], minute: match[5], second: match[6] };
  }
  const date = typeof value === 'string' ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return;
  const parts = Object.fromEntries(shanghaiClock.formatToParts(date).map(({ type, value }) => [type, value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: parts.hour, minute: parts.minute, second: parts.second };
}

const dateLabel = ({ year, month, day }: DateParts) => `${year}年${month}月${day}日`;

export function formatChineseDate(value: DateValue, fallback = '—') {
  const parts = dateParts(value);
  return parts ? dateLabel(parts) : fallback;
}

export function formatChineseMonthDay(value: DateValue, fallback = '—') {
  const parts = dateParts(value);
  return parts ? `${parts.month}月${parts.day}日` : fallback;
}

export function formatChineseDateTime(value: DateValue, { seconds = true, fallback = '—' } = {}) {
  const parts = dateParts(value);
  if (!parts) return fallback;
  const time = parts.hour === undefined ? '' : ` ${parts.hour}:${parts.minute}${seconds && parts.second !== undefined ? `:${parts.second}` : ''}`;
  return dateLabel(parts) + time;
}

export function formatShanghaiTime(value: DateValue, fallback = '') {
  const parts = dateParts(value);
  return parts?.hour === undefined ? fallback : `${parts.hour}:${parts.minute}`;
}

// Only use this on generated messages, never on names or free-form notes.
export function formatChineseDatesInMessage(message: string) {
  return message.replace(/(?<![\w/-])\d{4}[-/]\d{1,2}[-/]\d{1,2}日?(?![\w/-])/g, (value) => formatChineseDate(value, value));
}
