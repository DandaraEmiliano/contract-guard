/** Calendar date without time zone, always 'YYYY-MM-DD'. Lexicographic order == chronological order. */
export type LocalDate = string;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const BR_DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseIsoDate(value: string): LocalDate {
  const match = ISO_DATE.exec(value.trim());
  if (!match || !isRealDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new InvalidDateError(value, 'YYYY-MM-DD');
  }
  return value.trim();
}

export function isIsoDate(value: string): boolean {
  try {
    parseIsoDate(value);
    return true;
  } catch {
    return false;
  }
}

/** Upstream master table stores dates as 'DD/MM/YYYY' text. */
export function parseBrDate(value: string): LocalDate {
  const match = BR_DATE.exec(value.trim());
  if (!match) throw new InvalidDateError(value, 'DD/MM/YYYY');
  const [, day, month, year] = match as unknown as [string, string, string, string];
  if (!isRealDate(Number(year), Number(month), Number(day))) throw new InvalidDateError(value, 'DD/MM/YYYY');
  return `${year}-${month}-${day}`;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function minDate(a: LocalDate, b: LocalDate): LocalDate {
  return a <= b ? a : b;
}

export function maxDate(a: LocalDate, b: LocalDate): LocalDate {
  return a >= b ? a : b;
}

export function isWithin(date: LocalDate, from: LocalDate, to: LocalDate | null): boolean {
  return date >= from && (to === null || date <= to);
}

export function todayUtc(): LocalDate {
  return new Date().toISOString().slice(0, 10);
}

export class InvalidDateError extends Error {
  constructor(value: string, format: string) {
    super(`Invalid date '${value}', expected ${format}`);
  }
}
