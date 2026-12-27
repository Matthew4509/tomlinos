// One document window's file plumbing, shared by the document apps (Calculator, Light Notes, RISC-V Studio, Light Code,
// Photo Editor, Sheet, Write, CAD Draft): which file the window has open (its path and the id of the copy it read), Save
// and Save as through one queue, and a check after every wait that the window still holds the same document. Mail and
// others use only writeChosen (below) for a Save as or an export.
//
// Why each part is here:
// - One queue: a Save and a Save as started close together in one window run one after the other, so the second never
//   starts from the id the first is about to replace (a false "changed somewhere else") or lands its result first.
// - The generation: a file opened into this window while a save was on its way makes that save's result stale; it is
//   then not applied (the newly opened file keeps its own path, id and saved mark).
// - saveOver: Save replaces only the copy this window read, and asks before writing over a newer one.
import { serialQueue } from '../core/serial.ts';
import type { Entry } from '../fs/fs.ts';
import { baseName, joinPath, nameKey, parentPath } from '../fs/names.ts';
import { errorWords } from './dialogs.ts';
import { askReplace, saveOver, type AskReplace } from './savefile.ts';
import { newKey } from '../store/store.ts';
import type { Shell } from './types.ts';

/** What a save writes, taken when the save starts (so a change made while it is on its way stays unsaved). */
export interface DocSnapshot {
  bytes: Uint8Array;
}

/**
 * Where Save as writes: the path, and whether an existing file there may be replaced (the person said so). `id`: the
 * copy of that file there when they said so (pickSave gives it), so only that copy is replaced; a save made to it
 * meanwhile is asked about first. Without it, whatever is there is replaced.
 */
export interface DocTarget {
  path: string;
  replace: boolean;
  id?: string;
}

/**
 * Writes a Save as (or an export) where the person chose: a new name must still be free; Replace replaces only the copy
 * that was there when they confirmed it, asking before it writes over a save made since. Null: they chose not to.
 */
export async function writeChosen(shell: Shell, chosen: DocTarget, bytes: Uint8Array, ask: AskReplace = askReplace(shell)): Promise<Entry | null> {
  if (!chosen.replace) return writeNew(shell, chosen.path, bytes);
  return saveOver(shell, chosen.path, bytes, chosen.id ?? '', ask);
}

/**
 * Writes a new file at `path` (its name must still be free). A failure whose answer never came (the server may have
 * taken the save) is checked: when the file is there with the id this write gave it, the save landed and it is
 * returned, so trying again does not make a second copy. Any other failure is thrown as it is.
 */
export async function writeNew(shell: Pick<Shell, 'fs'>, path: string, bytes: Uint8Array): Promise<Entry> {
  const id = newKey();
  try {
    return await shell.fs.writeFile(path, bytes, { mustBeNew: true, id });
  } catch (error) {
    const there = await shell.fs.stat(path).catch(() => null);
    if (there && there.kind === 'file' && there.id === id) return there;
    throw error;
  }
}

export interface DocWindowOptions<S extends DocSnapshot> {
  /** The document as it is now, to be written (taken once the save has its target). */
  snapshot(): S | Promise<S>;
  /** A save finished for this same document: mark `snap` as saved (title, dirty mark, recovery copy). */
  saved(snap: S, entry: Entry): void;
  /** Save as: asks where (the app's own picker, endings and questions). Null: the person stopped. */
  pickTarget(): Promise<DocTarget | null>;
  /** The window's file changed (opened, saved as): the app shows the new name. */
  moved?(path: string | null): void;
  /** Said after a save (`asNew`: by Save as). Default: a "Saved “name”." toast. */
  done?(entry: Entry, asNew: boolean): void;
  /** Says a save failed. Default: shell.report('Could not save'). */
  failed?(error: unknown, asNew: boolean): Promise<void>;
  /** The question before replacing a copy saved somewhere else (the RISC-V Studio has its own box). */
  ask?: AskReplace;
  /**
   * The window's: a save that fails after the window was ended (End now in the Task Manager) says its changes were not
   * saved and are gone, instead of saying to try again in a window that is not there any more.
   */
  signal?: AbortSignal;
  /** Before a save (`asNew`: Save as, before it asks where): false stops it, after the app said why; 'saveAs' turns a
   *  Save into a Save as (the person chose to keep a copy instead). */
  prepare?(asNew: boolean): Promise<boolean | 'saveAs'>;
  /** The snapshot about to be written: false stops the save, after the app said why (too big, say). */
  check?(snap: S): Promise<boolean>;
}

export interface DocWindow {
  /** The file this window has open, or null for one never saved. */
  readonly path: string | null;
  /** The id of the copy of it this window read or last wrote ('' when none). */
  readonly openedId: string;
  /** Bumped by every open(): an await that started before a different one is stale. */
  readonly generation: number;
  /** A document came into this window: `path` (null for a new one) as read with copy id `id`. */
  open(path: string | null, id?: string): void;
  /** True while the window still holds the document it held at `generation`. */
  current(generation: number): boolean;
  /** Saves over the open file (Save as when there is none). True when written. */
  save(): Promise<boolean>;
  /** Asks where, then saves there; from then on the window has that file open. True when written. */
  saveAs(): Promise<boolean>;
  /** Runs `work` in the window's save queue (after any save on its way), for an app's own kind of save. */
  queue<T>(work: () => Promise<T>): Promise<T>;
}

export function createDocWindow<S extends DocSnapshot>(shell: Shell, o: DocWindowOptions<S>): DocWindow {
  let path: string | null = null;
  let openedId = '';
  let generation = 0;
  const ask = o.ask ?? askReplace(shell);
  const done = o.done ?? ((entry: Entry) => shell.toast(`Saved “${entry.name}”.`));
  const reported = o.failed ?? (async (error: unknown) => void (await shell.report('Could not save', error)));
  const failed = async (error: unknown, asNew: boolean, name: string): Promise<void> => {
    if (!o.signal?.aborted) return reported(error, asNew);
    await shell.dialogs.alert(
      'Changes not saved',
      `The window of “${name}” was closed before its save finished, and the save then failed, so the changes made in it were not saved and are gone. ${asNew ? 'Nothing was saved.' : 'The file keeps what it held before.'}`,
      errorWords(error, ''),
    );
  };

  const queue = serialQueue();
  /** The save running now, and, while its Save as box is up, that same save: a Save or Save as pressed then is that
   *  one (not a second box straight after it). */
  let running: Promise<boolean> | null = null;
  let naming: Promise<boolean> | null = null;
  const ready = async (asNew: boolean) => (o.prepare ? o.prepare(asNew) : true);
  const run = (work: () => Promise<boolean>) => naming ?? queue(() => (running = work()));

  async function saveNow(): Promise<boolean> {
    if (path === null) return saveAsNow();
    const gen = generation;
    const target = path;
    try {
      const go = await ready(false);
      if (go === 'saveAs') return saveAsNow();
      if (!go) return false;
      const snap = await o.snapshot();
      if (o.check && !(await o.check(snap))) return false;
      const entry = await saveOver(shell, target, snap.bytes, openedId, ask);
      if (!entry) return false;
      if (gen !== generation) return true; // another document came in meanwhile: its marks are its own
      openedId = entry.id;
      o.saved(snap, entry);
      done(entry, false);
      return true;
    } catch (error) {
      await failed(error, false, baseName(target));
      return false;
    }
  }

  async function saveAsNow(): Promise<boolean> {
    const gen = generation;
    if ((await ready(true)) !== true) return false;
    naming = running;
    let chosen: DocTarget | null;
    try {
      chosen = await o.pickTarget();
    } finally {
      naming = null;
    }
    if (!chosen || gen !== generation) return false;
    // Save as onto this window's own file is a Save: it asks first when the file was changed somewhere else.
    if (path !== null && chosen.replace && nameKey(chosen.path) === nameKey(path)) return saveNow();
    try {
      const snap = await o.snapshot();
      if (o.check && !(await o.check(snap))) return false;
      const entry = await writeChosen(shell, chosen, snap.bytes, ask);
      if (!entry) return false;
      if (gen !== generation) return true;
      // The name as the file system keeps it.
      path = joinPath(parentPath(chosen.path), entry.name);
      openedId = entry.id;
      o.moved?.(path);
      o.saved(snap, entry);
      done(entry, true);
      return true;
    } catch (error) {
      await failed(error, true, baseName(chosen.path));
      return false;
    }
  }

  return {
    get path() {
      return path;
    },
    get openedId() {
      return openedId;
    },
    get generation() {
      return generation;
    },
    open(p, id = '') {
      generation++;
      path = p;
      openedId = id;
      o.moved?.(p);
    },
    current: gen => gen === generation,
    save: () => run(saveNow),
    saveAs: () => run(saveAsNow),
    queue,
  };
}
