// What the Calendar app shares with the rest of the desktop: where its events are kept, how another app opens it on a
// day, and the words for a repeat and the reminder choices (Projects makes calendar events too). The .ics reading,
// writing and repeat rules stay in core/ical.ts; this is only the Calendar's own naming and wording, kept apart from
// the window so the shell's reminders carry it without loading the Calendar.
import { dayLabel, everyOf, isDate, weekdaysOf, type CalEvent, type Repeat } from '../core/ical.ts';

/** Where the Calendar keeps its events (read by the Calendar and by the reminders). */
export const CALENDAR_PATH = '/Documents/Calendar.ics';

/** What another app passes to open the Calendar on a day (a file path starts with /, so the two never meet). */
export const dayArg = (day: string): string => `day:${day}`;

/** The day such an opening asks for; null for a file path, nothing, or a day that does not exist. */
export function dayOfArg(arg: string | undefined): string | null {
  const m = /^day:(\d{4}-\d{2}-\d{2})$/.exec(arg ?? '');
  return m && isDate(m[1]) ? m[1] : null;
}

const EVERY: Record<Exclude<Repeat, 'none'>, [string, string, string]> = {
  daily: ['Every day', 'day', 'days'],
  weekly: ['Every week', 'week', 'weeks'],
  monthly: ['Every month', 'month', 'months'],
  yearly: ['Every year', 'year', 'years'],
};

/** A weekday's short name (0 = Sunday) in the person's language: 5 January 2025 was a Sunday. */
export const weekdayName = (day: number, style: 'short' | 'long' = 'short'): string => new Date(2025, 0, 5 + day).toLocaleDateString(undefined, { weekday: style });

/**
 * "Every day", "Every day, for 3 days", "Every week, until Sat 17 Oct 2026", "Every 2 weeks on Mon, Thu, 6 times";
 * '' for none.
 */
export function repeatLabel(e: Pick<CalEvent, 'repeat' | 'count' | 'until' | 'every' | 'weekdays'>): string {
  if (e.repeat === 'none') return '';
  const [plain, one, many] = EVERY[e.repeat];
  const n = everyOf(e);
  const days = weekdaysOf(e);
  // Monday first, as the month is drawn.
  const named = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => weekdayName(d));
  const every = `${n > 1 ? `Every ${n} ${many}` : plain}${named.length ? ` on ${named.join(', ')}` : ''}`;
  const custom = n > 1 || named.length > 0;
  if (e.count) return custom ? `${every}, ${e.count} ${e.count === 1 ? 'time' : 'times'}` : `${every}, for ${e.count} ${e.count === 1 ? one : many}`;
  if (e.until && isDate(e.until)) return `${every}, until ${dayLabel(e.until, true)}`;
  return every;
}

/**
 * What a repeat leaves out, said under the repeat choice: a monthly event on the 29th, 30th or 31st does not show in
 * months without that day, and a yearly one on 29 February shows only in leap years (as the calendar standard has it,
 * and as other calendar programs read the file). Empty when nothing is left out.
 */
export function repeatSkipHint(repeat: Repeat, date: string): string {
  if (!isDate(date)) return '';
  const [, m, d] = date.split('-').map(Number);
  if (repeat === 'monthly' && d >= 29) return `Months with no ${d}${d === 31 ? 'st' : 'th'} are skipped.`;
  if (repeat === 'yearly' && m === 2 && d === 29) return 'Years with no 29 February are skipped.';
  return '';
}

/** The reminder choices offered wherever an event is made (minutes before the start; -1 none). */
export const REMIND_CHOICES: Array<[number, string]> = [[-1, 'No reminder'], [0, 'At the start'], [5, '5 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [1440, '1 day before']];
