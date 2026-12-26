// My Projects' records and settings, and what it puts in the calendar. Kept apart from the window so the Panel's Focus
// tile and the tests can read them without loading the app.
//
// Projects live in Documents/Projects.json (a plain list a person can read), changed one record at a time through
// recordFile like the calendar. Nothing is ever deleted from it: a finished project moves to the Finished list, and a
// removed one is only hidden (marked removed) until it is put back. What
// is booked for a project is an ordinary calendar event carrying the project's id (X-TOMLINOS-PROJECT), so it shows in
// Calendar, in the Panel and in the reminders with nothing else to change; the project's past events, with their
// notes, are its log.
import { FsError, type FileSystem } from '../../fs/fs.ts';
import { jsonFile } from '../../shell/jsonfile.ts';
import { addDays, eventsShownOn, isDate, isTime, nextShowing, type CalEvent } from '../../core/ical.ts';

export const PROJECTS_PATH = '/Documents/Projects.json';
export const SETTINGS_PATH = '/System/projects.json';

export interface Project {
  uid: string;
  name: string;
  /** A web address, or ''. */
  site: string;
  notes: string;
  /** Starred: listed first, and on the Panel's Focus tile. */
  focus: boolean;
  /** On the Finished list (brought back any time). */
  finished: boolean;
  /** When it was added (ms since 1970). */
  created: number;
  /** Removed: hidden from every list, the Panel and the booking windows, never erased; put back from Removed projects. */
  removed?: boolean;
}

export interface ProjectSettings {
  /** HH:MM a new entry starts at. */
  time: string;
  /** How long a new entry lasts, in hours; 0: no end time. */
  hours: number;
  /** The day a new entry is on. */
  day: 'today' | 'tomorrow';
  /** Minutes before the start for the reminder; -1 none. */
  remind: number;
  /** The one-click buttons on every project, in order (at least one). */
  actions: string[];
}

/** The button whose entry is called just by the project's name. */
export const PLAIN_ACTION = 'Add to calendar';
export const DEFAULT_ACTIONS = [PLAIN_ACTION, 'Add new feature', 'Audit and review'];
export const DEFAULT_SETTINGS: ProjectSettings = { time: '09:00', hours: 0, day: 'tomorrow', remind: 0, actions: DEFAULT_ACTIONS };
export const MAX_ACTIONS = 12;
export const MAX_ACTION_LENGTH = 40;
const REMINDS = new Set([-1, 0, 5, 15, 30, 60, 1440]);
const UID = /^[\w-]{1,64}$/;

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** An id for a record typed in by hand with none (or one that cannot be used): made from what the record holds, so
 *  each read of the same file gives it the same id until a save writes it in. */
function idFor(raw: unknown): string {
  const s = JSON.stringify(raw) ?? '';
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return 'hand-' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** One record as it may be kept: anything else in it is dropped, anything missing filled in. null for no name, or no
 *  id unless `giveId` (reading the file: a record typed in by hand is given one rather than dropped). */
export function cleanProject(raw: unknown, giveId = false): Project | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const uid = typeof r.uid === 'string' && UID.test(r.uid) ? r.uid : giveId ? idFor(raw) : '';
  const name = text(r.name, 200).trim();
  if (!uid || !name) return null;
  const created = typeof r.created === 'number' && Number.isFinite(r.created) ? r.created : 0;
  return { uid, name, site: text(r.site, 500).trim(), notes: text(r.notes, 20000), focus: r.focus === true, finished: r.finished === true, created, ...(r.removed === true ? { removed: true } : {}) };
}

/** The file read record by record: each project with the record it came from, and the records the app cannot show
 *  (no name, a name that is not text, not a record at all) with where they stood, so a save writes them back as they
 *  were. */
function readProjects(textIn: string): { kept: { p: Project; raw: unknown }[]; other: { at: number; raw: unknown }[] } {
  const kept: { p: Project; raw: unknown }[] = [];
  const other: { at: number; raw: unknown }[] = [];
  if (!textIn.trim()) return { kept, other };
  let data: unknown;
  try {
    data = JSON.parse(textIn);
  } catch {
    throw new ProjectsDamaged();
  }
  if (!Array.isArray(data)) throw new FsError('Projects.json is not a list of projects. It was left as it is; open it in Light Notes to look.');
  const seen = new Map<string, { p: Project; raw: unknown }>();
  data.forEach((raw: unknown, at) => {
    const p = cleanProject(raw, true);
    if (!p) return void other.push({ at, raw });
    const same = seen.get(p.uid);
    // The very same record twice is one project. A different project with a taken id (two files merged by hand) is
    // kept under an id of its own, the same one every time the file is read, so it is not lost on the next write.
    if (same && JSON.stringify(same.p) === JSON.stringify(p)) {
      // Shown once; a copy that differs only in what the app does not show is still written back as it was.
      if (JSON.stringify(same.raw) !== JSON.stringify(raw)) other.push({ at, raw });
      return;
    }
    if (same) {
      let n = 2;
      const room = (k: number) => p.uid.slice(0, 64 - String(k).length - 1) + '-' + k;
      while (seen.has(room(n))) n++;
      p.uid = room(n);
    }
    const item = { p, raw };
    seen.set(p.uid, item);
    kept.push(item);
  });
  return { kept, other };
}

/** Projects.json cannot be read as JSON (cut short, half written, typed over by hand): it is left as it is. */
export class ProjectsDamaged extends FsError {
  constructor() {
    super('Projects.json in Documents is damaged (it may have been cut short), so My Projects cannot read it. It was left as it is and nothing was saved over it.');
  }
}

/**
 * The projects that can still be read from a damaged Projects.json: each whole record ("{...}") in it, in order, as
 * reading a whole file would give them (the same record twice is one). Braces inside quoted text are skipped.
 */
export function mendProjects(textIn: string): Project[] {
  const raws: unknown[] = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < textIn.length; i++) {
    const c = textIn[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' && depth++ === 0) start = i;
    else if (c === '}' && depth > 0 && --depth === 0) {
      try {
        raws.push(JSON.parse(textIn.slice(start, i + 1)));
      } catch {
        // Not a whole record.
      }
    }
  }
  return parseProjects(JSON.stringify(raws));
}

/** The file's projects. A file that is not a list (damaged, or something else) throws, so it is never saved over. */
export function parseProjects(textIn: string): Project[] {
  return readProjects(textIn).kept.map(k => k.p);
}

/**
 * The file's text for `list`. Given the file as it was read (`previous`), nothing in it is lost: a record the app cannot
 * show is written back as it was, where it stood; fields the app does not know stay on their project; notes longer
 * than the app edits stay whole while they are not changed.
 */
export function writeProjects(list: Project[], previous: string | null = null): string {
  let before: ReturnType<typeof readProjects> = { kept: [], other: [] };
  try {
    if (previous !== null) before = readProjects(previous);
  } catch {
    // A file that cannot be read is never saved over (recordFile refuses before this); nothing to carry through.
  }
  const raws = new Map(before.kept.map(k => [k.p.uid, k.raw]));
  const out: unknown[] = [];
  for (const item of list) {
    const p = cleanProject(item);
    if (!p) continue;
    const raw = raws.get(p.uid);
    if (!raw || typeof raw !== 'object') {
      out.push(p);
      continue;
    }
    const r = raw as Record<string, unknown>;
    const notes = typeof r.notes === 'string' && r.notes.length > p.notes.length && r.notes.slice(0, p.notes.length) === p.notes && p.notes.length === 20000 ? r.notes : p.notes;
    const merged: Record<string, unknown> = { ...r, ...p, notes };
    // Put back: the mark read from the file goes too.
    if (!p.removed) delete merged.removed;
    out.push(merged);
  }
  for (const { at, raw } of before.other) out.splice(Math.min(at, out.length), 0, raw);
  return JSON.stringify(out, null, 1) + '\n';
}

export function newProject(name: string, site: string, notes: string, now = Date.now()): Project {
  return { uid: crypto.randomUUID(), name: name.trim().slice(0, 200), site: site.trim().slice(0, 500), notes: notes.slice(0, 20000), focus: false, finished: false, created: now };
}

/** Starred first; otherwise as added. Finished ones are a separate list. */
export function sortProjects(list: Project[]): Project[] {
  return [...list].sort((a, b) => Number(b.focus) - Number(a.focus));
}

/** A site as a link: "example.com" becomes https://example.com; anything that is not a web address, null. */
export function siteHref(site: string): string | null {
  const s = site.trim();
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    const web = u.protocol === 'https:' || u.protocol === 'http:';
    return web && (u.hostname.includes('.') || u.hostname === 'localhost') ? u.href : null;
  } catch {
    return null;
  }
}

/** The action list as it may be kept: trimmed, no blanks, each once (whatever the capitals), at least the defaults. */
export function cleanActions(raw: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(raw)) {
    for (const v of raw) {
      const s = typeof v === 'string' ? v.trim().slice(0, MAX_ACTION_LENGTH) : '';
      if (s && !out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
      if (out.length >= MAX_ACTIONS) break;
    }
  }
  return out.length ? out : [...DEFAULT_ACTIONS];
}

export function cleanSettings(raw: unknown): ProjectSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const hours = typeof r.hours === 'number' && Number.isFinite(r.hours) && r.hours > 0 && r.hours <= 24 ? Math.max(0.25, Math.round(r.hours * 4) / 4) : 0;
  return {
    time: typeof r.time === 'string' && isTime(r.time) ? r.time : DEFAULT_SETTINGS.time,
    hours,
    day: r.day === 'today' ? 'today' : 'tomorrow',
    remind: typeof r.remind === 'number' && REMINDS.has(r.remind) ? r.remind : DEFAULT_SETTINGS.remind,
    actions: cleanActions(r.actions),
  };
}

/** The person's settings; none kept, or damaged, reads as the defaults. `strict` (before a change): a read that failed
 *  for another reason (the server out of reach) throws, so the change is not saved over settings that are kept. */
const settingsFile = (fs: FileSystem) =>
  jsonFile<ProjectSettings>(fs, SETTINGS_PATH, raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? cleanSettings(raw) : null), () => cleanSettings({}));

export function readSettings(fs: FileSystem, strict = false): Promise<ProjectSettings> {
  return strict ? settingsFile(fs).read() : settingsFile(fs).load();
}

/** The settings a person picks one value for, in words. */
const SETTING_WORDS: [Exclude<keyof ProjectSettings, 'actions'>, string][] = [['time', 'the default time'], ['hours', 'the default hours'], ['day', 'the day'], ['remind', 'the reminder']];

/** A setting this window changed was changed to something else in another window after this one read it. */
export class SettingsClash extends FsError {
  readonly fields: string[];
  constructor(fields: string[]) {
    super(`${andList(fields).replace(/^t/, 'T')} ${fields.length > 1 ? 'were' : 'was'} changed in another window after you opened the settings, so your settings were not saved yet.`);
    this.fields = fields;
  }
}

/** "a", "a and b", "a, b and c". */
export function andList(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * Keeps what this window changed, made on the settings as kept now: `base` is what the window read, `next` what it
 * shows. A field it did not change keeps another window's value, and buttons added or taken away elsewhere stay so.
 */
export function saveSettings(fs: FileSystem, base: ProjectSettings, next: ProjectSettings, keep?: 'mine' | 'theirs'): Promise<ProjectSettings> {
  return settingsFile(fs).change(now => {
    // Changed here and, to something else, in another window since this one read them: asked about (SettingsClash),
    // unless `keep` says which side the person chose.
    const clashes = SETTING_WORDS.filter(([k]) => next[k] !== base[k] && now[k] !== base[k] && now[k] !== next[k]);
    if (clashes.length && !keep) throw new SettingsClash(clashes.map(([, words]) => words));
    const theirs = new Set<keyof ProjectSettings>(keep === 'theirs' ? clashes.map(([k]) => k) : []);
    const pick = <K extends keyof ProjectSettings>(k: K) => (next[k] !== base[k] && !theirs.has(k) ? next[k] : now[k]);
    // This window's buttons in its own order, less any another window took away, plus any another window added.
    const theirsAdded = now.actions.filter(a => !base.actions.includes(a) && !next.actions.includes(a));
    const theirsRemoved = new Set(base.actions.filter(a => !now.actions.includes(a)));
    const actions = [...next.actions.filter(a => !theirsRemoved.has(a)), ...theirsAdded];
    return cleanSettings({ time: pick('time'), hours: pick('hours'), day: pick('day'), remind: pick('remind'), actions });
  });
}

/** Writes these settings whole (over the copy there now). */
export function writeSettings(fs: FileSystem, settings: ProjectSettings): Promise<ProjectSettings> {
  return settingsFile(fs).change(() => cleanSettings(settings));
}

/** Moves the action at `from` by `by` places (-1 up, +1 down); unchanged at an end. */
export function moveAction(list: string[], from: number, by: number): string[] {
  const to = from + by;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Removes the action at `at`, unless it is the last one left (null then: at least one button stays). */
export function removeAction(list: string[], at: number): string[] | null {
  if (list.length <= 1) return null;
  return list.filter((_, i) => i !== at);
}

/** Why an action name cannot be used, or null. */
export function actionProblem(list: string[], name: string, at = -1): string | null {
  const s = name.trim();
  if (!s) return 'Give the button a name.';
  if (s.length > MAX_ACTION_LENGTH) return `Keep the name to ${MAX_ACTION_LENGTH} letters or fewer.`;
  if (list.some((x, i) => i !== at && x.toLowerCase() === s.toLowerCase())) return `There is a “${s}” button already.`;
  return null;
}

/** What a one-click entry is called: "Add new feature: Word upgrade", or just the name for Add to calendar. */
export function entryTitle(action: string, project: Pick<Project, 'name'>): string {
  return action.trim().toLowerCase() === PLAIN_ACTION.toLowerCase() ? project.name : `${action.trim()}: ${project.name}`;
}

/** The entry's title without the project's name on it, for a line that already says which project ('' for a plain
 *  Add to calendar entry, which is just the name). */
export function shortTitle(e: Pick<CalEvent, 'title'>, p: Pick<Project, 'name'>, actions: readonly string[] = DEFAULT_ACTIONS): string {
  if (e.title === p.name) return '';
  const tail = `: ${p.name}`;
  if (e.title.endsWith(tail)) return e.title.slice(0, -tail.length);
  // Booked before the project was renamed ("Add new feature: Old name"): still read as the button that booked it.
  const lower = e.title.toLowerCase();
  const action = actions.find(a => a.toLowerCase() !== PLAIN_ACTION.toLowerCase() && lower.startsWith(a.toLowerCase() + ': '));
  return action ? e.title.slice(0, action.length) : e.title;
}

/** The day a new entry starts on by default. */
export const defaultDay = (settings: ProjectSettings, today: string): string => (settings.day === 'today' ? today : addDays(today, 1));

/** HH:MM `hours` after `start`, or null when that would pass midnight. */
export function endAfter(start: string, hours: number): string | null {
  const [h, m] = start.split(':').map(Number);
  const total = h * 60 + m + Math.round(hours * 60);
  if (total >= 24 * 60) return null;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export interface EntryForm {
  title: string;
  day: string;
  allDay: boolean;
  start: string;
  /** '' or a number of hours as typed. */
  hours: string;
  daily: boolean;
  /** 0 (Run for not ticked), or 2 and up: that many days in a row. NaN when ticked with no number in the box. */
  runDays: number;
  remind: number;
  notes: string;
  where?: string;
  project?: string;
}

export const MAX_RUN_DAYS = 366;

/** The calendar event a filled-in window makes, or the reason it cannot be saved (a sentence for the person). */
export function entryFrom(form: EntryForm, uid: string = crypto.randomUUID()): CalEvent | string {
  const title = form.title.trim();
  if (!title) return 'Say what it is (the “What” box is empty).';
  if (!isDate(form.day)) return 'Choose a day.';
  let start = '';
  let end = '';
  let endDate = '';
  if (!form.allDay) {
    if (!isTime(form.start)) return 'Choose a start time, or tick All day.';
    start = form.start;
    const hoursText = form.hours.trim();
    if (hoursText) {
      const hours = Number(hoursText);
      if (!Number.isFinite(hours) || hours <= 0 || hours > 24) return 'Hours must be a number above 0, such as 1 or 2.5 (or leave it empty).';
      if (Math.round(hours * 60) < 1) return 'Hours must be at least one minute (such as 0.25 for a quarter of an hour), or leave it empty.';
      const e = endAfter(start, hours);
      const [sh, sm] = start.split(':').map(Number);
      if (e) end = e;
      // Ending exactly at midnight is allowed: it ends at 00:00 on the next day.
      else if (sh * 60 + sm + Math.round(hours * 60) === 24 * 60) {
        end = '00:00';
        endDate = addDays(form.day, 1);
      } else return `${hoursText} hours from ${start} runs past midnight. Choose fewer hours, an earlier time, or leave Hours empty.`;
    }
  }
  // Run for is ticked whenever runDays is not 0 (an empty or unreadable number box comes as NaN, and is said).
  const runFor = form.runDays !== 0;
  if (form.daily && runFor) return 'Choose Repeat daily or Run for days, not both.';
  if (runFor && (!Number.isInteger(form.runDays) || form.runDays < 2 || form.runDays > MAX_RUN_DAYS)) return `Run for: choose 2 to ${MAX_RUN_DAYS} days.`;
  const event: CalEvent = {
    uid,
    title: title.slice(0, 500),
    date: form.day,
    start,
    end,
    notes: form.notes.replace(/\s+$/, '').slice(0, 20000),
    repeat: form.daily || form.runDays ? 'daily' : 'none',
    remind: REMINDS.has(form.remind) ? form.remind : -1,
  };
  if (endDate) event.endDate = endDate;
  if (form.runDays) event.count = form.runDays;
  const where = form.where?.trim();
  if (where) event.where = where.slice(0, 500);
  if (form.project) event.project = form.project;
  return event;
}

/** A project's events: those still to come (with the day each next shows) and those already past, newest first. */
export function projectEntries(events: CalEvent[], projectUid: string, today: string): { coming: Array<{ event: CalEvent; next: string }>; past: CalEvent[] } {
  // A cancelled event (STATUS:CANCELLED in the file) is kept in the calendar but did not happen: it is not listed.
  const mine = events.filter(e => e.project === projectUid && !e.cancelled);
  const coming = mine.flatMap(event => {
    let next = nextShowing(event, today);
    // One that began earlier and is still running today (a visit over several days) is under way, not only past.
    if ((next === null || next > today) && eventsShownOn([event], today).length) next = today;
    return next ? [{ event, next }] : [];
  }).sort((a, b) => a.next.localeCompare(b.next) || (a.event.start || '').localeCompare(b.event.start || ''));
  // Past: began before today (a repeat still running is in both lists: it began earlier and shows again).
  const past = mine.filter(e => e.date < today).sort((a, b) => b.date.localeCompare(a.date) || (b.start || '').localeCompare(a.start || ''));
  return { coming, past };
}

/** "HH:MM" on this computer's clock, as event times are written. */
export const clockTime = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * The time here of an entry's showing on `day`, as Calendar and the Today tile give it: for a repeat written in another
 * time zone, that day's (a clock change there moves it), not its first showing's. '' for an all-day entry.
 */
export function startOn(e: CalEvent, day: string): string {
  return eventsShownOn([e], day)[0]?.start ?? e.start;
}

/**
 * The next thing booked for a project, for its row: the soonest showing on or after today; null when none. Given the
 * time now ("HH:MM"), a showing today that is already over is passed by (a repeat goes on to its next day).
 */
export function nextFor(events: CalEvent[], projectUid: string, today: string, now?: string): { event: CalEvent; next: string } | null {
  const { coming } = projectEntries(events, projectUid, today);
  if (!now) return coming[0] ?? null;
  // Over today: it has a time, does not run on past today, and its end (or, with none, its start) has come.
  const over = (e: CalEvent) => !!e.start && !(e.endDate && e.endDate > today) && (e.end || e.start) <= now;
  const left = coming.flatMap(c => {
    if (c.next !== today || !over(c.event)) return [c];
    const later = nextShowing(c.event, addDays(today, 1));
    return later ? [{ event: c.event, next: later }] : [];
  });
  left.sort((a, b) => a.next.localeCompare(b.next) || (a.event.start || '').localeCompare(b.event.start || ''));
  return left[0] ?? null;
}
