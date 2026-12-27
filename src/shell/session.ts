// What the desktop remembers between visits: the wallpaper, where desktop icons sit, how each folder is shown, and
// where each app's window was last. One small JSON file in the hidden System folder. Every field is checked on the
// way in, so a damaged or hand-edited file falls back to defaults field by field instead of breaking the desktop.
// Nothing here lists files the person has opened: window prefs are per app, and a folder's view prefs are capped.
import { FsError, type FileSystem } from '../fs/fs.ts';
import { changeFile, keepDamaged, readOrMissing } from './jsonfile.ts';

export type Wallpaper = { kind: 'colour'; value: string } | { kind: 'picture'; path: string };
/** The colour scheme: Xfce (Greybird, as Debian's Xfce ships it; the default), the blue original, olive green, silver or dark. */
export type Theme = 'blue' | 'olive' | 'silver' | 'dark' | 'xfce' | 'glass' | 'flat';
export const THEMES: Array<{ id: Theme; name: string }> = [
  { id: 'xfce', name: 'Standard (Xfce)' },
  { id: 'glass', name: 'Glass' },
  { id: 'flat', name: 'Flat' },
  { id: 'blue', name: 'Classic blue' },
  { id: 'olive', name: 'Olive green' },
  { id: 'silver', name: 'Silver' },
  { id: 'dark', name: 'Dark' },
];
export type SortKey = 'name' | 'size' | 'type' | 'date';
export interface ViewPrefs {
  view: 'icons' | 'list';
  sort: SortKey;
  desc: boolean;
}
export interface WindowPrefs {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** How the Recycle Bin looks after itself. Set by the person in Settings. */
export interface BinSettings {
  /** 'days': delete items after `days` days; 'daily': delete everything deleted before today; 'never'. */
  clear: 'days' | 'daily' | 'never';
  days: number;
  /** Deleting one item bigger than this asks first and then deletes it for good instead of binning it. */
  limitMb: number;
}
export const BIN_LIMIT_MIN_MB = 50;
export const BIN_LIMIT_MAX_MB = 4096;
export const BIN_DAYS_MAX = 365;
export const defaultBin = (): BinSettings => ({ clear: 'days', days: 30, limitMb: 100 });

/** The screensaver and lock, set by the person in My account. Kept with their files, so it follows them to any device. */
export interface LockSettings {
  /** Minutes without a touch, click or key before the screensaver; 0 = never by itself. */
  idle: number;
  /** The reader is a book open at a page, with "Log in for more" as the way back (auth/lock.ts). */
  saver: 'sheet' | 'reader' | 'clock' | 'blank';
  /**
   * The person picked the screensaver themselves. Settings saved before the Reader became the default carry the old
   * default (the spreadsheet) without this mark, and are read as the Reader.
   */
  chosen?: boolean;
  /** Lock when the screensaver shows (needs sign-in on the server). */
  lock: boolean;
  /** Escape twice, quickly, shows the spreadsheet screensaver and locks at once. */
  panic: boolean;
  /** The lock and sign-out keys written small on the desktop background (off: it tells passers-by what this is). */
  hint?: boolean;
  /**
   * How the lock screen looks to someone passing: default (TOMLIN OS, the person's name), plain (no name at all: "Session
   * timed out"), or custom (the person's own words, below).
   */
  look: 'default' | 'plain' | 'custom';
  /** The custom look's words: heading, the user name and password labels, the button. */
  words: LockWords;
  /** The disguise spreadsheet: what kind of work it shows, and its title ('' = the kind's usual title). */
  sheet: { kind: SheetKind; title: string };
}
export interface LockWords {
  title: string;
  user: string;
  pass: string;
  button: string;
}
export type SheetKind = 'budget' | 'stock' | 'timesheet' | 'sales';
export const SHEET_KINDS: Array<{ id: SheetKind; name: string; title: string }> = [
  { id: 'budget', name: 'Quarterly budget', title: 'Q3 Budget' },
  { id: 'stock', name: 'Stock list', title: 'Stock list' },
  { id: 'timesheet', name: 'Timesheet', title: 'Timesheet' },
  { id: 'sales', name: 'Sales report', title: 'Sales report' },
];
export const defaultWords = (): LockWords => ({ title: 'Sign in', user: 'Username', pass: 'Password', button: 'Continue' });
/** The longest custom word or title: a lock screen heading, not a paragraph. */
export const LOCK_WORDS_MAX = 40;
export const IDLE_CHOICES = [1, 2, 5, 10, 15, 30, 60, 0];
// The panic key is off until the person turns it on: two quick Escapes are easy to press by accident, and a
// spreadsheet appearing out of nowhere looked like a fault.
export const defaultLock = (): LockSettings => ({ idle: 10, saver: 'reader', lock: true, panic: false, look: 'default', words: defaultWords(), sheet: { kind: 'budget', title: '' } });

export interface SessionData {
  v: 1;
  bin: BinSettings;
  lock: LockSettings;
  wallpaper: Wallpaper;
  theme: Theme;
  /** Calendar reminders due at or before this moment (ms) have been shown, so a reload or another tab does not repeat them. */
  remindedUntil: number;
  /** Desktop icon cells, keyed "name:<name>" (an id changes with every save); a rename on the desktop carries the place over. */
  icons: Record<string, [number, number]>;
  views: Record<string, ViewPrefs>;
  windows: Record<string, WindowPrefs>;
  /** Apps pinned to the Start menu, in order; null = the starting set (startgroups.ts). */
  pinned: string[] | null;
  /** Chat › Agents conversations not changed for this many days are deleted for good (Settings); 0 = kept. */
  aiHistoryDays: number;
}

/** The choices for clearing AI chats (Settings): never, or after 3, 7 or 30 days. */
export const AI_HISTORY_CHOICES = [0, 3, 7, 30];

export const SESSION_PATH = '/System/session.json';
export const DEFAULT_COLOUR = '#3a6ea5';
export const MAX_VIEWS = 200;
export const MAX_ICONS = 2000;

export const WALLPAPER_COLOURS: Array<{ name: string; value: string }> = [
  { name: 'Blue', value: DEFAULT_COLOUR },
  { name: 'Teal', value: '#2f7f86' },
  { name: 'Green', value: '#4b7f4f' },
  { name: 'Slate', value: '#4d5b6b' },
  { name: 'Plum', value: '#75507b' },
  { name: 'Charcoal', value: '#2b2f36' },
];

const SORT_KEYS: SortKey[] = ['name', 'size', 'type', 'date'];
const COLOUR = /^#[0-9a-f]{6}$/i;

export function defaultSession(): SessionData {
  return { v: 1, bin: defaultBin(), lock: defaultLock(), wallpaper: { kind: 'colour', value: DEFAULT_COLOUR }, theme: 'xfce', remindedUntil: 0, icons: {}, views: {}, windows: {}, pinned: null, aiHistoryDays: 0 };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

export function parseSession(raw: unknown): SessionData {
  const session = defaultSession();
  if (!isObject(raw)) return session;

  if (isObject(raw.bin)) {
    const b = raw.bin;
    if (b.clear === 'days' || b.clear === 'daily' || b.clear === 'never') session.bin.clear = b.clear;
    if (isInt(b.days, 1, BIN_DAYS_MAX)) session.bin.days = b.days;
    if (isInt(b.limitMb, BIN_LIMIT_MIN_MB, BIN_LIMIT_MAX_MB)) session.bin.limitMb = b.limitMb;
  }

  if (isObject(raw.lock)) {
    const l = raw.lock;
    if (typeof l.idle === 'number' && IDLE_CHOICES.includes(l.idle)) session.lock.idle = l.idle;
    if (l.chosen === true) session.lock.chosen = true;
    if (l.saver === 'sheet' || l.saver === 'reader' || l.saver === 'clock' || l.saver === 'blank') session.lock.saver = l.saver === 'sheet' && l.chosen !== true ? 'reader' : l.saver;
    if (typeof l.lock === 'boolean') session.lock.lock = l.lock;
    if (typeof l.panic === 'boolean') session.lock.panic = l.panic;
    if (l.hint === true) session.lock.hint = true;
    if (l.look === 'default' || l.look === 'plain' || l.look === 'custom') session.lock.look = l.look;
    const word = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, LOCK_WORDS_MAX) : '');
    if (isObject(l.words)) {
      for (const k of ['title', 'user', 'pass', 'button'] as const) session.lock.words[k] = word(l.words[k]) || session.lock.words[k];
    }
    if (isObject(l.sheet)) {
      if (SHEET_KINDS.some(k => k.id === (l.sheet as { kind?: unknown }).kind)) session.lock.sheet.kind = (l.sheet as { kind: SheetKind }).kind;
      session.lock.sheet.title = word((l.sheet as { title?: unknown }).title);
    }
  }

  const wp = raw.wallpaper;
  if (isObject(wp)) {
    if (wp.kind === 'colour' && typeof wp.value === 'string' && COLOUR.test(wp.value)) {
      session.wallpaper = { kind: 'colour', value: wp.value.toLowerCase() };
    } else if (wp.kind === 'picture' && typeof wp.path === 'string' && wp.path.startsWith('/') && wp.path.length < 1024) {
      session.wallpaper = { kind: 'picture', path: wp.path };
    }
  }

  if (THEMES.some(t => t.id === raw.theme)) session.theme = raw.theme as Theme;
  // A mark dated ahead (beyond a minute) would silence every reminder until then: taken as none.
  if (typeof raw.remindedUntil === 'number' && Number.isFinite(raw.remindedUntil) && raw.remindedUntil >= 0 && raw.remindedUntil <= Date.now() + 60000) session.remindedUntil = raw.remindedUntil;

  if (isObject(raw.icons)) {
    for (const [id, cell] of Object.entries(raw.icons).slice(0, MAX_ICONS)) {
      if (Array.isArray(cell) && cell.length === 2 && isInt(cell[0], 0, 500) && isInt(cell[1], 0, 500)) {
        session.icons[id] = [cell[0], cell[1]];
      }
    }
  }

  if (isObject(raw.views)) {
    for (const [path, prefs] of Object.entries(raw.views).slice(-MAX_VIEWS)) {
      if (!isObject(prefs)) continue;
      session.views[path] = {
        view: prefs.view === 'list' ? 'list' : 'icons',
        sort: SORT_KEYS.includes(prefs.sort as SortKey) ? (prefs.sort as SortKey) : 'name',
        desc: prefs.desc === true,
      };
    }
  }

  if (isObject(raw.windows)) {
    for (const [app, box] of Object.entries(raw.windows).slice(0, 50)) {
      if (isObject(box) && isInt(box.x, -5000, 20000) && isInt(box.y, -5000, 20000) && isInt(box.w, 100, 20000) && isInt(box.h, 60, 20000)) {
        session.windows[app] = { x: box.x, y: box.y, w: box.w, h: box.h };
      }
    }
  }

  if (Array.isArray(raw.pinned)) {
    // App ids: the desktop's own (letters) and the App Store's, which may hold digits after the first letter (tetris2).
    session.pinned = [...new Set(raw.pinned.filter((id): id is string => typeof id === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(id)))].slice(0, 40);
  }
  if (typeof raw.aiHistoryDays === 'number' && AI_HISTORY_CHOICES.includes(raw.aiHistoryDays)) session.aiHistoryDays = raw.aiHistoryDays;
  return session;
}

/**
 * The pinned apps to write when this page changed them: as this page has them, unless another tab or device changed
 * them since this page read them; then theirs, less the apps unpinned here, plus the apps pinned here, so both tabs'
 * pins are kept. (`base` null: this page started from the starting set, so what it took away is not known: its list.)
 */
function mergePinned(base: string[] | null, mine: string[] | null, theirs: string[] | null): string[] | null {
  if (!base || !mine || !theirs || JSON.stringify(theirs) === JSON.stringify(base)) return mine;
  const added = mine.filter(id => !base.includes(id));
  const kept = theirs.filter(id => mine.includes(id) || !base.includes(id));
  return [...kept, ...added.filter(id => !kept.includes(id))].slice(0, 40);
}

export class Session {
  /** The settings as they are now, unwatched: what is read and written here. */
  private raw: SessionData = defaultSession();
  /** The same settings, watched: a setting given a new value through it is noted in `changedHere`, even if later set back. */
  private watched: SessionData = this.watch(this.raw);
  /**
   * Settings (as Session.parts names them: "theme", "lock.idle", or "lock" for the whole group) given a new value here
   * since they were last written. Without this, one changed and then changed back to what this page read (Glass, then
   * Standard again) looked unchanged, and another tab's choice (Dark) was kept over the person's last click.
   */
  private changedHere = new Set<string>();

  get data(): SessionData {
    return this.watched;
  }

  set data(value: SessionData) {
    this.raw = value;
    this.watched = this.watch(value);
  }

  /** The settings, with each top-level setting and each field of a group noted in `changedHere` when given a new value. */
  private watch(data: SessionData): SessionData {
    const changed = () => this.changedHere;
    const groups = new Map<object, object>();
    const note = (target: Record<string, unknown>, key: string | symbol, value: unknown, name: string) => {
      if (typeof key === 'string' && JSON.stringify(target[key]) !== JSON.stringify(value)) changed().add(name);
    };
    const group = (name: string, inner: Record<string, unknown>) =>
      new Proxy(inner, {
        set: (t, k, v) => (note(t, k, v, `${name}.${String(k)}`), Reflect.set(t, k, v)),
        deleteProperty: (t, k) => (typeof k === 'string' && k in t && changed().add(`${name}.${k}`), Reflect.deleteProperty(t, k)),
      });
    return new Proxy(data as unknown as Record<string, unknown>, {
      get: (t, k) => {
        const v = t[k as string];
        if (typeof k !== 'string' || k === 'wallpaper' || !isObject(v)) return v;
        // One watcher per group object, so data.icons === data.icons.
        if (!groups.has(v)) groups.set(v, group(k, v));
        return groups.get(v);
      },
      set: (t, k, v) => (note(t, k, v, String(k)), Reflect.set(t, k, v)),
      deleteProperty: (t, k) => (typeof k === 'string' && k in t && changed().add(k), Reflect.deleteProperty(t, k)),
    }) as unknown as SessionData;
  }

  private fs: FileSystem;
  private timer = 0;
  private waiting = false;
  /** A one-off choice (touchSoon, saveNow) waits to be written; and how many writes carrying one are on their way. */
  private oneOffWaiting = false;
  private oneOffOut = 0;
  private loaded = false;
  /** Why the settings kept could not be read at the start (not "none yet"): nothing is then saved over them. */
  private unread: unknown = null;
  private saving: Promise<void> = Promise.resolve();
  /** The session has ended (the sign-in screen shows): changes wait, and are written only if the same person comes back. */
  private held = false;
  /** Called with the reason when saving fails, so the person is told once instead of every attempt. */
  onSaveError: (error: unknown) => void = () => {};
  /** The last write was refused (or could not be made): what waits on a flush can tell "Saved." from not saved. */
  saveFailed = false;

  constructor(fs: FileSystem) {
    this.fs = fs;
  }

  async load(): Promise<void> {
    this.data = defaultSession();
    this.changedHere.clear();
    this.unread = null;
    try {
      // A damaged file starts from the defaults too; the next save keeps it under another name first (setAside).
      this.data = parseSession(JSON.parse(await this.fs.readText(SESSION_PATH)));
    } catch (error) {
      // None yet: the defaults, kept on the first change. One that is there but could not be read (the server out of
      // reach, say): the defaults for this page only, never saved over the person's real settings.
      if (!(error instanceof FsError) && !(error instanceof SyntaxError)) this.unread = error;
    }
    this.base = Session.parts(this.raw);
    this.loaded = true;
  }

  /**
   * Each setting as text, to tell which ones this page has changed since it read or wrote them. A setting that is a group
   * (the lock settings, the bin's, each icon's place, each folder's view, each app's window) is listed field by field, as
   * "lock.idle", so two tabs changing different fields of one group keep both changes instead of the last undoing the first.
   * The background is one setting, not fields: a colour chosen over another tab's picture must not keep that picture.
   */
  private static parts(data: SessionData): Record<string, string> {
    const parts: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
      if (isObject(v) && k !== 'wallpaper') for (const [field, value] of Object.entries(v)) parts[`${k}.${field}`] = JSON.stringify(value);
      else parts[k] = JSON.stringify(v);
    }
    return parts;
  }

  /** The settings as this page last read or wrote them. */
  private base: Record<string, string> = {};

  /**
   * Marks the session changed by something that comes in bursts (dragging icons, sizing windows, a folder's cells): it
   * is written a moment later (800 ms), once, however many changes come in between. Never asks before the page is left.
   */
  touch(): void {
    if (!this.loaded) return;
    this.waiting = true;
    // A one-off choice already waiting keeps its earlier moment: a burst never holds it back.
    if (this.oneOffWaiting && this.timer) return;
    this.schedule(800);
  }

  /**
   * Marks a one-off choice the person made (a pin, a colour, a list or a tick box): written soon (about 150 ms), and
   * until it is on the server the page asks before it is left or reloaded (see `unsavedChoice`).
   */
  touchSoon(): void {
    if (!this.loaded) return;
    this.waiting = true;
    this.oneOffWaiting = true;
    this.schedule(150);
  }

  /** A choice that decides what is deleted, or how the screen locks: written at once, and asked about on leaving until it is. */
  saveNow(): Promise<void> {
    if (!this.loaded) return this.saving;
    this.waiting = true;
    this.oneOffWaiting = true;
    return this.flush();
  }

  /** A one-off choice is still waiting to be written, or on its way: leaving the page now could lose it. */
  get unsavedChoice(): boolean {
    return this.loaded && (this.oneOffWaiting || this.oneOffOut > 0);
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      void this.flush();
    }, ms);
  }

  /** Writes a change that is still waiting for its moment (before the screen locks, when the server refuses writes). */
  flushWaiting(): Promise<void> {
    return this.waiting ? this.flush() : this.saving;
  }

  /**
   * On while the session has ended: nothing is written, so a change made just before is not lost to the refusal and is
   * never written into the account of someone else who signs in on this page. Off again writes what is waiting.
   */
  hold(on: boolean): void {
    this.held = on;
    if (!on && this.waiting) void this.flush();
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = 0;
    if (this.held) {
      this.waiting = this.loaded;
      return this.saving;
    }
    this.waiting = false;
    const oneOff = this.oneOffWaiting;
    this.oneOffWaiting = false;
    if (!this.loaded) return this.saving;
    if (this.unread) {
      const reason = this.unread instanceof Error ? ` (${this.unread.message})` : '';
      this.unread = null;
      this.loaded = false;
      this.saveFailed = true;
      this.onSaveError(new FsError(`Your desktop settings could not be read when this page opened${reason}, so changes made here are not kept, to avoid writing over them. Reload the page to read them again.`));
      return this.saving;
    }
    if (oneOff) this.oneOffOut++;
    this.saving = this.saving
      .then(() => this.write())
      .then(() => void (this.saveFailed = false), error => {
        this.saveFailed = true;
        this.onSaveError(error);
      })
      .finally(() => void (oneOff && this.oneOffOut--));
    return this.saving;
  }

  /**
   * Writes only the settings this page changed, on top of the file as it is now: another tab (or device) that changed
   * other settings meanwhile keeps its changes. Written over exactly the copy read, so a save in between is read again.
   */
  private async write(): Promise<void> {
    await this.fs.ensureFolder('/System', { hidden: true });
    const given = [...this.changedHere];
    this.changedHere.clear();
    try {
      await this.writeOver(given);
    } catch (error) {
      for (const k of given) this.changedHere.add(k);
      throw error;
    }
  }

  private async writeOver(given: string[]): Promise<void> {
    const done = await changeFile(this.fs, SESSION_PATH, async () => {
      const now = Session.parts(this.raw);
      const keys = [...new Set([...Object.keys(now), ...Object.keys(this.base)])];
      // Changed here, or (a field of a group) taken away here: an icon's place forgotten, a folder's view dropped; or
      // given a new value here and then set back to what was read (see `changedHere`): the person's last choice is this one.
      const mine = keys.filter(k => now[k] !== this.base[k] || given.some(g => g === k || k.startsWith(g + '.')));
      if (!mine.length) return { id: '', text: null, result: null };
      const entry = await this.fs.stat(SESSION_PATH);
      let theirs: SessionData = defaultSession();
      const unknown: Record<string, unknown> = {};
      // Its entry there but its record gone (store-check "missing"): nothing is left to keep, so the settings are
      // written again over that entry, from the defaults, instead of every save failing until a repair.
      const text = entry ? await readOrMissing(this.fs, SESSION_PATH, entry.id) : null;
      if (text !== null) {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
        // Damaged (cut short, or not settings at all): kept under another name first, and the person told, so the
        // theme, picture, pinned apps and lock settings in it are never written over by the defaults.
        if (isObject(raw)) {
          theirs = parseSession(raw);
          // Settings this version does not know (written by a newer one) are kept as they are.
          for (const [k, v] of Object.entries(raw)) if (!(k in theirs)) unknown[k] = v;
        } else await this.setAside(text);
      }
      const merged: Record<string, unknown> = { ...unknown, ...theirs };
      for (const k of mine) {
        const dot = k.indexOf('.');
        if (k === 'pinned') {
          merged.pinned = mergePinned(JSON.parse(this.base.pinned ?? 'null'), JSON.parse(now.pinned), theirs.pinned);
          continue;
        }
        if (dot < 0) {
          merged[k] = JSON.parse(now[k]);
          continue;
        }
        const [group, field] = [k.slice(0, dot), k.slice(dot + 1)];
        const fields: Record<string, unknown> = { ...(merged[group] as Record<string, unknown>) };
        if (k in now) fields[field] = JSON.parse(now[k]);
        else delete fields[field];
        merged[group] = fields;
      }
      const pinned = JSON.stringify(merged.pinned);
      return { id: entry?.id ?? '', text: JSON.stringify(merged), result: { mine, now, pinned } };
    }, { hidden: true });
    if (!done) return;
    for (const k of done.mine) {
      if (k in done.now) this.base[k] = done.now[k];
      else delete this.base[k];
    }
    // The pinned apps written may hold another tab's too: shown here as well, and the base for the next change.
    if (done.mine.includes('pinned') && done.pinned !== done.now.pinned) {
      this.raw.pinned = JSON.parse(done.pinned);
      this.base.pinned = done.pinned;
    }
  }

  /** Keeps a damaged settings file as /System/session.damaged-<date and time>.json and says so once. */
  private async setAside(text: string): Promise<void> {
    const name = await keepDamaged(this.fs, SESSION_PATH, text, true);
    this.onSaveError(new FsError(`Your desktop settings file was damaged. It is kept as ${name}, and your settings start again from the defaults.`));
  }

  /**
   * Takes up the Recycle Bin and AI-chat clearing rules as saved now (another tab or device may have changed them since
   * this page read them), unless this page has changed them itself and not yet saved. Run before anything is deleted by
   * those rules, so a page left open from before never deletes by an old rule. False when the rules to go by are not
   * known (the settings were never read here, or the saved ones could not be read now): nothing is deleted then.
   */
  async adoptClearingRules(): Promise<boolean> {
    if (!this.loaded) return false;
    let saved: SessionData;
    try {
      saved = parseSession(JSON.parse(await this.fs.readText(SESSION_PATH)));
    } catch (error) {
      // None saved yet: this page's own rules are the only ones. Any other failure (the server out of reach, the file
      // damaged): the rules saved now are unknown.
      return error instanceof FsError && !(await this.fs.exists(SESSION_PATH).catch(() => true));
    }
    const now = Session.parts(this.raw);
    const theirs = Session.parts(saved);
    const record = this.raw as unknown as Record<string, unknown>;
    for (const k of Object.keys(theirs)) {
      if (!(k.startsWith('bin.') || k === 'aiHistoryDays')) continue;
      if (now[k] !== this.base[k]) continue; // changed here, not yet saved: this page's choice stands
      if (k === 'aiHistoryDays') record.aiHistoryDays = saved.aiHistoryDays;
      else (this.raw.bin as unknown as Record<string, unknown>)[k.slice(4)] = (saved.bin as unknown as Record<string, unknown>)[k.slice(4)];
      this.base[k] = theirs[k];
    }
    return true;
  }

  /**
   * Takes up what Settings shows as saved now by another tab (the background, the Recycle Bin's rules and limit, the
   * AI-chat rule), when told the settings changed, so this tab does not keep the old ones until it is reloaded. A value
   * this page changed and has not yet saved stays this page's. Returns the settings that changed here ("wallpaper",
   * "bin.days"...), or null when the saved ones could not be read just now. Nothing is written.
   */
  async adoptSettings(): Promise<string[] | null> {
    if (!this.loaded) return null;
    let saved: SessionData;
    try {
      saved = parseSession(JSON.parse(await this.fs.readText(SESSION_PATH)));
    } catch {
      return null;
    }
    const now = Session.parts(this.raw);
    const theirs = Session.parts(saved);
    const record = this.raw as unknown as Record<string, unknown>;
    const taken: string[] = [];
    for (const k of Object.keys(theirs)) {
      if (!(k === 'wallpaper' || k.startsWith('bin.') || k === 'aiHistoryDays')) continue;
      if (now[k] !== this.base[k]) continue; // changed here, not yet saved: this page's choice stands
      if (now[k] === theirs[k]) {
        this.base[k] = theirs[k];
        continue;
      }
      if (k.startsWith('bin.')) (this.raw.bin as unknown as Record<string, unknown>)[k.slice(4)] = (saved.bin as unknown as Record<string, unknown>)[k.slice(4)];
      else record[k] = (saved as unknown as Record<string, unknown>)[k];
      this.base[k] = theirs[k];
      taken.push(k);
    }
    return taken;
  }

  setView(path: string, prefs: ViewPrefs): void {
    delete this.data.views[path];
    this.data.views[path] = prefs;
    const keys = Object.keys(this.data.views);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_VIEWS))) delete this.data.views[old];
    this.touchSoon();
  }

  viewFor(path: string): ViewPrefs {
    return this.data.views[path] ?? { view: 'icons', sort: 'name', desc: false };
  }
}
