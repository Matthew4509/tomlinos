// Calendar days as "YYYY-MM-DD" text: making, moving and comparing them. A day is worked out in UTC, so a clock change
// can never move it; `dateKey` and `clockOf` read a Date in local time, as the calendar shows it.

const pad = (n: number) => String(n).padStart(2, '0');

/** The YYYY-MM-DD day of a Date, in local time. */
export function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The HH:MM time of a Date, in local time. */
export const clockOf = (t: Date): string => `${pad(t.getHours())}:${pad(t.getMinutes())}`;

/** A day from its year, month (1 to 12) and day; days past the end of a month run into the next (day 0 is the last of the month before). */
export function dayKey(y: number, m: number, d: number): string {
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** A YYYY-MM-DD day moved by n days. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return dayKey(y, m, d + n);
}

/** Days between two YYYY-MM-DD days (b - a). */
export function daysBetween(a: string, b: string): number {
  const [y, m, d] = a.split('-').map(Number);
  const [Y, M, D] = b.split('-').map(Number);
  return Math.round((Date.UTC(Y, M - 1, D) - Date.UTC(y, m - 1, d)) / 86400000);
}

/** The weekday of a YYYY-MM-DD day, 0 = Sunday. */
export function weekdayOf(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The number of days in a month (1 to 12). */
export const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
