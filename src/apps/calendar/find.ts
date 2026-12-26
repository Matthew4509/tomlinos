// Finding events by what they say: their name, place and notes, in every month. Each event found is listed once, on
// the day to open it at: a repeat on its next showing from today (or its first, when all are past). Those still to
// come are listed first, soonest first; then the earlier ones, latest first.
import { nextShowing, occursOn, type CalEvent } from '../../core/ical.ts';

export interface Found {
  event: CalEvent;
  /** The day to open it at (YYYY-MM-DD). */
  day: string;
  /** Today or later (a repeat with a showing still to come, or an event not over yet). */
  upcoming: boolean;
}

/** The words looked for: what was typed, in lower case, split at spaces. */
const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Does the event say every one of these words, in its name, place or notes (any case, any order)? */
export function eventSays(e: Pick<CalEvent, 'title' | 'where' | 'notes'>, words: string[]): boolean {
  const text = `${e.title}\n${e.where ?? ''}\n${e.notes ?? ''}`.toLowerCase();
  return words.every(w => text.includes(w));
}

/** The events that say what was typed, in the order to list them; at most `max`, with how many more there are. */
export function findEvents(events: CalEvent[], query: string, today: string, max = 100): { found: Found[]; more: number } {
  const words = wordsOf(query);
  if (!words.length) return { found: [], more: 0 };
  const found: Found[] = [];
  for (const e of events) {
    if (e.cancelled || !eventSays(e, words)) continue;
    const repeats = e.repeat !== 'none' || !!e.keep?.rule.length || !!e.keep?.extra?.length;
    if (repeats) {
      const next = nextShowing(e, today, 400);
      if (next) found.push({ event: e, day: next, upcoming: true });
      // All its showings are past (or so far ahead): its first day, if it shows then.
      else if (occursOn(e, e.date)) found.push({ event: e, day: e.date, upcoming: e.date >= today });
    } else if (occursOn(e, e.date)) {
      found.push({ event: e, day: e.date, upcoming: (e.endDate ?? e.date) >= today });
    }
  }
  found.sort((a, b) => (a.upcoming !== b.upcoming ? (a.upcoming ? -1 : 1) : a.upcoming ? a.day.localeCompare(b.day) : b.day.localeCompare(a.day))
    || (a.event.start || '').localeCompare(b.event.start || '') || a.event.title.localeCompare(b.event.title));
  return { found: found.slice(0, max), more: Math.max(0, found.length - max) };
}
