// Recovery copies for an app's unsaved work, as CAD Draft keeps them: every two minutes, and at once when the page
// goes to the background, a window with changes not saved keeps a copy in the app's hidden folder, so a flat battery,
// a crash or a closed page loses two minutes at most. The copy goes once the work is saved or the window is closed on
// purpose; one left behind is offered by the app's next window. Each copy is two files: the work in a form the app
// opens again (`<id><ext>`), and a note of its name and where it came from (`<id>.note.json`). The note is written
// again every two minutes while the window is open, even when the work has not changed, so a window in another tab or
// on another device can tell a copy still in use (a fresh note) from one left behind, and offers only the latter.
// The Windows program (shell.native) has no hidden folders yet, so it keeps no copies.
import { h, on } from '../core/dom.ts';
import { serialQueue } from '../core/serial.ts';
import type { Entry } from '../fs/fs.ts';
import type { Shell } from './types.ts';

export const RECOVERY_MS = 2 * 60 * 1000;
/** A note written more recently than this belongs to a window still open somewhere (two keeps, and a slow background tab). */
export const IN_USE_MS = 5 * 60 * 1000;

/** The copies windows open now are keeping (in this page), which are not offered as left behind. */
const live = new Set<string>();

/**
 * Other tabs of this browser are asked which of some copies they are keeping (a message channel every tab of the
 * desktop listens on), so a copy a live tab keeps is never offered as left behind, while one whose page stopped (a
 * crash, a closed tab) is offered at once. Another device cannot be asked: see the note in offer().
 */
let channel: BroadcastChannel | null = null;
const answers = new Map<string, (held: string[]) => void>();
function tabs(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel('tomlinos-recovery');
  // (In Node, for the tests: the channel must not keep the process running.)
  (channel as unknown as { unref?: () => void }).unref?.();
  channel.onmessage = (event: MessageEvent) => {
    const m = event.data as { ask?: string; paths?: unknown; answer?: string; held?: unknown };
    if (typeof m?.ask === 'string' && Array.isArray(m.paths)) {
      const held = m.paths.filter((p): p is string => typeof p === 'string' && live.has(p));
      if (held.length) channel!.postMessage({ answer: m.ask, held });
    } else if (typeof m?.answer === 'string' && Array.isArray(m.held)) {
      answers.get(m.answer)?.(m.held.filter((p): p is string => typeof p === 'string'));
    }
  };
  return channel;
}

/** Which of these copies a window in another tab of this browser is keeping now (asked, with a short wait). */
export async function heldInOtherTabs(paths: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  const c = tabs();
  if (!c || !paths.length) return held;
  const id = Math.random().toString(36).slice(2);
  answers.set(id, list => list.forEach(p => held.add(p)));
  c.postMessage({ ask: id, paths });
  await new Promise(r => setTimeout(r, 300));
  answers.delete(id);
  return held;
}

/** This page keeps (or no longer keeps) the copy at `path`, for another tab's question. */
export function holdCopy(path: string): void {
  tabs();
  live.add(path);
}
export function releaseCopy(path: string): void {
  live.delete(path);
}

export interface RecoveryNote {
  /** The name the work had ("Budget.xlsx", "Untitled"). */
  label: string;
  /** The file it was opened from or last saved as, if any. */
  path: string | null;
}

export interface RecoveryOptions {
  /** The app to open a copy in (as shell.openApp knows it). */
  appId: string;
  /** Its hidden folder, such as "/System/sheet-recovery". */
  folder: string;
  /** The ending of a copy, such as ".sheet". */
  ext: string;
  /** The app's name and its work, for the offer: "The spreadsheet", "spreadsheet", "spreadsheets". */
  appName: string;
  one: string;
  many: string;
  /** True while the work has changes not saved. */
  unsaved(): boolean;
  /** Anything that changes when the work does (compared with Object.is), so an unchanged copy is not written again. */
  token(): unknown;
  /** The work as it is now, in the form the app opens from `<id><ext>`. */
  snapshot(): string | Uint8Array | Promise<string | Uint8Array>;
  /** Its name and where it came from, now. */
  note(): RecoveryNote;
  /** False when no copy can be kept now (too big to open again, say): the app says why; a copy kept before stays. */
  canKeep?(): boolean;
  /** The name shown for a copy whose note cannot be read (default "Untitled"). */
  untitled?: string;
}

export interface Recovery {
  /** True for a path that is one of this app's copies. */
  owns(path: string): boolean;
  /** This window opened a copy: it keeps that copy up to date from now on. The note says what it was. */
  adopt(path: string): Promise<RecoveryNote>;
  /** Keeps a copy now if the work changed since the last one (or drops the copy once the work is saved). */
  keep(): Promise<void>;
  /** The work was saved, or replaced on purpose: its copy is no longer needed. */
  drop(): void;
  /** Copies left behind by windows that stopped: offered to open or delete. `asked`: say so when there are none. */
  offer(asked: boolean, after?: { untouched: () => boolean; close: () => void }): Promise<void>;
}

const noteOf = (path: string, ext: string) => path.slice(0, -ext.length) + '.note.json';

/** The apps whose "not saved" offer is showing, per desktop. */
const offering = new WeakMap<object, Set<string>>();

export function createRecovery(shell: Shell, signal: AbortSignal, o: RecoveryOptions): Recovery {
  const off = !!shell.native;
  let mine: string | null = null;
  /** The note of `mine` is written. A page that stopped between the work and its note left a copy without one, and
   *  removing a file that is not there stops the whole remove: only what is there is removed. */
  let noteOn = false;
  let keptToken: unknown = Symbol('none');
  const keeping = serialQueue();
  /** When this window last wrote its copy's note. */
  let noted = 0;
  /** Copies that could not be written, one after another; said once (a toast) when it keeps happening. */
  let failures = 0;
  let told = false;

  function drop(): void {
    const p = mine;
    mine = null;
    keptToken = Symbol('none');
    if (!p) return;
    releaseCopy(p);
    const paths = noteOn ? [p, noteOf(p, o.ext)] : [p];
    noteOn = false;
    void shell.fs.remove(paths).catch(() => {
      // Left behind: the next window offers it, and it can be deleted there.
    });
  }

  async function writeNote(p: string): Promise<void> {
    await shell.fs.writeText(noteOf(p, o.ext), JSON.stringify({ label: o.note().label, path: o.note().path }), { hidden: true });
    if (mine === p) noteOn = true;
    noted = Date.now();
  }

  async function keepNow(): Promise<void> {
    if (off) return;
    /** True once a copy is being written: a failure before then is the app not ready yet, not a copy lost. */
    let writing = false;
    try {
      // Asked before the app has finished starting, these may throw: nothing is kept until it has.
      if (!o.unsaved()) {
        if (mine) drop();
        return;
      }
      if (o.canKeep && !o.canKeep()) return;
      const token = o.token();
      if (Object.is(token, keptToken)) {
        // Nothing new to keep: the note is written again instead (not on every call, so a keep straight after a keep
        // writes nothing), which tells other windows the copy is still in use.
        if (mine && Date.now() - noted >= RECOVERY_MS / 2) await writeNote(mine);
        return;
      }
      writing = true;
      await shell.fs.ensureFolder(o.folder, { hidden: true });
      if (!mine) {
        mine = `${o.folder}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}${o.ext}`;
        noteOn = false;
      }
      const p = mine;
      holdCopy(p);
      const data = await o.snapshot();
      // The work first, the note after: a page that closes in between leaves a copy that is still offered (by the
      // name "Untitled"), where note first could leave a note with no work beside it.
      if (typeof data === 'string') await shell.fs.writeText(p, data, { hidden: true });
      else await shell.fs.writeFile(p, data, { hidden: true });
      await writeNote(p);
      // Saved, replaced or closed while the copy was being written: it is not needed after all.
      if (mine !== p || !o.unsaved()) {
        releaseCopy(p);
        if (mine === p) mine = null;
        // One at a time: a drop meanwhile may have taken the work already, and the note must not be left behind.
        await shell.fs.remove([noteOf(p, o.ext)]).catch(() => {});
        await shell.fs.remove([p]).catch(() => {});
        return;
      }
      keptToken = token;
      failures = 0;
      told = false;
    } catch {
      // Not kept this time: tried again in two minutes. Failing again as well is said once, without stopping the work.
      if (writing && ++failures >= 2 && !told) {
        told = true;
        shell.toast(`${o.appName} could not keep a recovery copy of this ${o.one}: recovery copies are not being kept just now. Save to keep your work.`);
      }
    }
  }

  /** One copy at a time: a second call while one is being written waits for it, then looks again. */
  function keep(): Promise<void> {
    return keeping(keepNow);
  }

  async function adopt(path: string): Promise<RecoveryNote> {
    mine = path;
    noteOn = false;
    holdCopy(path);
    const untitled = o.untitled ?? 'Untitled';
    let note: RecoveryNote = { label: untitled, path: null };
    let raw: string | null = null;
    try {
      raw = await shell.fs.readText(noteOf(path, o.ext));
    } catch {
      // No note (or it cannot be read): opened as "Untitled".
    }
    if (raw !== null && mine === path) noteOn = true;
    try {
      const n = JSON.parse(raw ?? '') as { label?: unknown; path?: unknown };
      note = { label: typeof n.label === 'string' && n.label ? n.label : untitled, path: typeof n.path === 'string' && n.path ? n.path : null };
    } catch {
      // Opened as "Untitled".
    }
    // Written again as read, so it is fresh: a window offered the same copy a moment later does not open it too.
    void shell.fs.writeText(noteOf(path, o.ext), JSON.stringify(note), { hidden: true }).then(() => {
      noted = Date.now();
      if (mine === path) noteOn = true;
    }, () => {});
    return note;
  }

  async function offer(asked: boolean, after?: { untouched: () => boolean; close: () => void }): Promise<void> {
    // Two windows of one app opened together would each offer the same copies: one offer at a time per app.
    const showing = offering.get(shell) ?? new Set<string>();
    offering.set(shell, showing);
    if (showing.has(o.appId)) return;
    showing.add(o.appId);
    try {
      await offerNow(asked, after);
    } finally {
      showing.delete(o.appId);
    }
  }

  async function offerNow(asked: boolean, after?: { untouched: () => boolean; close: () => void }): Promise<void> {
    if (off) {
      if (asked) await shell.dialogs.alert('No recovery copies here', `${o.appName} keeps recovery copies on the desktop only, not in this program yet: Save keeps your work.`);
      return;
    }
    let left: Entry[] = [];
    let elsewhere = 0;
    let recent = 0;
    /** The names in the folder: a copy left without its note (the page stopped between the two) is deleted alone. */
    const there = new Set<string>();
    try {
      const entries = await shell.fs.list(o.folder, true);
      entries.forEach(e => there.add(e.name));
      const copies = entries.filter(e => e.kind === 'file' && e.name.endsWith(o.ext) && !live.has(`${o.folder}/${e.name}`));
      // A copy a window in another tab is keeping is not left behind, so it is not offered (opening it would make two
      // windows write over each other; Delete would destroy it).
      const held = await heldInOtherTabs(copies.map(e => `${o.folder}/${e.name}`));
      left = copies.filter(e => !held.has(`${o.folder}/${e.name}`));
      elsewhere = copies.length - left.length;
      // Another device cannot be asked. A copy whose note was written lately may be one a window there is keeping
      // (its note is written again every two minutes), or one whose page has just stopped: it is offered, saying so.
      const noteWritten = new Map(entries.filter(e => e.name.endsWith('.note.json')).map(e => [e.name, e.modified]));
      // A note dated more than that ahead was written by a clock that ran fast: it is not taken as lately.
      recent = left.filter(e => Math.abs(Date.now() - (noteWritten.get(noteOf(e.name, o.ext)) ?? 0)) < IN_USE_MS).length;
    } catch {
      // No folder yet: nothing was left behind.
    }
    if (!left.length) {
      if (asked && elsewhere) {
        await shell.dialogs.alert('Open in another window', `${elsewhere === 1 ? `A ${o.one} with unsaved changes is` : `${elsewhere} ${o.many} with unsaved changes are`} open in another window or tab (or on another device). Save there, or close that window, and the copy goes.`);
      } else if (asked) {
        await shell.dialogs.alert('Nothing to recover', `Every ${o.one} was saved or closed on purpose: there is no unsaved copy left behind.`);
      }
      return;
    }
    left.sort((a, b) => b.modified - a.modified);
    const lines: string[] = [];
    for (const e of left) {
      let name = o.untitled ?? 'Untitled';
      try {
        const n = JSON.parse(await shell.fs.readText(noteOf(`${o.folder}/${e.name}`, o.ext))) as { label?: unknown };
        if (typeof n.label === 'string' && n.label) name = n.label;
      } catch {
        // Shown as "Untitled"; opening it says what is wrong.
      }
      lines.push(`${name}: kept ${new Date(e.modified).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`);
    }
    const single = left.length === 1;
    const body = h('div', { class: 'recover-offer' },
      h('p', { class: 'dialog-text' }, `${o.appName} stopped before ${single ? `this ${o.one} was` : `these ${o.many} were`} saved (a flat battery, a crash, or the page was closed). The last copy kept of ${single ? 'it' : 'each'}:`),
      h('ul', { class: 'xlsx-list' }, ...lines.map(t => h('li', {}, t))),
      h('p', { class: 'dialog-detail' }, `${single ? 'It opens' : 'Each opens'} as not saved yet: Save asks where to keep it, so the file it came from stays as it was.`),
      recent ? h('p', { class: 'dialog-detail' }, `${single ? 'It was' : recent === 1 ? 'One of them was' : `${recent} of them were`} kept in the last few minutes. If ${recent === 1 ? 'it is' : 'they are'} still open on another device, choose Later: Delete would remove the copy that window is keeping.`) : null);
    const answer = await shell.dialogs.ask<'open' | 'delete' | null>({
      title: `${o.many[0].toUpperCase()}${o.many.slice(1)} not saved`,
      body,
      buttons: [{ label: single ? 'Open it' : 'Open them', value: 'open', primary: true }, { label: single ? 'Delete it' : 'Delete them', value: 'delete', danger: true }, { label: 'Later', value: null }],
      cancel: null,
    });
    if (answer === 'open') {
      const untouched = after?.untouched() ?? false;
      for (const e of left) await shell.openApp(o.appId, `${o.folder}/${e.name}`);
      if (untouched) after?.close();
    } else if (answer === 'delete') {
      const paths = left.flatMap(e => [`${o.folder}/${e.name}`, ...(there.has(noteOf(e.name, o.ext)) ? [noteOf(`${o.folder}/${e.name}`, o.ext)] : [])]);
      await shell.fs.remove(paths).catch(error => shell.report('Could not delete them', error));
    }
  }

  // (A window already closed keeps nothing: an abort that has happened is never heard, so its timer would run on.)
  if (!off && !signal.aborted) {
    const timer = setInterval(() => void keep(), RECOVERY_MS);
    // The lid closing or the page going to the background keeps a copy at once.
    if (typeof document !== 'undefined') {
      on(document, 'visibilitychange', () => {
        if (document.visibilityState === 'hidden') void keep();
      }, signal);
    }
    // The window closes only after its unsaved question is answered: a close is on purpose, so the copy goes.
    signal.addEventListener('abort', () => {
      clearInterval(timer);
      drop();
    });
  }

  return { owns: path => path.startsWith(`${o.folder}/`) && path.endsWith(o.ext), adopt, keep, drop, offer };
}
