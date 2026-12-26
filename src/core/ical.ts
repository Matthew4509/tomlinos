// Calendar events read from and written to an .ics file, so the calendar can be downloaded into (or copied from)
// any other calendar program. A time set here is written in this computer's time zone (named, with the zone described
// in the file), or in UTC, so it keeps its moment on another device or after this one's zone changes; an all-day event
// is a date. A time the file gives in UTC or in a named time zone is shown as this computer's local time; a "floating"
// time (no zone, as older files and this calendar's own older saves have) means that clock time wherever the person is. What a file from
// elsewhere holds that this calendar does not edit (places, alarms, guests, a repeat rule richer than ours) is kept
// and written back as it was.
import { addDays, clockOf, dateKey, daysBetween, daysIn, weekdayOf } from './dates.ts';
import { copiesInOrder, escapeValue, foldLine, idFromText, readLines, type ContentLine, type Copy, unescapeValue, uniqueIds, writeLine } from './lines.ts';

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface CalEvent {
  uid: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, or '' for an all-day event. */
  start: string;
  end: string;
  /** The day it ends (YYYY-MM-DD) when that is later than `date`: past midnight, or over several days. Otherwise absent. */
  endDate?: string;
  notes: string;
  repeat: Repeat;
  /** Repeats this many showings in all, the first included ("run for 3 days"); 0 or absent: no limit. */
  count?: number;
  /** The last day (YYYY-MM-DD) a repeat may show on ("stop repeating"); '' or absent: no end. */
  until?: string;
  /** A repeat every this many days, weeks, months or years (the file's INTERVAL); 1 or absent: every one. */
  every?: number;
  /** A weekly repeat on these weekdays (0 = Sunday), in order; absent: on the first day's own weekday. */
  weekdays?: number[];
  /** Days (YYYY-MM-DD, here) this repeat no longer shows on, skipped here since the file was read: written as EXDATE. */
  exdates?: string[];
  /** A showing of a repeat changed on its own here: the repeat's file UID and the day (here) of the showing it takes
   *  the place of. Written as an event of that UID with a RECURRENCE-ID, as the standard has it. */
  replaces?: { uid: string; day: string };
  /** Where it is (the file's LOCATION). */
  where?: string;
  /** The My Projects project it belongs to (its uid), if any. */
  project?: string;
  /** The file says this event is cancelled (STATUS:CANCELLED): kept and written back, but never shown or booked. */
  cancelled?: boolean;
  /** Minutes before the start to show a reminder; -1 for none. All-day events count back from 09:00 on the day. */
  remind: number;
  /** What the file held for this event beyond the fields above (absent for an event made here). */
  keep?: EventKeep;
  /** On a showing moved to this computer's clock for a day (a repeat written in another zone): the event it is a showing of. */
  of?: CalEvent;
}

interface EventKeep {
  /** The file's own UID ('' when it gave none). */
  uid: string;
  /** Properties and inner parts (alarms) this calendar does not edit, as they were. */
  lines: string[];
  /** The file's own time lines (DTSTART, DTEND, DURATION), repeat lines and place lines, written back while unchanged here. */
  time: string[];
  rule: string[];
  place: string[];
  was: { date: string; start: string; end: string; endDate: string; repeat: Repeat; count: number; until: string; where: string; every?: number; weekdays?: string };
  /** Everything in the file outside its events (time zones, the calendar's name), shared by all its events. */
  calendar: string[];
  /** The file's repeat rule beyond its kind: every how many (INTERVAL), on which weekdays (BYDAY, 0 = Sunday), the
   *  week's first day (WKST). Used while the event keeps that rule. */
  shape?: { every: number; days: number[]; weekStart: number; month?: MonthRule };
  /** Extra days the file gives the event besides its rule (RDATE, as Apple and Outlook write them). */
  extra?: string[];
  /** Days a repeat skips (EXDATE: a showing cancelled in the other calendar; or one moved, which has its own event). */
  skip?: string[];
  /** The days of `skip` the file's own EXDATE lines give (not those of a moved showing). */
  exdays?: string[];
  /** On a moved or changed showing (it has a RECURRENCE-ID): the day here of the showing it takes the place of. */
  recurs?: string;
  /** Which copy this is, when the file gives several events the same UID. */
  copy?: Copy;
  /** A repeating event's start as the file wrote it, in its own zone (UTC counts as one): each showing is placed from
   *  this, so a daylight-saving change there or here moves the time shown on the days after it. */
  zone?: StampZone;
  /** The moment (ms since 1970) the file's UNTIL names, when it gives a time: a showing that starts after it does not show. */
  untilAt?: number;
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/**
 * Which days of a month a monthly or yearly rule picks (Google and Outlook write these): the months it is in (empty:
 * every month), month days (-1 the last), weekdays with their place in the month (0: every one of them; 2: the second;
 * -1: the last), and which of the days so picked are kept (BYSETPOS: -1 the last of them).
 */
export interface MonthRule {
  months: number[];
  monthDays: number[];
  weekdays: Array<[number, number]>;
  setPos: number[];
}

/**
 * What a repeat rule shows here: its kind and shape, or 'none' (its first day only) for a rule this calendar cannot
 * show on the right days (by week number or day of the year, say), so it never shows on wrong ones.
 */
function ruleOf(rule: string, date: string): { repeat: Repeat; shape?: EventKeep['shape'] } {
  const repeat = repeatOf(rule);
  if (repeat === 'none') return { repeat };
  const part = (name: string) => new RegExp(`(?:^|;)${name}=([^;]*)`, 'i').exec(rule)?.[1]?.toUpperCase();
  if (['BYYEARDAY', 'BYWEEKNO', 'BYHOUR', 'BYMINUTE', 'BYSECOND'].some(p => part(p) !== undefined)) return { repeat: 'none' };
  const intervalText = part('INTERVAL');
  const every = intervalText === undefined ? 1 : Number(intervalText);
  if (!Number.isInteger(every) || every < 1 || every > 1000) return { repeat: 'none' };
  const [, m, d] = date.split('-').map(Number);
  const weekStartAt = WEEKDAYS.indexOf(part('WKST') ?? 'MO');
  const weekStart = weekStartAt < 0 ? 1 : weekStartAt;
  const byMonthDay = part('BYMONTHDAY');
  const byMonth = part('BYMONTH');
  const byDay = part('BYDAY');
  const bySetPos = part('BYSETPOS');
  if (repeat === 'monthly' || repeat === 'yearly') {
    // The plain rule (the start's own day each month, or its own day and month each year) is counted the simple way.
    const plainDay = byMonthDay === undefined || byMonthDay === String(d);
    const plainMonth = byMonth === undefined || (repeat === 'yearly' && byMonth === String(m));
    if (byDay === undefined && bySetPos === undefined && plainDay && plainMonth) return { repeat, shape: { every, days: [], weekStart } };
    const numbers = (text: string | undefined, low: number, high: number): number[] | null => {
      if (text === undefined) return [];
      const out = text.split(',').map(t => Number(t.trim()));
      return out.every(n => Number.isInteger(n) && n !== 0 && n >= low && n <= high) ? out : null;
    };
    const months = numbers(byMonth, 1, 12);
    const monthDays = numbers(byMonthDay, -31, 31);
    const setPos = numbers(bySetPos, -366, 366);
    const weekdays: Array<[number, number]> = [];
    for (const code of byDay === undefined ? [] : byDay.split(',')) {
      const w = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(code.trim());
      const n = w?.[1] ? Number(w[1]) : 0;
      if (!w || n < -5 || n > 5) return { repeat: 'none' };
      weekdays.push([n, WEEKDAYS.indexOf(w[2])]);
    }
    if (!months || !monthDays || !setPos) return { repeat: 'none' };
    // A yearly rule picks days within the months it names (or the start's own month); weekdays or month days counted
    // through the whole year are not shown here.
    if (repeat === 'yearly' && !months.length) {
      if (weekdays.length || monthDays.length > 1 || (monthDays.length === 1 && monthDays[0] !== d)) return { repeat: 'none' };
      months.push(m);
    }
    // With neither weekdays nor month days, a rule picks the start's own day in each month it is in.
    if (!weekdays.length && !monthDays.length) monthDays.push(d);
    return { repeat, shape: { every, days: [], weekStart, month: { months, monthDays, weekdays, setPos } } };
  }
  if (bySetPos !== undefined || byMonthDay !== undefined || byMonth !== undefined) return { repeat: 'none' };
  let days: number[] = [];
  if (byDay !== undefined) {
    days = byDay.split(',').map(code => WEEKDAYS.indexOf(code.trim()));
    // A numbered weekday (2TU) on a daily or weekly rule, or weekdays every other day: not shown here.
    if (days.some(n => n < 0) || (repeat === 'daily' && every > 1)) return { repeat: 'none' };
    days = [...new Set(days)].sort((a, b) => a - b);
  }
  return { repeat, shape: { every, days, weekStart } };
}

/** The days (1-31) of a month a monthly or yearly rule picks, in order; worked out once for each month. */
const PICKED = new WeakMap<MonthRule, Map<number, number[]>>();
function pickedDays(rule: MonthRule, y: number, m: number): number[] {
  let byMonth = PICKED.get(rule);
  if (!byMonth) PICKED.set(rule, (byMonth = new Map()));
  const key = y * 12 + m;
  const known = byMonth.get(key);
  if (known) return known;
  let out: number[] = [];
  if (!rule.months.length || rule.months.includes(m)) {
    const length = daysIn(y, m);
    const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    for (let day = 1; day <= length; day++) {
      if (rule.monthDays.length && !rule.monthDays.some(n => (n > 0 ? n : length + 1 + n) === day)) continue;
      if (rule.weekdays.length) {
        const weekday = (firstWeekday + day - 1) % 7;
        const nth = Math.floor((day - 1) / 7) + 1;
        const fromEnd = -(Math.floor((length - day) / 7) + 1);
        if (!rule.weekdays.some(([n, w]) => w === weekday && (n === 0 || n === nth || n === fromEnd))) continue;
      }
      out.push(day);
    }
    if (rule.setPos.length) {
      const all = out;
      out = [...new Set(rule.setPos.map(p => all[p > 0 ? p - 1 : all.length + p]).filter((n): n is number => n !== undefined))].sort((a, b) => a - b);
    }
  }
  if (byMonth.size > 2000) byMonth.clear();
  byMonth.set(key, out);
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
export const isTime = (value: string): boolean => TIME.test(value);

// The day helpers live in dates.ts; dateKey and addDays are offered from here as well, as before.
export { addDays, dateKey };

/** The time zone names Outlook writes (Windows' own, which browsers do not know), with the world name for each. */
const WINDOWS_ZONES: Record<string, string> = {
  'Dateline Standard Time': 'Etc/GMT+12', 'UTC-11': 'Etc/GMT+11', 'Hawaiian Standard Time': 'Pacific/Honolulu', 'Alaskan Standard Time': 'America/Anchorage',
  'Pacific Standard Time': 'America/Los_Angeles', 'US Mountain Standard Time': 'America/Phoenix', 'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago', 'Central America Standard Time': 'America/Guatemala', 'Canada Central Standard Time': 'America/Regina',
  'Central Standard Time (Mexico)': 'America/Mexico_City', 'Eastern Standard Time': 'America/New_York', 'US Eastern Standard Time': 'America/Indiana/Indianapolis',
  'SA Pacific Standard Time': 'America/Bogota', 'Atlantic Standard Time': 'America/Halifax', 'Venezuela Standard Time': 'America/Caracas',
  'SA Western Standard Time': 'America/La_Paz', 'Pacific SA Standard Time': 'America/Santiago', 'Newfoundland Standard Time': 'America/St_Johns',
  'E. South America Standard Time': 'America/Sao_Paulo', 'Argentina Standard Time': 'America/Argentina/Buenos_Aires', 'SA Eastern Standard Time': 'America/Cayenne',
  'Azores Standard Time': 'Atlantic/Azores', UTC: 'Etc/UTC', 'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'Morocco Standard Time': 'Africa/Casablanca', 'W. Europe Standard Time': 'Europe/Berlin', 'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris', 'Central European Standard Time': 'Europe/Warsaw', 'W. Central Africa Standard Time': 'Africa/Lagos',
  'GTB Standard Time': 'Europe/Bucharest', 'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kiev', 'Egypt Standard Time': 'Africa/Cairo',
  'South Africa Standard Time': 'Africa/Johannesburg', 'Israel Standard Time': 'Asia/Jerusalem', 'Turkey Standard Time': 'Europe/Istanbul',
  'Arab Standard Time': 'Asia/Riyadh', 'Arabic Standard Time': 'Asia/Baghdad', 'E. Africa Standard Time': 'Africa/Nairobi', 'Russian Standard Time': 'Europe/Moscow',
  'Iran Standard Time': 'Asia/Tehran', 'Arabian Standard Time': 'Asia/Dubai', 'Afghanistan Standard Time': 'Asia/Kabul', 'Pakistan Standard Time': 'Asia/Karachi',
  'West Asia Standard Time': 'Asia/Tashkent', 'India Standard Time': 'Asia/Kolkata', 'Sri Lanka Standard Time': 'Asia/Colombo', 'Nepal Standard Time': 'Asia/Kathmandu',
  'Central Asia Standard Time': 'Asia/Almaty', 'Bangladesh Standard Time': 'Asia/Dhaka', 'Myanmar Standard Time': 'Asia/Yangon', 'SE Asia Standard Time': 'Asia/Bangkok',
  'China Standard Time': 'Asia/Shanghai', 'Singapore Standard Time': 'Asia/Singapore', 'W. Australia Standard Time': 'Australia/Perth', 'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul', 'AUS Central Standard Time': 'Australia/Darwin', 'Cen. Australia Standard Time': 'Australia/Adelaide',
  'E. Australia Standard Time': 'Australia/Brisbane', 'AUS Eastern Standard Time': 'Australia/Sydney', 'West Pacific Standard Time': 'Pacific/Port_Moresby',
  'Tasmania Standard Time': 'Australia/Hobart', 'New Zealand Standard Time': 'Pacific/Auckland', 'Fiji Standard Time': 'Pacific/Fiji', 'Tonga Standard Time': 'Pacific/Tongatapu',
};

/** One clock reader per zone: a repeat is placed in its own zone for every day shown, and making one is slow. */
const ZONE_CLOCKS = new Map<string, Intl.DateTimeFormat>();

/**
 * One part of a time zone a file describes itself (a VTIMEZONE's STANDARD or DAYLIGHT, as Outlook writes for a
 * "Customized Time Zone"): the offset from UTC it brings in (minutes), and when it starts: its DTSTART, each year again
 * when a yearly rule says so (in a month, on a numbered weekday such as the first Sunday, or on a day of the month).
 */
interface ZonePart { to: number; at: number[]; yearly: boolean; month: number; nth: number; weekday: number; monthDay: number; until: number }
/** A file's own time zone, its parts in any order. */
export type ZoneRules = ZonePart[];

/** "+1100", "-0530" (or with seconds) as minutes; null when it is not one. */
function offsetMinutes(value: string): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!m || Number(m[3]) > 59) return null;
  const n = Number(m[2]) * 60 + Number(m[3]);
  return n > 18 * 60 ? null : m[1] === '-' ? -n : n;
}

/** A VTIMEZONE's lines (as zoneBlocks gives them) read as its parts; null when no part can be read. */
function readZoneRules(lines: string[]): ZoneRules | null {
  const parts: ZoneRules = [];
  let cur: { to: number | null; at: number[] | null; rule: string } | null = null;
  for (const line of readLines(lines.join('\r\n'))) {
    const kind = line.value.trim().toUpperCase();
    if ((line.name === 'BEGIN' || line.name === 'END') && (kind === 'STANDARD' || kind === 'DAYLIGHT')) {
      if (line.name === 'END' && cur && cur.to !== null && cur.at) {
        const at = cur.at;
        const part: ZonePart = { to: cur.to, at, yearly: false, month: at[1], nth: 0, weekday: 0, monthDay: at[2], until: Infinity };
        const rule = cur.rule.toUpperCase();
        const get = (name: string) => new RegExp(`(?:^|;)${name}=([^;]*)`).exec(rule)?.[1];
        if (get('FREQ') === 'YEARLY' && (get('INTERVAL') ?? '1') === '1') {
          const month = get('BYMONTH') ?? String(at[1]);
          const byDay = get('BYDAY');
          const day = byDay === undefined ? null : /^([+-]?[1-5])(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay);
          const monthDay = get('BYMONTHDAY');
          const until = get('UNTIL');
          const u = until ? /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(until) : null;
          if (/^([1-9]|1[0-2])$/.test(month) && (byDay === undefined || day) && (monthDay === undefined || /^([1-9]|[12]\d|3[01])$/.test(monthDay))) {
            Object.assign(part, { yearly: true, month: Number(month), nth: day ? Number(day[1]) : 0, weekday: day ? WEEKDAYS.indexOf(day[2]) : 0, monthDay: monthDay ? Number(monthDay) : day ? 0 : at[2] });
            if (u) part.until = Date.UTC(Number(u[1]), Number(u[2]) - 1, Number(u[3]), Number(u[4] ?? 23), Number(u[5] ?? 59));
          }
        }
        parts.push(part);
      }
      cur = line.name === 'BEGIN' ? { to: null, at: null, rule: '' } : null;
    } else if (cur) {
      if (line.name === 'TZOFFSETTO') cur.to = offsetMinutes(line.value);
      else if (line.name === 'RRULE' && !cur.rule) cur.rule = line.value;
      else if (line.name === 'DTSTART') {
        const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(line.value.trim());
        if (m) cur.at = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)];
      }
    }
  }
  return parts.length ? parts : null;
}

/** When a zone's part starts in year y, as a wall-clock time counted like UTC; null when it does not start that year. */
function partStarts(p: ZonePart, y: number): number | null {
  const [y0, , , h, mi] = p.at;
  if (!p.yearly) return y === y0 ? Date.UTC(y0, p.at[1] - 1, p.at[2], h, mi) : null;
  if (y < y0) return null;
  const days = new Date(Date.UTC(y, p.month, 0)).getUTCDate();
  let day = p.monthDay;
  if (p.nth > 0) day = 1 + ((p.weekday - new Date(Date.UTC(y, p.month - 1, 1)).getUTCDay() + 7) % 7) + (p.nth - 1) * 7;
  else if (p.nth < 0) day = days - ((new Date(Date.UTC(y, p.month - 1, days)).getUTCDay() - p.weekday + 7) % 7) + (p.nth + 1) * 7;
  if (day < 1 || day > days) return null;
  const t = Date.UTC(y, p.month - 1, day, h, mi);
  return t > p.until ? null : t;
}

/** The moment a wall-clock time stands for in a zone the file describes itself: the offset of the part that started
 *  last. As RFC 5545 says, a time in the hour a clock change skips is read with the offset before the change (so 02:30
 *  on the night clocks go forward is 03:30), and a time that happens twice is the first of the two. */
function rulesToUtc(y: number, mo: number, d: number, h: number, mi: number, rules: ZoneRules): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const starts: Array<[number, number]> = [];
  for (const p of rules) {
    const ts = p.yearly ? [partStarts(p, y), partStarts(p, y - 1), partStarts(p, y - 2)] : [Date.UTC(p.at[0], p.at[1] - 1, p.at[2], p.at[3], p.at[4])];
    for (const t of ts) if (t !== null) starts.push([t, p.to]);
  }
  starts.sort((a, b) => a[0] - b[0]);
  // Before any part starts: the earliest part's offset.
  const first = [...rules].sort((a, b) => Date.UTC(a.at[0], a.at[1] - 1, a.at[2]) - Date.UTC(b.at[0], b.at[1] - 1, b.at[2]))[0].to;
  let i = -1;
  while (i + 1 < starts.length && starts[i + 1][0] <= wall) i++;
  if (i < 0) return wall - first * 60000;
  const [at, offset] = starts[i];
  const before = i > 0 ? starts[i - 1][1] : first;
  // A part starts at its wall time on the old clock. Clocks going forward skip the times from there to the end of the
  // gap: those are read with the old offset, which moves them forward by the gap. Clocks going back repeat the times
  // just before the start, and those already take the old offset: the first time round.
  if (offset > before && wall < at + (offset - before) * 60000) return wall - before * 60000;
  return wall - offset * 60000;
}

/** Zone names this browser was asked about, and whether it knows each. */
const KNOWN_ZONES = new Map<string, boolean>();
function knownZone(zone: string): boolean {
  let known = KNOWN_ZONES.get(zone);
  if (known === undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: Object.hasOwn(WINDOWS_ZONES, zone) ? WINDOWS_ZONES[zone] : zone });
      known = true;
    } catch {
      known = false;
    }
    if (KNOWN_ZONES.size < 200) KNOWN_ZONES.set(zone, known);
  }
  return known;
}

/** The moment (ms since 1970) a wall-clock time in a named zone stands for, or null for a zone this browser does not
 *  know. A zone the browser does not know but the file describes itself (`rules`) is worked out from that. */
function zoneToUtc(y: number, mo: number, d: number, h: number, mi: number, zone: string, rules?: ZoneRules): number | null {
  if (rules && !knownZone(zone)) return rulesToUtc(y, mo, d, h, mi, rules);
  try {
    // An own-property check: a file's zone name must not reach Object's built-ins ("constructor") through this table.
    const timeZone = Object.hasOwn(WINDOWS_ZONES, zone) ? WINDOWS_ZONES[zone] : zone;
    let f = ZONE_CLOCKS.get(timeZone);
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      if (ZONE_CLOCKS.size < 100) ZONE_CLOCKS.set(timeZone, f);
    }
    const clock = f;
    /** The zone's offset from UTC at a moment, in ms. */
    const offsetAt = (t: number) => {
      const p = Object.fromEntries(clock.formatToParts(t).map(x => [x.type, x.value]));
      return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - t;
    };
    // The time is read with the zone's offset a day before and a day after, and kept where the zone shows it so. As
    // RFC 5545 says, a time shown twice (clocks going back) is the first, earlier one, and a time never shown (the
    // hour clocks going forward skip) is read with the offset before the change, which moves it forward by the gap:
    // 02:30 on that night is 03:30.
    const want = Date.UTC(y, mo - 1, d, h, mi);
    const before = offsetAt(want - 86400000);
    const after = offsetAt(want + 86400000);
    const fits = [want - before, want - after].filter(t => t + offsetAt(t) === want);
    return fits.length ? Math.min(...fits) : want - before;
  } catch {
    return null;
  }
}

type StampZone = { name: string; date: string; time: string; rules?: ZoneRules };

/** A date or time from a file. `zones` gives the time zones the file describes itself, by TZID. `lost` is set when the
 *  time names a zone that neither this browser nor the file describes, so it is taken as this computer's time. */
function parseStamp(line: ContentLine, zones?: (id: string) => ZoneRules | undefined): { date: string; time: string; zone?: StampZone; lost?: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z?))?$/.exec(line.value.trim());
  if (!m) return null;
  let [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let time = '';
  let zone: StampZone | undefined;
  let lost = false;
  if (m[4] !== undefined) {
    let [h, mi] = [Number(m[4]), Number(m[5])];
    // UTC ("Z", as Google and Outlook write) or a named zone: shown as the local time it is here.
    const tzid = m[6] === 'Z' ? '' : line.params.TZID ?? '';
    const rules = tzid && zones && !knownZone(tzid) ? zones(tzid) : undefined;
    const at = m[6] === 'Z' ? Date.UTC(y, mo - 1, d, h, mi) : tzid ? zoneToUtc(y, mo, d, h, mi, tzid, rules) : null;
    if (at !== null && Number.isFinite(at)) {
      zone = { name: m[6] === 'Z' ? 'UTC' : tzid, date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
      if (rules) zone.rules = rules;
      const t = new Date(at);
      [y, mo, d, h, mi] = [t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes()];
    } else if (tzid) lost = true;
    time = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    if (!isTime(time)) return null;
  }
  const date = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isDate(date)) return null;
  return zone ? { date, time, zone } : lost ? { date, time, lost } : { date, time };
}

const stamp = (date: string, time: string) => date.replace(/-/g, '') + (time ? `T${time.replace(':', '')}00` : '');

/** How this calendar writes a time it sets itself: in this computer's zone by its world name (with a VTIMEZONE that
 *  describes it, as the standard asks), or in UTC when the zone has no name, is UTC itself, or cannot be described. */
type HereZone = { id: string; lines: string[] } | null;

/** "+0100" for 60 minutes. */
const offsetText = (n: number) => `${n < 0 ? '-' : '+'}${String(Math.floor(Math.abs(n) / 60)).padStart(2, '0')}${String(Math.abs(n) % 60).padStart(2, '0')}`;

/** A zone's offset from UTC (minutes) at a moment. */
function offsetAt(f: Intl.DateTimeFormat, at: number): number {
  const p = Object.fromEntries(f.formatToParts(at).map(x => [x.type, x.value]));
  const shown = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute));
  return Math.round((shown - Math.floor(at / 60000) * 60000) / 60000);
}

/**
 * This computer's zone as a VTIMEZONE, from the changes of clock this browser knows for the given year: none (one
 * offset all year), or two that come back each year on a numbered weekday of a month (as most zones keep them). A zone
 * with another pattern is null, and times are then written in UTC; so is UTC itself.
 */
function hereZone(year: number): HereZone {
  let id = '';
  try {
    id = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return null;
  }
  // A world name has only letters, digits, /, _, + and -: nothing a file line would need quoting for.
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(id) || !knownZone(id)) return null;
  const f = new Intl.DateTimeFormat('en-US', { timeZone: id, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const changes: Array<{ at: number; from: number; to: number }> = [];
  let prev = offsetAt(f, Date.UTC(year, 0, 1));
  for (let day = 1; day <= 366 && changes.length < 3; day++) {
    const t = Date.UTC(year, 0, 1 + day);
    const now = offsetAt(f, t);
    if (now === prev) continue;
    // The minute the clock changed, between the two days.
    let [lo, hi] = [Date.UTC(year, 0, day), t];
    while (hi - lo > 60000) {
      const mid = lo + Math.floor((hi - lo) / 120000) * 60000;
      if (offsetAt(f, mid) === prev) lo = mid;
      else hi = mid;
    }
    changes.push({ at: hi, from: prev, to: now });
    prev = now;
  }
  if (!changes.length) {
    if (prev === 0) return null;
    return { id, lines: ['BEGIN:VTIMEZONE', `TZID:${id}`, 'BEGIN:STANDARD', `TZOFFSETFROM:${offsetText(prev)}`, `TZOFFSETTO:${offsetText(prev)}`, 'DTSTART:19700101T000000', 'END:STANDARD', 'END:VTIMEZONE'] };
  }
  if (changes.length !== 2) return null;
  const lines = ['BEGIN:VTIMEZONE', `TZID:${id}`];
  const daylight = Math.max(changes[0].to, changes[1].to);
  for (const c of changes) {
    // The wall-clock time it changed at, on the clock before the change, as a yearly rule on a numbered weekday.
    const wall = new Date(c.at + c.from * 60000);
    const [mo, d, weekday] = [wall.getUTCMonth() + 1, wall.getUTCDate(), wall.getUTCDay()];
    const nth = d + 7 > daysIn(year, mo) ? -1 : Math.ceil(d / 7);
    const rule: ZonePart = { to: c.to, at: [1970, mo, 1, wall.getUTCHours(), wall.getUTCMinutes()], yearly: true, month: mo, nth, weekday, monthDay: 0, until: Infinity };
    const first = new Date(partStarts(rule, 1970) ?? Date.UTC(1970, mo - 1, 1));
    const kind = c.to === daylight ? 'DAYLIGHT' : 'STANDARD';
    lines.push(`BEGIN:${kind}`, `TZOFFSETFROM:${offsetText(c.from)}`, `TZOFFSETTO:${offsetText(c.to)}`,
      `DTSTART:${first.toISOString().slice(0, 19).replace(/[-:]/g, '')}`, `RRULE:FREQ=YEARLY;BYMONTH=${mo};BYDAY=${nth}${WEEKDAYS[weekday]}`, `END:${kind}`);
  }
  lines.push('END:VTIMEZONE');
  return { id, lines };
}

/** A time this calendar sets itself (a local date and HH:MM), as a file line: in this computer's zone, or in UTC. */
function zonedLine(name: string, date: string, time: string, here: HereZone): string {
  if (here) return `${name};TZID=${here.id}:${stamp(date, time)}`;
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return `${name}:${new Date(y, m - 1, d, h, mi).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

/** A kept EXDATE or RDATE line with floating times (as the file wrote them beside a floating start), written in the zone
 *  the event's start is now written in, so the skipped or added days still meet its showings. */
function zonedDays(raw: string, here: HereZone): string {
  const m = /^(EXDATE|RDATE)((?:;[^:]*)?):(.*)$/i.exec(raw);
  if (!m || /TZID=|VALUE=(DATE|PERIOD)\b/i.test(m[2])) return raw;
  const values = m[3].split(',');
  if (!values.every(v => /^\d{8}T\d{6}$/.test(v.trim()))) return raw;
  if (here) return `${m[1]}${m[2]};TZID=${here.id}:${m[3]}`;
  const utc = values.map(v => {
    const s = v.trim();
    const t = new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)), Number(s.slice(9, 11)), Number(s.slice(11, 13)), Number(s.slice(13, 15)));
    return `${t.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  });
  return `${m[1]}${m[2]}:${utc.join(',')}`;
}

/**
 * An event's end from what its file says (a DTEND, or a DURATION: how long, as P2D or PT3H), as a time and the day it
 * falls on when later than the start's. A file's all-day end is the day after the last, so one day back here.
 */
function endOf(date: string, start: string, end: { date: string; time: string } | undefined, duration: string): { end: string; endDate?: string } {
  let time = '';
  let day = '';
  if (end) {
    time = start ? end.time : '';
    day = end.time && start ? end.date : addDays(end.date, -1);
  } else {
    const m = /^\+?P(?:(\d{1,5})W)?(?:(\d{1,6})D)?(?:T(?:(\d{1,7})H)?(?:(\d{1,9})M)?(?:\d+S)?)?$/.exec(duration.trim());
    const minutes = m ? (Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0)) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0;
    if (minutes <= 0) return { end: '' };
    const [y, mo, d] = date.split('-').map(Number);
    if (start) {
      const [h, mi] = start.split(':').map(Number);
      const t = new Date(y, mo - 1, d, h, mi + minutes);
      [time, day] = [clockOf(t), dateKey(t)];
    } else day = dateKey(new Date(y, mo - 1, d + Math.ceil(minutes / 1440) - 1));
  }
  return day > date && isDate(day) ? { end: time, endDate: day } : { end: isDate(day) ? time : '' };
}

/** The repeat a rule maps to here; a rule this calendar cannot show (hourly, say) still shows its first day. */
function repeatOf(rule: string): Repeat {
  const f = /(?:^|;)FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/i.exec(rule);
  return f ? (f[1].toLowerCase() as Repeat) : 'none';
}

/** A rule's COUNT (0 when none), UNTIL as a local day ('' when none) and, when UNTIL gives a time, the moment it names
 *  (in UTC with a Z, otherwise this computer's clock). */
function limitsOf(rule: string): { count: number; until: string; untilAt?: number } {
  const c = /(?:^|;)COUNT=(\d+)(?:;|$)/i.exec(rule);
  const u = /(?:^|;)UNTIL=([0-9TZ]{8,16})(?:;|$)/i.exec(rule);
  // Any length of count is read (a long one is not "endless"); past a billion showings it makes no difference.
  const count = c ? Math.min(Number(c[1]), 1e9) : 0;
  const until = u ? parseStamp({ name: 'UNTIL', params: {}, value: u[1], raw: '' })?.date ?? '' : '';
  const t = until ? /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(u![1]) : null;
  const n = t ? t.slice(1, 7).map(Number) : [];
  const untilAt = !t ? undefined : t[7] ? Date.UTC(n[0], n[1] - 1, n[2], n[3], n[4], n[5]) : new Date(n[0], n[1] - 1, n[2], n[3], n[4], n[5]).getTime();
  return untilAt !== undefined && Number.isFinite(untilAt) ? { count: count >= 1 ? count : 0, until, untilAt } : { count: count >= 1 ? count : 0, until };
}

/** The value of an RRULE line (after the colon). */
const ruleValue = (raw: string) => raw.slice(raw.indexOf(':') + 1);

/** The UNTIL value for the last day `until`: a date for an all-day event, the end of that day otherwise (in UTC when the
 *  event's start is written in UTC or a named zone, as the standard asks). */
function untilStamp(until: string, timed: boolean, utc: boolean): string {
  if (!timed) return stamp(until, '');
  if (!utc) return `${stamp(until, '23:59').slice(0, -2)}59`;
  const [y, m, d] = until.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const PROJECT_ID = /^[\w-]{1,64}$/;

const EDITED = new Set(['UID', 'SUMMARY', 'DESCRIPTION', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'LOCATION', 'X-TOMLINOS-REMIND', 'X-TOMLINOS-PROJECT']);
const CALENDAR_OWN = new Set(['VERSION', 'PRODID']);

export function parseIcs(text: string): CalEvent[] {
  return readIcs(text).events;
}

/**
 * Whether a calendar file came whole: it starts with BEGIN:VCALENDAR, ends with END:VCALENDAR (blank lines after it
 * are fine), and every BEGIN has its own END. A feed cut off part way reads like an empty calendar to parseIcs, so a
 * feed that is not whole is never taken in place of the last good copy.
 */
export function icsWhole(text: string): boolean {
  const open: string[] = [];
  let first = true;
  let lastEnd = '';
  for (const line of readLines(text)) {
    const name = line.name;
    const value = line.value.trim().toUpperCase();
    if (first && name !== 'BEGIN') return false;
    first = false;
    lastEnd = '';
    if (name === 'BEGIN') {
      if (!value || (open.length === 0 && value !== 'VCALENDAR')) return false;
      open.push(value);
    } else if (name === 'END') {
      if (open.pop() !== value) return false;
      lastEnd = value;
    } else if (open.length === 0) return false;
  }
  return open.length === 0 && lastEnd === 'VCALENDAR';
}

/**
 * The events, and what the file holds besides them: its own lines and parts (time zones, to-dos, the calendar's name)
 * and each event this calendar cannot read (a start it cannot make out), line for line.
 */
function readIcs(text: string): { events: CalEvent[]; calendar: string[]; unread: string[][]; zoneLost: Set<CalEvent> } {
  const events: CalEvent[] = [];
  const calendar: string[] = [];
  const unread: string[][] = [];
  const seen = new Map<string, number>();
  const ids = uniqueIds();
  // Each repeat by the file's UID, and each moved showing: the day it was moved from, for the series to skip.
  const series = new Map<string, EventKeep>();
  const moved: Array<{ uid: string; day: string }> = [];
  // Events whose start names a time zone neither this browser nor the file describes: their time is taken as local.
  const zoneLost = new Set<CalEvent>();
  // The time zones the file describes itself (read so far: they come before the events), for a zone the browser does
  // not know, such as Outlook's "Customized Time Zone".
  let zonesAt = -1;
  let blocks: Array<{ id: string; lines: string[] }> = [];
  let zones = new Map<string, ZoneRules | null>();
  const zoneRules = (id: string): ZoneRules | undefined => {
    if (zonesAt !== calendar.length) {
      zonesAt = calendar.length;
      blocks = zoneBlocks(calendar);
      zones = new Map();
    }
    if (!zones.has(id)) {
      const block = blocks.find(z => z.id === id);
      zones.set(id, block ? readZoneRules(block.lines) : null);
    }
    return zones.get(id) ?? undefined;
  };
  let cur: (Partial<CalEvent> & { keep: EventKeep; raw: string[]; recurrence: string; movedFrom?: string; cancelled?: boolean; ruleText?: string; untilAt?: number; endStamp?: { date: string; time: string }; duration?: string; zoneLost?: boolean }) | null = null;
  // Inner parts (an event's alarms; the calendar's time zones) are kept whole, line for line.
  let depth = 0;
  let inCalendar = false;
  for (const line of readLines(text)) {
    const begin = line.name === 'BEGIN' ? line.value.toUpperCase() : '';
    const end = line.name === 'END' ? line.value.toUpperCase() : '';
    if (cur) cur.raw.push(line.raw);
    if (depth > 0) {
      (cur ? cur.keep.lines : calendar).push(line.raw);
      if (begin) depth++;
      else if (end) depth--;
      continue;
    }
    if (begin === 'VCALENDAR' && !cur) inCalendar = true;
    else if (end === 'VCALENDAR' && !cur) inCalendar = false;
    else if (begin === 'VEVENT' && !cur) {
      cur = { notes: '', repeat: 'none', remind: -1, start: '', end: '', raw: [], recurrence: '', keep: { uid: '', lines: [], time: [], rule: [], place: [], was: { date: '', start: '', end: '', endDate: '', repeat: 'none', count: 0, until: '', where: '' }, calendar } };
    } else if (end === 'VEVENT' && cur) {
      if (cur.date) {
        const keep = cur.keep;
        if (cur.ruleText !== undefined) {
          // A rule's weekdays and month days are those of the zone the start is written in.
          const shown = ruleOf(cur.ruleText, keep.zone?.date ?? cur.date);
          cur.repeat = shown.repeat;
          if (shown.shape) keep.shape = shown.shape;
        }
        const fileUid = keep.uid;
        // A moved or changed showing of a repeating event shares its series' UID: it gets its own key here, so an
        // edit or delete of one never takes the other with it.
        const base = fileUid || idFromText(cur.raw.join('\n'), seen);
        // Two events the file gives one UID (a merged file, say) each get an id of their own here too.
        const unique = ids(cur.recurrence ? `${base}#${cur.recurrence}` : base);
        keep.copy = unique.copy;
        const ends = endOf(cur.date, cur.start ?? '', cur.endStamp, cur.duration ?? '');
        const e: CalEvent = { uid: unique.id, title: cur.title || '(no title)', date: cur.date, start: cur.start ?? '', end: ends.end, notes: cur.notes ?? '', repeat: cur.repeat ?? 'none', remind: cur.remind ?? -1 };
        if (ends.endDate) e.endDate = ends.endDate;
        // A limit only means something on a repeat this calendar shows.
        if (e.repeat !== 'none') {
          if (cur.count) e.count = cur.count;
          if (cur.until) e.until = cur.until;
          if (cur.until && cur.untilAt !== undefined) keep.untilAt = cur.untilAt;
          // Every 2 weeks, on Mondays and Thursdays: shown in the form, and changed there.
          if (keep.shape && keep.shape.every > 1) e.every = keep.shape.every;
          if (e.repeat === 'weekly' && keep.shape?.days.length) e.weekdays = [...keep.shape.days];
        }
        // Only a repeat is placed again day by day; a single showing keeps the time it was converted to.
        if (e.repeat === 'none' || !e.start) delete keep.zone;
        if (cur.where) e.where = cur.where;
        if (cur.project) e.project = cur.project;
        if (cur.cancelled) e.cancelled = true;
        keep.uid = fileUid || base;
        keep.was = { date: e.date, start: e.start, end: e.end, endDate: e.endDate ?? '', repeat: e.repeat, count: e.count ?? 0, until: e.until ?? '', where: e.where ?? '', every: e.every ?? 1, weekdays: (e.weekdays ?? []).join(',') };
        if (cur.movedFrom) keep.recurs = cur.movedFrom;
        e.keep = keep;
        events.push(e);
        if (cur.zoneLost) zoneLost.add(e);
        if (cur.movedFrom) moved.push({ uid: keep.uid, day: cur.movedFrom });
        else if (!cur.recurrence && (keep.rule.length || keep.extra) && !series.has(keep.uid)) series.set(keep.uid, keep);
      } else unread.push(['BEGIN:VEVENT', ...cur.raw]);
      cur = null;
    } else if (begin) {
      depth = 1;
      (cur ? cur.keep.lines : calendar).push(line.raw);
    } else if (cur) {
      // Kept whole (up to a generous cap): cut at 200, a long UID from elsewhere no longer matched its source after a save.
      if (line.name === 'UID') cur.keep.uid = line.value.slice(0, 1000);
      else if (line.name === 'SUMMARY') cur.title = unescapeValue(line.value).slice(0, 500);
      // The notes are kept whole (the file itself is capped): cut here, long notes were lost at the next save.
      else if (line.name === 'DESCRIPTION') cur.notes = unescapeValue(line.value);
      else if (line.name === 'DTSTART') {
        const s = parseStamp(line, zoneRules);
        if (s) [cur.date, cur.start] = [s.date, s.time];
        if (s?.zone) cur.keep.zone = s.zone;
        cur.zoneLost = !!s?.lost;
      } else if (line.name === 'DTEND') {
        cur.endStamp = parseStamp(line, zoneRules) ?? undefined;
      } else if (line.name === 'DURATION') {
        cur.duration = line.value;
      } else if (line.name === 'RRULE') {
        // One rule is shown and edited; a second (rare, and gone from the standard) is kept but not shown.
        if (!cur.keep.rule.length) {
          cur.repeat = repeatOf(line.value);
          cur.ruleText = line.value;
          cur.untilAt = undefined;
          Object.assign(cur, limitsOf(line.value));
        }
        cur.keep.rule.push(line.raw);
      } else if (line.name === 'LOCATION') {
        if (!cur.keep.place.length) cur.where = unescapeValue(line.value).slice(0, 500);
        cur.keep.place.push(line.raw);
      } else if (line.name === 'X-TOMLINOS-REMIND') {
        const n = Number(line.value);
        if (Number.isInteger(n) && n >= -1 && n <= 10080) cur.remind = n;
      } else if (line.name === 'X-TOMLINOS-PROJECT') {
        const v = line.value.trim();
        if (PROJECT_ID.test(v)) cur.project = v;
      }
      if (line.name === 'STATUS' && line.value.trim().toUpperCase() === 'CANCELLED') cur.cancelled = true;
      if (line.name === 'RECURRENCE-ID') {
        cur.recurrence = line.value.trim().slice(0, 40);
        cur.movedFrom = parseStamp(line, zoneRules)?.date;
      }
      if (line.name === 'RDATE' && !/VALUE=PERIOD/i.test(line.raw.slice(0, line.raw.indexOf(':')))) {
        for (const value of line.value.split(',').slice(0, 1000)) {
          const day = parseStamp({ ...line, value }, zoneRules)?.date;
          if (day) (cur.keep.extra ??= []).push(day);
        }
      }
      if (line.name === 'EXDATE') {
        for (const value of line.value.split(',').slice(0, 1000)) {
          const day = parseStamp({ ...line, value }, zoneRules)?.date;
          if (day) {
            (cur.keep.skip ??= []).push(day);
            (cur.keep.exdays ??= []).push(day);
          }
        }
      }
      if (line.name === 'DTSTART' || line.name === 'DTEND' || line.name === 'DURATION') cur.keep.time.push(line.raw);
      else if (!EDITED.has(line.name)) cur.keep.lines.push(line.raw);
    } else if (inCalendar && !CALENDAR_OWN.has(line.name)) {
      calendar.push(line.raw);
    }
  }
  // A file cut short inside its last event: that event's lines are kept, closed (with any part left open in it), so the
  // next save does not drop it without a word. It reads as an event from then on, as far as it was written.
  if (cur) {
    const open: string[] = [];
    for (const raw of cur.raw) {
      const m = /^(BEGIN|END):(.*)$/i.exec(raw);
      if (m && m[1].toUpperCase() === 'BEGIN') open.push(m[2].trim());
      else if (m) open.pop();
    }
    unread.push(['BEGIN:VEVENT', ...cur.raw, ...open.reverse().map(name => `END:${name}`), 'END:VEVENT']);
  }
  // A moved showing is its own event: the repeat does not also show on the day it was moved from. Nothing about this
  // is written to the file, which says it already.
  for (const m of moved) {
    const keep = series.get(m.uid);
    if (keep) (keep.skip ??= []).push(m.day);
  }
  return { events, calendar, unread, zoneLost };
}

/**
 * The calendar file for these events. Given the file's text as it was read before the change (`previous`), what it
 * holds besides the events (its name, time zones, to-dos, events this calendar cannot read) is written back as it was,
 * even when no event from it is left.
 */
export function writeIcs(events: CalEvent[], previous?: string | null): string {
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TomlinOS//Calendar//EN'];
  const before = typeof previous === 'string' ? readIcs(previous) : null;
  const calendar = before ? before.calendar : events.find(e => e.keep?.calendar.length)?.keep?.calendar ?? [];
  for (const raw of calendar) out.push(foldLine(raw));
  // Time zones an imported event names that this file does not have yet come with it, so another calendar program
  // reading the file still knows them.
  const zones = new Set(zoneBlocks(calendar).map(z => z.id));
  for (const e of events) {
    if (!e.keep || e.keep.calendar === calendar) continue;
    for (const z of zoneBlocks(e.keep.calendar)) {
      if (zones.has(z.id)) continue;
      zones.add(z.id);
      for (const raw of z.lines) out.push(foldLine(raw));
    }
  }
  // A time set here is written with its zone, so another device (or this one after its zone changes) shows the same
  // moment; the zone is described once in the file. An all-day event stays a date.
  const here = events.some(e => e.start && !timeKeptOf(e)) ? hereZone(new Date().getFullYear()) : null;
  if (here && !zones.has(here.id)) {
    zones.add(here.id);
    for (const raw of here.lines) out.push(foldLine(raw));
  }
  for (const raw of before?.unread.flat() ?? []) out.push(foldLine(raw));
  for (const e of copiesInOrder(events)) {
    const k = e.keep;
    // A showing changed on its own here goes in as one of its repeat's events: the repeat's UID, and the showing named.
    const series = e.replaces && !k ? events.find(x => x !== e && !isOverride(x) && (x.keep?.uid || x.uid) === e.replaces!.uid) : undefined;
    out.push('BEGIN:VEVENT', writeLine('UID', series ? e.replaces!.uid : k?.uid || e.uid), writeLine('SUMMARY', escapeValue(e.title)));
    const endDay = endDayOf(e);
    const timeKept = timeKeptOf(e);
    if (timeKept) {
      for (const raw of k!.time) out.push(foldLine(raw));
    } else {
      out.push(e.start ? zonedLine('DTSTART', e.date, e.start, here) : `DTSTART;VALUE=DATE:${stamp(e.date, '')}`);
      if (e.start && e.end) out.push(zonedLine('DTEND', endDay || e.date, e.end, here));
      // In a file an all-day end is the day after the last.
      else if (!e.start && endDay) out.push(`DTEND;VALUE=DATE:${stamp(addDays(endDay, 1), '')}`);
    }
    if (series) out.push(instanceLine('RECURRENCE-ID', series, e.replaces!.day, here));
    const every = e.repeat === 'none' ? 1 : everyNow(e);
    const days = weekdaysOf(e);
    const shapeParts = [...(every > 1 ? [`INTERVAL=${every}`] : []), ...(days.length ? [`BYDAY=${days.map(d => WEEKDAYS[d]).join(',')}`] : [])];
    // A start in a zone or in UTC (the file's own, or one written here) has its UNTIL in UTC, as the standard asks.
    const dtstart = timeKept ? k!.time.find(raw => /^DTSTART[;:]/i.test(raw)) : undefined;
    const utc = timeKept ? !!dtstart && (/TZID=/i.test(dtstart.slice(0, dtstart.indexOf(':'))) || /Z\s*$/i.test(dtstart)) : !!e.start;
    const count = e.repeat !== 'none' && e.count && e.count >= 1 ? Math.floor(e.count) : 0;
    const until = e.repeat !== 'none' && e.until && isDate(e.until) ? e.until : '';
    if (k && k.rule.length && k.was.repeat === e.repeat) {
      const sameEnd = k.was.count === count && k.was.until === until;
      const sameEvery = e.repeat === 'none' || every === (k.was.every ?? 1);
      const sameDays = e.repeat !== 'weekly' || days.join(',') === (k.was.weekdays ?? '');
      // The start written anew on another day than the rule was read from (moved, or out of its zone): weekdays and
      // month days the rule names for the old start follow the new one.
      const ruleDay = k.zone?.date ?? k.was.date;
      const moved = !timeKept && e.date !== ruleDay;
      if (sameEnd && sameEvery && sameDays && (!moved || e.repeat === 'none')) {
        for (const raw of k.rule) out.push(foldLine(raw));
      } else if (e.repeat !== 'none') {
        // Only the end changed (Stop repeating), how often or which weekdays, or the start moved: the file's own rule
        // keeps its other parts (its week's first day, the second Tuesday).
        let parts = ruleValue(k.rule[0]).split(';').filter(p => p && (sameEnd || !/^(COUNT|UNTIL)=/i.test(p)));
        if (moved) parts = partsMoved(parts, ruleDay, e.date);
        if (!sameEvery) parts = [...parts.filter(p => !/^INTERVAL=/i.test(p)), ...(every > 1 ? [`INTERVAL=${every}`] : [])];
        if (!sameDays) parts = [...parts.filter(p => !/^BYDAY=/i.test(p)), ...(days.length ? [`BYDAY=${days.map(d => WEEKDAYS[d]).join(',')}`] : [])];
        // An unchanged end keeps the file's own COUNT or UNTIL.
        if (!sameEnd && count) parts.push(`COUNT=${count}`);
        else if (!sameEnd && until) parts.push(`UNTIL=${untilStamp(until, !!e.start, utc)}`);
        out.push(foldLine(`RRULE:${parts.join(';')}`));
        for (const raw of k.rule.slice(1)) out.push(foldLine(raw));
      }
    } else if (e.repeat !== 'none') {
      out.push(`RRULE:${[`FREQ=${e.repeat.toUpperCase()}`, ...shapeParts, ...(count ? [`COUNT=${count}`] : until ? [`UNTIL=${untilStamp(until, !!e.start, utc)}`] : [])].join(';')}`);
    }
    if (e.notes) out.push(writeLine('DESCRIPTION', escapeValue(e.notes)));
    const where = (e.where ?? '').trim();
    if (k && k.place.length && k.was.where === (e.where ?? '')) {
      for (const raw of k.place) out.push(foldLine(raw));
    } else if (where) out.push(writeLine('LOCATION', escapeValue(where)));
    if (e.remind >= 0) out.push(`X-TOMLINOS-REMIND:${e.remind}`);
    if (e.project && PROJECT_ID.test(e.project)) out.push(`X-TOMLINOS-PROJECT:${e.project}`);
    // Skipped or added days the file wrote floating beside a floating start follow the start into its zone.
    const floatingStart = !!k && !timeKept && !!e.start && k.time.some(raw => /^DTSTART(?![^:]*TZID=)[^:]*:\d{8}T\d{6}\s*$/i.test(raw));
    // A repeat's start time changed here (or all day became timed): the days it skips are named again with the new
    // time, as the standard matches a skipped showing by its start, so other calendars still skip them.
    const skipsAnew = !!k && e.repeat !== 'none' && !timeKept && e.start !== k.was.start && !!k.exdays?.length;
    const skipped = [...(skipsAnew ? k!.exdays! : []), ...(e.repeat !== 'none' ? e.exdates ?? [] : [])];
    for (const raw of k?.lines ?? []) {
      if (skipsAnew && /^EXDATE[;:]/i.test(raw)) continue;
      out.push(foldLine(floatingStart ? zonedDays(raw, here) : raw));
    }
    for (const day of [...new Set(skipped)].sort()) out.push(foldLine(instanceLine('EXDATE', e, day, here)));
    // RFC 5545 asks for one DTSTAMP in every event. One made here gets it now, last, where the file's own lines go, so
    // it reads back among them and is written back as it was.
    if (!k) out.push(`DTSTAMP:${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`);
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n') + '\r\n';
}

/** An event's last day when later than its first, else ''. */
const endDayOf = (e: CalEvent) => (e.endDate && e.endDate > e.date && isDate(e.endDate) ? e.endDate : '');

/** Is the event's time as the file wrote it (so its own time lines, and the zone they name, still stand)? */
function timeKeptOf(e: CalEvent): boolean {
  const k = e.keep;
  return !!k && k.time.length > 0 && k.was.date === e.date && k.was.start === e.start && k.was.end === e.end && k.was.endDate === endDayOf(e);
}


/** A rule's parts once its start has moved from `from` to `to`: one weekday (BYDAY), a month day (BYMONTHDAY) or month
 *  (BYMONTH) that named the old start's follows the new one; a weekday that is just the start's own is dropped. */
function partsMoved(parts: string[], from: string, to: string): string[] {
  const [, fm, fd] = from.split('-').map(Number);
  const [, tm, td] = to.split('-').map(Number);
  return parts.flatMap(p => {
    const at = p.indexOf('=');
    const name = p.slice(0, at).toUpperCase();
    const value = p.slice(at + 1).trim().toUpperCase();
    if (name === 'BYDAY' && value === WEEKDAYS[weekdayOf(from)]) return [];
    if (name === 'BYMONTHDAY' && Number(value) === fd && /^\d+$/.test(value)) return [`BYMONTHDAY=${td}`];
    if (name === 'BYMONTH' && Number(value) === fm && /^\d+$/.test(value)) return [`BYMONTH=${tm}`];
    return [p];
  });
}

/** How many days, weeks, months or years apart a repeat's showings are: 1 unless the event says more. */
export const everyOf = (e: Pick<CalEvent, 'every'>): number => (Number.isInteger(e.every) && e.every! > 1 && e.every! <= 1000 ? e.every! : 1);

/** How often a repeat repeats as it now stands: a file's INTERVAL belongs to its own kind of repeat, so a repeat changed
 *  here to another kind (every 2 weeks made monthly) starts again from every one, unless how often was changed too. */
function everyNow(e: CalEvent): number {
  const n = everyOf(e);
  const k = e.keep;
  return k && k.rule.length && k.was.repeat !== e.repeat && n === (k.was.every ?? 1) ? 1 : n;
}

/** A weekly repeat's own weekdays (0 = Sunday), in order and each once; [] for none (its first day's weekday). */
export function weekdaysOf(e: Pick<CalEvent, 'repeat' | 'weekdays'>): number[] {
  if (e.repeat !== 'weekly' || !e.weekdays?.length) return [];
  return [...new Set(e.weekdays.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
}

/**
 * The file's own rule as the event now stands: its shape while it keeps its kind of repeat (a weekday that named the
 * old start follows a moved one, as when written); the zone its start is written in while its time is as the file
 * wrote it; and the moment UNTIL names while that end is the file's.
 */
function ruleNow(e: CalEvent): { shape?: EventKeep['shape']; zone?: EventKeep['zone']; untilAt?: number } {
  const k = e.keep;
  const every = everyNow(e);
  const days = weekdaysOf(e);
  if (!k) return e.repeat !== 'none' && (every > 1 || days.length) ? { shape: { every, days, weekStart: 1 } } : {};
  const kept = k.rule.length > 0 && k.was.repeat === e.repeat;
  const zone = k.zone && e.start && timeKeptOf(e) ? k.zone : undefined;
  let shape = kept ? k.shape : undefined;
  // How often, or which weekdays, changed here: the file's rule keeps its other parts (its week's first day, the
  // second Tuesday of the month).
  const everyChanged = every !== (k.was.every ?? 1);
  const daysChanged = e.repeat === 'weekly' && days.join(',') !== (k.was.weekdays ?? '');
  if (e.repeat !== 'none' && (!kept || everyChanged || daysChanged)) {
    const base = shape ?? { every: 1, days: [], weekStart: k.shape?.weekStart ?? 1 };
    shape = { ...base, every, ...(daysChanged || !kept ? { days: e.repeat === 'weekly' ? days : [] } : {}) };
    if (!kept && every === 1 && !days.length) shape = undefined;
  }
  const ruleDay = k.zone?.date ?? k.was.date;
  if (shape && !zone && e.date !== ruleDay && shape.days.length === 1 && shape.days[0] === weekdayOf(ruleDay)) shape = { ...shape, days: [] };
  const untilAt = kept && e.start && e.until && e.until === k.was.until ? k.untilAt : undefined;
  return { shape, zone, untilAt };
}


/**
 * Which showing of a repeat first on `first` this day is (0 = its first day), counting its repeats but not its limits;
 * -1 when it does not fall on this day. Both days are on the clock the rule counts by: this computer's, or the zone its
 * start is written in. A monthly event on the 31st skips short months, a yearly one on 29 February skips other years.
 * `shape` is the file's own rule (every 2 weeks, on Mondays and Fridays) while the event keeps it; a repeat chosen
 * here is plain.
 */
function showingIndex(first: string, repeat: Repeat, shape: EventKeep['shape'], day: string): number {
  if (day === first) return 0;
  if (repeat === 'none' || day < first) return -1;
  const every = shape?.every ?? 1;
  const [y, m, d] = first.split('-').map(Number);
  const [Y, M, D] = day.split('-').map(Number);
  if (shape?.month && (repeat === 'monthly' || repeat === 'yearly')) return monthRuleIndex(y, m, d, Y, M, D, repeat, every, shape.month);
  if (repeat === 'yearly') {
    if (M !== m || D !== d || (Y - y) % every) return -1;
    if (!(m === 2 && d === 29)) return (Y - y) / every;
    let n = 0;
    for (let yy = y; yy < Y; yy += every) if (daysIn(yy, 2) === 29) n++;
    return n;
  }
  if (repeat === 'monthly') {
    const months = (Y - y) * 12 + (M - m);
    if (D !== d || months % every) return -1;
    if (d <= 28) return months / every;
    let n = 0;
    for (let i = 0; i < months; i += every) if (daysIn(y + Math.floor((m - 1 + i) / 12), ((m - 1 + i) % 12) + 1) >= d) n++;
    return n;
  }
  const diff = Math.round((Date.UTC(Y, M - 1, D) - Date.UTC(y, m - 1, d)) / 86400000);
  if (shape?.days.length) return weekdayIndex(diff, new Date(Date.UTC(y, m - 1, d)).getUTCDay(), shape);
  if (repeat === 'daily') return diff % every ? -1 : diff / every;
  return diff % (7 * every) === 0 ? diff / (7 * every) : -1;
}

/**
 * Which showing day D of month M of year Y is (-1 none) for a monthly or yearly rule that picks its days (the second
 * Tuesday, the last weekday): the start (y-m-d) is the first showing, and each day picked after it counts on.
 */
function monthRuleIndex(y: number, m: number, d: number, Y: number, M: number, D: number, repeat: Repeat, every: number, rule: MonthRule): number {
  const months = (Y - y) * 12 + (M - m);
  if (repeat === 'monthly' ? months % every : (Y - y) % every) return -1;
  if (!pickedDays(rule, Y, M).includes(D)) return -1;
  let n = 1;
  for (let i = 0; i <= months; i++) {
    const yy = y + Math.floor((m - 1 + i) / 12);
    const mm = ((m - 1 + i) % 12) + 1;
    if (repeat === 'monthly' ? i % every : (yy - y) % every) continue;
    for (const day of pickedDays(rule, yy, mm)) {
      if (i === 0 && day <= d) continue;
      if (i === months && day >= D) break;
      n++;
    }
  }
  return n;
}

/**
 * Which showing a day `diff` days after the first is, for a rule on certain weekdays every `every` weeks (weeks
 * starting on `weekStart`, as the file says); -1 when it does not show then. The first day counts as a showing even
 * if it is not one of the weekdays, as the standard says.
 */
function weekdayIndex(diff: number, firstDay: number, shape: NonNullable<EventKeep['shape']>): number {
  const place = (weekday: number) => (weekday - shape.weekStart + 7) % 7;
  const places = shape.days.map(place).sort((a, b) => a - b);
  const startPlace = place(firstDay);
  const at = startPlace + diff;
  const week = Math.floor(at / 7);
  const here = at % 7;
  if (week % shape.every || !places.includes(here)) return -1;
  const firstWeek = places.filter(p => p >= startPlace).length + (places.includes(startPlace) ? 0 : 1);
  if (week === 0) return places.filter(p => p < here).length - places.filter(p => p < startPlace).length + (places.includes(startPlace) ? 0 : 1);
  return firstWeek + (week / shape.every - 1) * places.length + places.filter(p => p < here).length;
}

/** Does the event fall on this day (YYYY-MM-DD), counting its repeats and where they end ("for 3 days", "until")? */
export function occursOn(e: CalEvent, day: string): boolean {
  if (e.cancelled) return false;
  // A rule this calendar cannot show still has its first day, which may be skipped like any other.
  if ((e.repeat !== 'none' || e.keep?.rule.length || e.keep?.extra) && (e.keep?.skip?.includes(day) || e.exdates?.includes(day))) return false;
  if (day === e.date) return true;
  // An extra day the file gives (RDATE) shows whatever the rule and its end say.
  if (e.keep?.extra?.includes(day) && day > e.date) return true;
  if (e.repeat === 'none' || day < e.date) return false;
  if (e.until && day > e.until) return false;
  const s = showingOn(e, day);
  if (!s || (e.count && s.n >= e.count)) return false;
  // An UNTIL with a time ends at that moment: a showing that starts after it does not show, whatever the day here.
  const { untilAt } = ruleNow(e);
  return untilAt === undefined || s.at === undefined || s.at <= untilAt;
}

/**
 * The showing of the event that starts on this day here, if any: which one it is (0 = the first) and the moment it
 * starts (absent for an all-day event). A repeat written in another zone is counted in that zone (its weekdays, its
 * month days, its daylight-saving changes), and each showing then falls on the day its moment is here.
 */
function showingOn(e: CalEvent, day: string): { n: number; at?: number; source?: string } | null {
  const { shape, zone } = ruleNow(e);
  const [Y, M, D] = day.split('-').map(Number);
  if (!zone) {
    const n = showingIndex(e.date, e.repeat, shape, day);
    if (n < 0) return null;
    if (!e.start) return { n };
    const [h, mi] = e.start.split(':').map(Number);
    return { n, at: new Date(Y, M - 1, D, h, mi).getTime() };
  }
  const [h, mi] = zone.time.split(':').map(Number);
  const at = (source: string) => { const [y, mo, d] = source.split('-').map(Number); return zoneToUtc(y, mo, d, h, mi, zone.name, zone.rules); };
  if (day === e.date) return { n: 0, at: at(zone.date) ?? undefined, source: zone.date };
  if (e.repeat === 'none' || day < e.date) return null;
  // The zone's day is the first showing's day there, moved as this day is from the first here; a daylight-saving
  // change in either zone can put a showing a day either side.
  const shift = daysBetween(zone.date, e.date);
  for (const k of [0, -1, 1]) {
    const source = addDays(day, k - shift);
    const n = showingIndex(zone.date, e.repeat, shape, source);
    if (n < 0) continue;
    const t = at(source);
    if (t !== null && dateKey(new Date(t)) === day) return { n, at: t, source };
  }
  return null;
}

/** Which showing of a repeat the one starting on this day is (0 = the first), counted as the rule counts them (a
 *  skipped showing counts too, as COUNT does in the standard); -1 when none starts then. */
export function showingNumber(e: CalEvent, day: string): number {
  if (!occursOn(e, day)) return -1;
  return showingOn(e, day)?.n ?? (day === e.date ? 0 : -1);
}

/** The day the showing seen on `day` starts: that day, or an earlier one for a showing that runs on into it (past
 *  midnight, or over several days); null when the event does not show then. */
export function showingStart(e: CalEvent, day: string): string | null {
  const s = e.of ?? e;
  if (occursOn(s, day)) return day;
  if (day < s.date) return null;
  if (s.repeat === 'none' && !s.keep?.extra?.length) return s.date;
  const span = Math.min(MAX_SPAN_DAYS, (s.endDate ? daysBetween(s.date, s.endDate) : 0) + 1);
  for (let i = 1; i <= span; i++) {
    const d = addDays(day, -i);
    if (d < s.date) break;
    if (occursOn(s, d)) return d;
  }
  return null;
}

/** Is this one changed or moved showing of a repeat (an event with a RECURRENCE-ID), not an event of its own? */
export const isOverride = (e: CalEvent): boolean => !!e.replaces || !!e.keep?.lines.some(raw => /^RECURRENCE-ID[;:]/i.test(raw));

/**
 * A line naming one showing of a repeat (EXDATE or RECURRENCE-ID) as the standard asks: in the same form as the
 * repeat's start is written (a date; a time in UTC, in a named zone, or floating), with that showing's own time.
 */
function instanceLine(name: string, series: CalEvent, day: string, here: HereZone): string {
  if (!series.start) return `${name};VALUE=DATE:${stamp(day, '')}`;
  const k = series.keep;
  const dt = k && timeKeptOf(series) ? k.time.find(raw => /^DTSTART[;:]/i.test(raw)) : undefined;
  if (!dt) return zonedLine(name, day, series.start, here);
  const colon = dt.indexOf(':');
  const params = dt.slice(0, colon);
  const value = dt.slice(colon + 1).trim();
  if (/^\d{8}$/.test(value)) return `${name};VALUE=DATE:${stamp(day, '')}`;
  const shown = showingOn(series, day);
  if (/Z$/i.test(value)) {
    const [y, m, d] = day.split('-').map(Number);
    const [h, mi] = series.start.split(':').map(Number);
    const at = shown?.at ?? new Date(y, m - 1, d, h, mi).getTime();
    return `${name}:${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  }
  const tz = /;TZID=("[^"]*"|[^;:]*)/i.exec(params)?.[1];
  // The seconds as the start gives them, so the showing is named to the second.
  const seconds = (text: string) => text.slice(0, -2) + (/T\d{6}$/.exec(value) ? value.slice(-2) : '00');
  if (tz && k!.zone) return `${name};TZID=${tz}:${seconds(stamp(shown?.source ?? day, k!.zone.time))}`;
  // A zone neither this browser nor the file describes: its times were taken as written, so they are written so.
  return `${name}${tz ? `;TZID=${tz}` : ''}:${seconds(stamp(day, series.start))}`;
}

/** The first day on or after `from` the event shows on, looking at most `within` days ahead; null when none. */
export function nextShowing(e: CalEvent, from: string, within = 400): string | null {
  // The first day counts only when it really shows (a repeat may skip it, or the whole event be cancelled).
  if (e.date >= from && occursOn(e, e.date)) return e.date;
  // A yearly repeat on 29 February shows only in leap years, four years apart: looked for that far ahead.
  if (e.repeat === 'yearly') within = Math.max(within, 1500);
  const last = addDays(from, within - 1);
  const extra = (e.keep?.extra ?? []).filter(day => day >= from && day <= last && occursOn(e, day)).sort()[0] ?? null;
  if (e.repeat === 'none') return extra;
  const ruled = nextAfter(e, e.date >= from ? e.date : from, within);
  return extra && (!ruled || extra < ruled) ? extra : ruled;
}

function nextAfter(e: CalEvent, from: string, within: number): string | null {
  for (let i = 0, day = from; i < within; i++, day = addDays(day, 1)) {
    if (e.until && day > e.until) return null;
    if (occursOn(e, day)) return day;
  }
  return null;
}

/** Does the event still repeat after `day` (one more showing within a year)? */
export const repeatsAfter = (e: CalEvent, day: string): boolean => (e.repeat !== 'none' || !!e.keep?.extra) && nextShowing(e, addDays(day, 1), 370) !== null;

/** The event with its repeats ended after `today` (its showings up to today stay), or unchanged when none are left. */
export function stopRepeating(e: CalEvent, today: string): CalEvent {
  if (!repeatsAfter(e, today)) return e;
  return { ...e, count: 0, until: today > e.date ? today : e.date };
}

/** "Sat 17 Oct", or with the year "Sat 17 Oct 2026", in the person's language. */
export function dayLabel(day: string, year = false): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
}


/**
 * The event as it shows on this day: a repeat written in another zone keeps its time there, so after a daylight-saving
 * change in either zone its time here has moved (and may be on the next day or the one before); each showing ends its
 * own length after it starts, so a later showing of one past midnight ends on the day after its own. A copy with `of`
 * the event itself; the event itself when nothing moves.
 */
function placedOn(e: CalEvent, day: string): CalEvent {
  if (day === e.date) return e;
  const { zone } = ruleNow(e);
  let { start, end } = e;
  let endDate: string | undefined;
  if (zone && e.start) {
    const at = showingOn(e, day)?.at;
    if (at === undefined) return e;
    const local = (key: string, time: string) => { const [y, m, d] = key.split('-').map(Number); const [h, mi] = time.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
    start = clockOf(new Date(at));
    if (e.end) {
      const ends = new Date(at + Math.max(0, local(e.endDate ?? e.date, e.end) - local(e.date, e.start)));
      end = clockOf(ends);
      if (dateKey(ends) > day) endDate = dateKey(ends);
    }
  } else if (e.endDate) endDate = addDays(day, daysBetween(e.date, e.endDate));
  if (start === e.start && end === e.end && endDate === e.endDate) return e;
  const shown: CalEvent = { ...e, start, end, of: e };
  if (endDate) shown.endDate = endDate;
  else delete shown.endDate;
  return shown;
}

/** The events on a day, all-day first, then by start time. */
export function eventsOn(events: CalEvent[], day: string): CalEvent[] {
  return events.filter(e => occursOn(e, day)).map(e => placedOn(e, day)).sort((a, b) => (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title));
}

/** How far back to look for a repeat's showing that runs on into a day: a year, whatever a file says. */
const MAX_SPAN_DAYS = 366;

/** The showing of the event on this day, as it shows: one that starts then, or one that began earlier and runs into it
 *  (past midnight, or over several days); null when none. */
function shownOn(e: CalEvent, day: string, here: string): CalEvent | null {
  if (occursOn(e, day)) return placedOn(e, day);
  if (day <= e.date) return null;
  if (e.repeat === 'none') {
    if (!e.endDate) return null;
    const last = e.start && e.end === '00:00' ? addDays(e.endDate, -1) : e.endDate;
    return day <= last && occursOn(e, e.date) ? e : null;
  }
  // A showing placed in its zone may run past midnight here when the first did not, after a daylight-saving change.
  const zoned = !!ruleNow(e).zone && !!e.end;
  if (!e.endDate && !zoned) return null;
  const span = Math.min(MAX_SPAN_DAYS, (e.endDate ? daysBetween(e.date, e.endDate) : 0) + (zoned ? 1 : 0));
  return runningInto(e, day, span, here) ?? null;
}

/** How many days each block of showings worked out at once covers. */
const BLOCK_DAYS = 64;
/** The showings of a repeat that run into the days of a block, by block, for each event; worked out again when the
 *  event (or the time zone here) is not as it was. */
const RUNNING = new WeakMap<CalEvent, { sig: string; blocks: Map<number, Map<string, CalEvent>> }>();

/**
 * The showing of a repeat that began on one of the `span` days before `day` and runs into it: the latest such, as
 * looking back day by day finds first. Worked out for a block of days at once, in one pass over the days that can start
 * one, and kept: a month drawn asks about each of its 42 days, and looking back a term's length from each, for each of
 * a club calendar's events, froze the page.
 */
function runningInto(e: CalEvent, day: string, span: number, here: string): CalEvent | undefined {
  const sig = [here, span, e.date, e.start, e.end, e.endDate, e.repeat, e.count, e.until, e.cancelled, e.keep?.skip?.length, everyOf(e), weekdaysOf(e).join(','), e.exdates?.join(',')].join('|');
  let kept = RUNNING.get(e);
  if (!kept || kept.sig !== sig) RUNNING.set(e, (kept = { sig, blocks: new Map() }));
  const block = Math.floor(daysBetween('2000-01-01', day) / BLOCK_DAYS);
  let shown = kept.blocks.get(block);
  if (!shown) {
    shown = new Map();
    const first = addDays('2000-01-01', block * BLOCK_DAYS);
    const last = addDays(first, BLOCK_DAYS - 1);
    // Every day that can start a showing running into the block: from `span` days before it to its last day but one.
    let from = addDays(first, -span);
    if (from < e.date) from = e.date;
    for (let start = from; start < last; start = addDays(start, 1)) {
      if (!occursOn(e, start)) continue;
      const s = placedOn(e, start);
      if (!s.endDate) continue;
      // Ending on the stroke of midnight is not a showing on that day.
      const end = s.start && s.end === '00:00' ? addDays(s.endDate, -1) : s.endDate;
      const reach = addDays(start, span);
      const to = end < reach ? end : reach;
      // A later start overwrites an earlier one: the nearest showing back is the one shown.
      for (let d = addDays(start, 1) < first ? first : addDays(start, 1); d <= to && d <= last; d = addDays(d, 1)) shown.set(d, s);
    }
    if (kept.blocks.size >= 8) kept.blocks.delete(kept.blocks.keys().next().value!);
    kept.blocks.set(block, shown);
  }
  return shown.get(day);
}

/** This computer's time zone, which every day's showings depend on. */
const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';

/** The events to show on a day of the month grid and its list: with those that began earlier and run into it. (eventsOn
 *  gives only what starts that day: reminders and the Panel count from the start.) */
export function eventsShownOn(events: CalEvent[], day: string): CalEvent[] {
  const here = zoneHere();
  return events.map(e => shownOn(e, day, here)).filter((e): e is CalEvent => e !== null).sort(byStart);
}

const byStart = (a: CalEvent, b: CalEvent) => (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title);

/**
 * `eventsShownOn` for each of a run of days (the month grid's 42), worked out in one pass: an event that does not
 * repeat is tried only on the days from its first to its last, so a long calendar is not walked once per day.
 */
export function eventsShownByDay(events: CalEvent[], days: string[]): Map<string, CalEvent[]> {
  const here = zoneHere();
  const out = new Map<string, CalEvent[]>(days.map(d => [d, []]));
  const sorted = [...days].sort();
  for (const e of events) {
    const repeats = e.repeat !== 'none' || !!e.keep?.rule.length || !!e.keep?.extra?.length;
    const from = repeats ? 0 : lowerBound(sorted, e.date);
    for (let i = from; i < sorted.length; i++) {
      const day = sorted[i];
      if (!repeats && day > (e.endDate ?? e.date)) break;
      const shown = shownOn(e, day, here);
      if (shown) out.get(day)!.push(shown);
    }
  }
  for (const list of out.values()) list.sort(byStart);
  return out;
}

/** The first place in a sorted list at or after a day. */
function lowerBound(sorted: string[], day: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] < day) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** When the reminder for this event's showing on `day` is due, in ms since 1970 (local time); null if none. Counted back
 *  on the clock, so "1 day before" is the same time the day before even across a clock change; all-day events from 09:00. */
export function reminderAt(e: CalEvent, day: string): number | null {
  if (e.remind < 0) return null;
  const [Y, M, D] = day.split('-').map(Number);
  const [h, min] = (e.start || '09:00').split(':').map(Number);
  return new Date(Y, M - 1, D, h, min - e.remind).getTime();
}

/** "09:30–11:00", "09:30", "All day"; with its last day when that is a later one ("22:00 to Wed 2 Dec 01:00"). */
export function timeLabel(e: CalEvent): string {
  if (e.endDate) return e.start ? `${e.start} to ${dayLabel(e.endDate)}${e.end ? ` ${e.end}` : ''}` : `All day, to ${dayLabel(e.endDate)}`;
  return e.start ? `${e.start}${e.end ? '–' + e.end : ''}` : 'All day';
}

/** The 42 days (six Monday-first weeks) a month grid shows, starting on the Monday on or before the 1st. */
export function monthCells(year: number, month: number): Date[] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

/** Weekday names Monday first, in the person's language. */
export function weekdayNames(style: 'narrow' | 'short'): string[] {
  return Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: style }));
}

/** [year, month] moved by n months. */
export function addMonths(year: number, month: number, n: number): [number, number] {
  const d = new Date(year, month + n, 1);
  return [d.getFullYear(), d.getMonth()];
}


/** The time zones (VTIMEZONE parts) among a calendar's own lines, each with its TZID and its lines. */
function zoneBlocks(lines: string[]): Array<{ id: string; lines: string[] }> {
  const out: Array<{ id: string; lines: string[] }> = [];
  let cur: string[] | null = null;
  let depth = 0;
  for (const raw of lines) {
    const begin = /^BEGIN:(\S+)/i.exec(raw)?.[1]?.toUpperCase();
    const end = /^END:(\S+)/i.exec(raw)?.[1]?.toUpperCase();
    if (!cur) {
      if (begin === 'VTIMEZONE') {
        cur = [raw];
        depth = 1;
      }
      continue;
    }
    cur.push(raw);
    if (begin) depth++;
    else if (end && --depth === 0) {
      const id = cur.map(l => /^TZID[;:](.*)$/i.exec(l)?.[1]).find(Boolean)?.trim() ?? '';
      if (id) out.push({ id, lines: cur });
      cur = null;
    }
  }
  return out;
}

/** The calendar's own name, as Google, Outlook and Apple write it (X-WR-CALNAME), or ''. */
export function calendarName(text: string): string {
  let depth = 0;
  for (const line of readLines(text)) {
    if (line.name === 'BEGIN') depth++;
    else if (line.name === 'END') depth--;
    else if (depth === 1 && line.name === 'X-WR-CALNAME') return unescapeValue(line.value).trim().slice(0, 100);
  }
  return '';
}

export interface ImportReport {
  added: number;
  /** Already in the calendar (the same event: its UID, or every line the same when it has none). */
  already: number;
  /** What was not brought in, and why, with how many of each. */
  leftOut: Array<{ why: string; count: number }>;
  /** Added, but with a start in a time zone neither this computer nor the file describes: shown at the time written, as
   *  this computer's time. Absent when none. */
  zoneUnknown?: number;
  /** Added, but with a repeat rule this calendar cannot show (by week number, say): shown on its first day only.
   *  Absent when none. */
  firstDayOnly?: number;
}

/**
 * The calendar with the events of another .ics file added (`text`), and a report of what happened to each. An event
 * already here is not changed; one cancelled in the other calendar, one whose start cannot be read, and what is not an
 * event (to-dos, journal entries, free and busy times) are left out, said with the reason. What each event added holds
 * (its alarms, guests, repeat rule, time zone) is kept line for line and written back as it was.
 */
export function importEvents(existing: CalEvent[], text: string): { list: CalEvent[]; report: ImportReport } {
  const read = readIcs(text);
  // Only the file's time zones come with its events, not its name or colour.
  const zones = zoneBlocks(read.calendar).flatMap(z => z.lines);
  const have = new Set(existing.map(e => e.uid));
  const list = [...existing];
  let added = 0;
  let already = 0;
  let cancelled = 0;
  let zoneUnknown = 0;
  let firstDayOnly = 0;
  for (const e of read.events) {
    // A cancelled showing of a repeat (it has a RECURRENCE-ID) is part of the repeat: it keeps that day empty.
    if (e.cancelled && !e.uid.includes('#')) {
      cancelled++;
      continue;
    }
    if (have.has(e.uid)) {
      already++;
      continue;
    }
    have.add(e.uid);
    if (e.keep) e.keep = { ...e.keep, calendar: zones };
    if (read.zoneLost.has(e)) zoneUnknown++;
    if (e.repeat === 'none' && e.keep?.rule.length) firstDayOnly++;
    list.push(e);
    added++;
  }
  const leftOut: ImportReport['leftOut'] = [];
  if (cancelled) leftOut.push({ why: cancelled === 1 ? 'it is cancelled in the other calendar' : 'they are cancelled in the other calendar', count: cancelled });
  if (read.unread.length) leftOut.push({ why: read.unread.length === 1 ? 'its start date could not be read' : 'their start dates could not be read', count: read.unread.length });
  const others = otherParts(text);
  const kinds: Record<string, [string, string]> = { VTODO: ['to-do', 'to-dos'], VJOURNAL: ['journal entry', 'journal entries'], VFREEBUSY: ['free and busy time', 'free and busy times'] };
  for (const [kind, count] of Object.entries(others)) {
    const [one, many] = kinds[kind] ?? ['other item', 'other items'];
    leftOut.push({ why: `${count === 1 ? `it is a ${one}` : `they are ${many}`}, not calendar events`, count });
  }
  const report: ImportReport = { added, already, leftOut };
  if (zoneUnknown) report.zoneUnknown = zoneUnknown;
  if (firstDayOnly) report.firstDayOnly = firstDayOnly;
  return { list, report };
}

/** How many of each part besides events and time zones a calendar file holds at its top level (to-dos and the like). */
function otherParts(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  let depth = 0;
  for (const line of readLines(text)) {
    if (line.name === 'BEGIN') {
      const kind = line.value.trim().toUpperCase();
      if (depth === 1 && kind !== 'VEVENT' && kind !== 'VTIMEZONE') out[kind] = (out[kind] ?? 0) + 1;
      depth++;
    } else if (line.name === 'END') depth = Math.max(0, depth - 1);
  }
  return out;
}

/** The import report in a few plain sentences. */
export function importSummary(r: ImportReport): string[] {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const out = [r.added ? `${n(r.added, 'event')} added.` : 'No events added.'];
  if (r.already) out.push(`${n(r.already, 'event was', 'events were')} already in your calendar, so ${r.already === 1 ? 'it was' : 'they were'} left as ${r.already === 1 ? 'it is' : 'they are'}.`);
  for (const x of r.leftOut) out.push(`${n(x.count, 'item')} left out: ${x.why}.`);
  if (r.zoneUnknown) {
    const one = r.zoneUnknown === 1;
    out.push(`${n(r.zoneUnknown, 'event')} ${one ? 'names' : 'name'} a time zone this calendar does not know, so ${one ? 'its time is' : 'their times are'} shown as written, in your own time zone. Check ${one ? 'it' : 'them'} against the calendar ${one ? 'it' : 'they'} came from.`);
  }
  if (r.firstDayOnly) {
    const one = r.firstDayOnly === 1;
    out.push(`${n(r.firstDayOnly, 'event')} ${one ? 'repeats' : 'repeat'} in a way this calendar cannot show, so ${one ? 'it is' : 'they are'} shown on ${one ? 'its' : 'their'} first day only. The repeat is kept in the file.`);
  }
  return out;
}
