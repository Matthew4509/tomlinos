// The week and the day views: a column for each day with a row for each hour, the events of a day laid in their
// column from their start to their end (side by side where they overlap), and those that last all day (or a whole day
// or more) in a row across the top. Worked out here, apart from the window, so the tests can check where each goes.
import { addDays, daysBetween, weekdayOf } from '../../core/dates.ts';
import { showingStart, type CalEvent } from '../../core/ical.ts';

export type CalView = 'month' | 'week' | 'day';

/** The seven days (Monday first, as the month is drawn) of the week a day is in. */
export function weekOf(day: string): string[] {
  const monday = addDays(day, -((weekdayOf(day) + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** An event drawn in a day's column: from and to in minutes from midnight; which of `cols` side-by-side columns. */
export interface Block {
  event: CalEvent;
  from: number;
  to: number;
  col: number;
  cols: number;
}

const minutes = (time: string): number => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

/** The shortest an event is drawn (minutes), so a short one can still be seen and clicked. */
export const SHORTEST = 30;

/**
 * Where each event shown on a day goes: all day (no time, or lasting a whole day or more) across the top; the rest in
 * the day's column, from its start (midnight for one that began the day before) to its end (midnight for one that runs
 * on into the next day); one with no end time is drawn an hour long. Those that overlap share the width.
 */
export function blocksOn(shown: CalEvent[], day: string): { allDay: CalEvent[]; timed: Block[] } {
  const allDay: CalEvent[] = [];
  const timed: Block[] = [];
  for (const e of shown) {
    if (!e.start) {
      allDay.push(e);
      continue;
    }
    const startDay = showingStart(e, day) ?? day;
    const endDay = e.endDate && e.endDate > startDay ? e.endDate : startDay;
    const length = e.end ? daysBetween(startDay, endDay) * 1440 + minutes(e.end) - minutes(e.start) : 60;
    if (length >= 1440) {
      allDay.push(e);
      continue;
    }
    const from = startDay === day ? minutes(e.start) : 0;
    let to = endDay > day ? 1440 : e.end ? minutes(e.end) : Math.min(1440, from + 60);
    if (to <= from) to = Math.min(1440, from + SHORTEST);
    timed.push({ event: e, from, to, col: 0, cols: 1 });
  }
  timed.sort((a, b) => a.from - b.from || b.to - a.to || a.event.title.localeCompare(b.event.title));
  // Side by side: each overlapping run of events shares the width, each in the first column free when it starts.
  let run: Block[] = [];
  let ends: number[] = [];
  let runEnd = -1;
  const close = () => {
    for (const b of run) b.cols = ends.length;
    run = [];
    ends = [];
  };
  for (const b of timed) {
    const drawnTo = Math.max(b.to, b.from + SHORTEST);
    if (run.length && b.from >= runEnd) close();
    let col = ends.findIndex(end => end <= b.from);
    if (col < 0) {
      col = ends.length;
      ends.push(drawnTo);
    } else ends[col] = drawnTo;
    b.col = col;
    run.push(b);
    runEnd = Math.max(runEnd, drawnTo);
  }
  close();
  return { allDay, timed };
}

/** "09:00" for the hour 9: times are written on the 24-hour clock everywhere in the Calendar. */
export const hourLabel = (hour: number): string => `${String(hour).padStart(2, '0')}:00`;

/** A time slot, said in full for a screen reader: "Thursday 26 November 2026, 09:00". */
export function slotLabel(day: string, time: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${time}`;
}
