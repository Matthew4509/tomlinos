// What a change or delete of one showing of a repeating event does to the calendar's list, as other calendars do it:
// only that one (the repeat skips that day, or a changed copy of that showing takes its place), that one and the
// later ones (the repeat ends the day before, and a new repeat starts there), or all of them. Kept the standard way, so
// an exported or subscribed copy of the file says the same in another calendar program: a day skipped is an EXDATE,
// a changed showing an event with the repeat's UID and a RECURRENCE-ID naming the showing (ical.ts writes both).
import { addDays, daysBetween } from '../../core/dates.ts';
import { isOverride, showingNumber, type CalEvent } from '../../core/ical.ts';

/** Which showings a change or a delete is for. */
export type Scope = 'one' | 'later' | 'all';

/** The file UID a repeat and its changed showings share. */
const fileUid = (e: CalEvent): string => e.keep?.uid || e.uid;

/** Does `x` stand for one showing of `series` (a changed or moved one)? */
function showingOf(x: CalEvent, series: CalEvent): boolean {
  if (x === series || x.uid === series.uid || !isOverride(x)) return false;
  return (x.replaces?.uid ?? x.keep?.uid) === fileUid(series);
}

/** The day (here) of the showing a changed showing takes the place of; '' when it cannot be told. */
const replacedDay = (x: CalEvent): string => x.replaces?.day ?? x.keep?.recurs ?? '';

/** The repeat a changed showing belongs to, from the list. */
export function seriesOf(list: CalEvent[], x: CalEvent): CalEvent | undefined {
  if (!isOverride(x)) return undefined;
  const uid = x.replaces?.uid ?? x.keep?.uid;
  return list.find(s => s !== x && !isOverride(s) && fileUid(s) === uid);
}

/**
 * The list with this event deleted. A repeat goes "and all its repeats": its moved or changed showings (their own
 * events in the file, sharing its UID) go with it, so none is left behind on its own.
 */
export function withoutEvent(list: CalEvent[], e: CalEvent): CalEvent[] {
  const uid = e.keep?.uid;
  const series = e.repeat !== 'none' && !!uid && e.keep?.copy?.of === uid;
  const left = list.filter(x => x.uid !== e.uid && !(series && x.keep?.uid === uid && !!x.keep?.copy?.of.startsWith(`${uid}#`)));
  // A moved showing deleted: the series must still skip the day it was moved from, so that day is written into the
  // series as an EXDATE (the same day, written as the file wrote it), or it comes back after a save and reopen.
  const from = e.keep?.lines.find(raw => /^RECURRENCE-ID[;:]/i.test(raw));
  if (!uid || !from) return left;
  const exdate = `EXDATE${from.slice('RECURRENCE-ID'.length).replace(/;RANGE=[^;:]*/i, '')}`;
  return left.map(x => {
    const k = x.keep;
    if (!k || k.uid !== uid || k.lines.some(raw => /^RECURRENCE-ID[;:]/i.test(raw)) || k.lines.includes(exdate)) return x;
    if (!k.rule.length && !k.extra) return x;
    return { ...x, keep: { ...k, lines: [...k.lines, exdate] } };
  });
}

/** Only the showing on `day` deleted: the repeat skips that day from now on. */
export function withoutShowing(list: CalEvent[], series: CalEvent, day: string): CalEvent[] {
  return list.map(x => (x.uid === series.uid ? { ...x, exdates: [...new Set([...(x.exdates ?? []), day])] } : x));
}

/**
 * The showing on `day` and every later one deleted: the repeat ends the day before (all of it goes when that is its
 * first day), and its changed showings from that day on go with them.
 */
export function withoutLater(list: CalEvent[], series: CalEvent, day: string): CalEvent[] {
  if (day <= series.date) return withoutEvent(list, series);
  return list
    .filter(x => !(showingOf(x, series) && replacedDay(x) >= day))
    .map(x => (x.uid === series.uid ? { ...x, count: 0, until: addDays(day, -1) } : x));
}

/** The fields a showing changed on its own keeps: what the form says, as one event. */
type Shown = Pick<CalEvent, 'title' | 'date' | 'start' | 'end' | 'endDate' | 'notes' | 'where' | 'remind'>;

/**
 * Only the showing on `day` changed: an event of its own takes its place (the repeat's UID, the showing named), so the
 * repeat skips that day and the changed copy shows instead, on its own day if it was moved.
 */
export function changeShowing(list: CalEvent[], series: CalEvent, day: string, shown: Shown): CalEvent[] {
  const one: CalEvent = {
    uid: `${fileUid(series)}#${day}`, title: shown.title, date: shown.date, start: shown.start, end: shown.end, notes: shown.notes,
    where: shown.where, repeat: 'none', remind: shown.remind, replaces: { uid: fileUid(series), day },
  };
  if (shown.endDate && shown.endDate > shown.date) one.endDate = shown.endDate;
  if (series.project) one.project = series.project;
  // A showing changed again takes the place of the one changed before.
  return [...list.filter(x => !(showingOf(x, series) && replacedDay(x) === day)), one];
}

/**
 * The showing on `day` and every later one changed: the repeat ends the day before, and a new repeat starts with the
 * change made (its first day where the form put it). It keeps the old one's rule as far as it still holds (every 2
 * weeks, the second Tuesday), its other lines (alarms, guests), the days it skipped from then on, and what is left of
 * its count. `changes` holds only what the form changed; `shown` is the form as it is.
 */
export function changeLater(list: CalEvent[], series: CalEvent, day: string, changes: Partial<CalEvent>, shown: Shown, newUid: string): CalEvent[] {
  if (day <= series.date) return changeAll(list, series, day, changes, shown);
  const ended = withoutLater(list, series, day);
  const shift = changes.date !== undefined ? daysBetween(day, shown.date) : 0;
  const offset = daysBetween(series.date, day);
  const next: CalEvent = { ...series, ...changes, uid: newUid };
  delete next.of;
  next.date = changes.date !== undefined ? shown.date : day;
  if (changes.date !== undefined) {
    if (shown.endDate && shown.endDate > shown.date) next.endDate = shown.endDate;
    else delete next.endDate;
  } else if (series.endDate) next.endDate = addDays(series.endDate, offset);
  // What is left of a count, unless the form gave the repeat another end.
  if (changes.count === undefined && changes.until === undefined && series.count) next.count = Math.max(1, series.count - Math.max(0, showingNumber(series, day)));
  const skipped = [...(series.keep?.exdays ?? []), ...(series.exdates ?? [])].filter(d => d >= day).map(d => addDays(d, shift));
  if (skipped.length) next.exdates = [...new Set(skipped)];
  else delete next.exdates;
  const k = series.keep;
  if (k) {
    next.keep = {
      ...k, uid: newUid, copy: undefined, skip: [], exdays: [], extra: undefined, recurs: undefined,
      lines: k.lines.filter(raw => !/^(EXDATE|RDATE|RECURRENCE-ID)[;:]/i.test(raw)),
    };
  }
  return [...ended, next];
}

/**
 * Every showing changed. A day or time moved on the showing opened moves every showing by as much (the first one
 * included), so the repeat keeps its shape; the rest of the change is made to the repeat as it is in the file.
 */
export function changeAll(list: CalEvent[], series: CalEvent, day: string, changes: Partial<CalEvent>, shown: Shown): CalEvent[] {
  const now = list.find(x => x.uid === series.uid) ?? series;
  const offset = daysBetween(day, now.date);
  const saved: CalEvent = { ...now, ...changes };
  delete saved.of;
  if (changes.date !== undefined) {
    saved.date = addDays(shown.date, offset);
    if (shown.endDate && shown.endDate > shown.date) saved.endDate = addDays(shown.endDate, offset);
    else delete saved.endDate;
  }
  if (saved.endDate === undefined) delete saved.endDate;
  const shift = changes.date !== undefined ? daysBetween(day, shown.date) : 0;
  if (!shift) return [...list.filter(x => x.uid !== series.uid), saved];
  // Moved by days: the days it skips and its changed showings move with it, or a deleted showing comes back on its
  // old day and a changed one shows twice (the changed copy on the old day, the repeat on the new one).
  const k = now.keep;
  const skipped = [...(k?.exdays ?? []), ...(now.exdates ?? [])].map(d => addDays(d, shift));
  if (skipped.length) saved.exdates = [...new Set(skipped)];
  else delete saved.exdates;
  if (k) {
    // The file's own EXDATE lines are named again from exdates, on the new days; skip also holds the days of its
    // changed showings, which move as they do.
    saved.keep = { ...k, skip: (k.skip ?? []).map(d => addDays(d, shift)), exdays: [], lines: k.lines.filter(raw => !/^EXDATE[;:]/i.test(raw)) };
  }
  const moved = list.filter(x => x.uid !== series.uid).map(x => (showingOf(x, now) ? showingMoved(x, fileUid(now), shift) : x));
  return [...moved, saved];
}

/** A changed showing of a repeat moved by `shift` days with the repeat: the showing it stands for, and its own day. */
function showingMoved(x: CalEvent, uid: string, shift: number): CalEvent {
  const out: CalEvent = { ...x, date: addDays(x.date, shift) };
  if (x.endDate) out.endDate = addDays(x.endDate, shift);
  if (x.replaces) {
    const day = addDays(x.replaces.day, shift);
    out.replaces = { ...x.replaces, day };
    if (x.uid === `${uid}#${x.replaces.day}`) out.uid = `${uid}#${day}`;
  }
  const k = x.keep;
  if (k) {
    // A showing read from the file names its repeat's showing in its own RECURRENCE-ID line: that day moves too.
    out.keep = { ...k, recurs: k.recurs ? addDays(k.recurs, shift) : k.recurs, lines: k.lines.map(raw => (/^RECURRENCE-ID[;:]/i.test(raw) ? stampMoved(raw, shift) : raw)) };
  }
  return out;
}

/** A file line whose value is one date or date-time (YYYYMMDD, then a time or not), that date moved by `shift` days. */
function stampMoved(raw: string, shift: number): string {
  const at = raw.lastIndexOf(':');
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(raw.slice(at + 1));
  if (at < 0 || !m) return raw;
  const day = addDays(`${m[1]}-${m[2]}-${m[3]}`, shift).replace(/-/g, '');
  return raw.slice(0, at + 1) + day + raw.slice(at + 1 + 8);
}
