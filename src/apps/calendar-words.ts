// What the Calendar app shares with the rest of the desktop: where its events are kept, how another app opens it on a
// day, and the words for a repeat and the reminder choices (Projects makes calendar events too). The .ics reading,
// writing and repeat rules stay in core/ical.ts; this is only the Calendar's own naming and wording, kept apart from
// the window so the shell's reminders carry it without loading the Calendar.
import { dayLabel, isDate, type CalEvent, type Repeat } from '../core/ical.ts';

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

/** "Every day", "Every day, for 3 days", "Every week, until Sat 17 Oct 2026"; '' for none. */
export function repeatLabel(e: Pick<CalEvent, 'repeat' | 'count' | 'until'>): string {
  if (e.repeat === 'none') return '';
  const [every, one, many] = EVERY[e.repeat];
  if (e.count) return `${every}, for ${e.count} ${e.count === 1 ? one : many}`;
  if (e.until && isDate(e.until)) return `${every}, until ${dayLabel(e.until, true)}`;
  return every;
}

/** The reminder choices offered wherever an event is made (minutes before the start; -1 none). */
export const REMIND_CHOICES: Array<[number, string]> = [[-1, 'No reminder'], [0, 'At the start'], [5, '5 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [1440, '1 day before']];
