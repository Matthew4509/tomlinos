// The one way to change a small file the desktop keeps for itself (/System/trash.json, an app's settings): read it again
// strictly, apply one change, and write only over the copy just read. A copy another window or device saved in between
// is read again and the change redone, so neither undoes the other. A file that is there but cannot be read just now is
// never taken as empty, and a damaged one is kept beside it under another name before anything is written over it.
import type { FileSystem } from '../fs/fs.ts';
import { FileChanged, FsError, RecordMissing } from '../fs/fs.ts';
import { baseName, damagedName, joinPath, parentPath, uniqueName } from '../fs/names.ts';

const TRIES = 5;

/**
 * True when a write that failed lost a race: another copy was saved over the one read (`FileChanged`), or a file that
 * was not there when read (`id` '') was made in between.
 */
export async function lostRace(fs: FileSystem, path: string, id: string, error: unknown): Promise<boolean> {
  return error instanceof FileChanged || (!id && error instanceof FsError && (await fs.stat(path)) !== null);
}

/**
 * Reads, changes and writes, over the copy read (`id`, or '' for "no file yet"), up to five times. `once` reads the
 * file again on every try and gives the text to write and what to return; `text` null writes nothing.
 */
export async function changeFile<R>(
  fs: FileSystem,
  path: string,
  once: () => Promise<{ id: string; text: string | null; result: R }>,
  options: { hidden?: boolean } = {},
): Promise<R> {
  for (let attempt = 1; ; attempt++) {
    let read: { id: string; text: string | null; result: R };
    try {
      read = await once();
    } catch (error) {
      // A read that failed tells nothing about the file, so it is read again (never written over), up to the same limit.
      if (attempt >= TRIES) throw error;
      continue;
    }
    const { id, text, result } = read;
    if (text === null) return result;
    try {
      if (!id && options.hidden) await fs.ensureFolder(parentPath(path), { hidden: true });
      await fs.writeText(path, text, id ? { ...options, replacing: id } : { ...options, mustBeNew: true });
      return result;
    } catch (error) {
      if (attempt >= TRIES || !(await lostRace(fs, path, id, error))) throw error;
    }
  }
}

/**
 * The file's text, or null when its entry (`id`, as just looked at) is there but the record holding its bytes is gone.
 * A read that failed for now, or an entry changed since the look, throws as before.
 */
export async function readOrMissing(fs: FileSystem, path: string, id: string): Promise<string | null> {
  try {
    return await fs.readText(path);
  } catch (error) {
    if (error instanceof RecordMissing && error.key === id) return null;
    throw error;
  }
}

/** Returned by a change's `apply` to leave the file as it is (nothing is written). */
export const UNCHANGED: unique symbol = Symbol('unchanged');

export interface JsonFile<T> {
  readonly path: string;
  /** For showing: the value (what can be read of a damaged file), or the empty one when the file is missing or cannot be read just now. */
  load(): Promise<T>;
  /** Strict: the value, as `load` gives it, but throws when the file is there and cannot be read just now. */
  read(): Promise<T>;
  /**
   * Reads strictly, applies one change (`apply` may change the value in place or return a new one) and writes it over
   * the copy read. Returns the value written (or, when `apply` gave UNCHANGED, the value as read).
   */
  change(apply: (value: T) => T | void | typeof UNCHANGED): Promise<T>;
}

export interface JsonFileOptions<T> {
  /** Written hidden unless false. */
  hidden?: boolean;
  /** What can still be read from a damaged file's text (a list cut short), or null; without it a damaged file reads as empty. */
  mend?: (text: string) => T | null;
  /** False for a file whose copy must not be made (one that can hold a password): a damaged one is then just replaced. */
  setAside?: boolean;
  /** Told where a damaged copy was kept, so the app can say so. */
  onDamaged?: (keptAs: string) => void;
}

/**
 * `clean` turns the file's JSON into the value, or gives null for JSON that is not this file's (taken as damaged);
 * `empty` is the value when there is no file yet.
 */
export function jsonFile<T>(fs: FileSystem, path: string, clean: (raw: unknown) => T | null, empty: () => T, options: JsonFileOptions<T> = {}): JsonFile<T> {
  const hidden = options.hidden ?? true;
  const cleanOrNull = (text: string): T | null => {
    try {
      return clean(JSON.parse(text));
    } catch {
      return null;
    }
  };

  /** The value and the id of the copy it came from ('' for no file). A damaged copy is kept aside first when `setAside`. */
  const readStrict = async (setAside: boolean): Promise<{ value: T; id: string }> => {
    const entry = await fs.stat(path);
    if (!entry) return { value: empty(), id: '' };
    if (entry.kind !== 'file') throw new FsError(`“${entry.name}” is a folder, not a file.`);
    let text: string | null;
    try {
      text = await readOrMissing(fs, path, entry.id);
    } catch (error) {
      // Gone between the look and the read: there is no file. Anything else is "cannot read now", never empty.
      if (error instanceof FsError && (await fs.stat(path)) === null) return { value: empty(), id: '' };
      throw error;
    }
    // Its entry there but its record gone (store-check "missing"): nothing is left to keep or mend, so the file starts
    // again from the empty value, written over that entry, instead of every change failing until a repair.
    if (text === null) return { value: empty(), id: entry.id };
    const value = cleanOrNull(text);
    if (value !== null) return { value, id: entry.id };
    if (setAside && options.setAside !== false) {
      const keptAs = await keepDamaged(fs, path, text, hidden);
      options.onDamaged?.(keptAs);
    }
    let mended: T | null = null;
    try {
      mended = options.mend?.(text) ?? null;
    } catch {
      // Nothing could be read from it.
    }
    return { value: mended ?? empty(), id: entry.id };
  };

  return {
    path,
    async load() {
      try {
        return (await readStrict(false)).value;
      } catch {
        return empty();
      }
    },
    async read() {
      return (await readStrict(false)).value;
    },
    change(apply) {
      return changeFile(
        fs,
        path,
        async () => {
          const { value, id } = await readStrict(true);
          const next = apply(value);
          if (next === UNCHANGED) return { id, text: null, result: value };
          const written = next === undefined ? value : next;
          return { id, text: JSON.stringify(written), result: written };
        },
        { hidden },
      );
    },
  };
}

/**
 * A damaged copy kept beside the file ("trash.damaged-2026-12-26-140502.json", damagedName), so what it held can still
 * be found; a second one in the same second gets a name of its own ("... (2).json").
 */
export async function keepDamaged(fs: FileSystem, path: string, text: string, hidden: boolean): Promise<string> {
  const stem = baseName(path).replace(/\.json$/i, '');
  const folder = parentPath(path);
  const taken = await fs.list(folder, true).then(list => list.map(e => e.name), () => []);
  const keptAs = joinPath(folder, uniqueName(damagedName(stem), taken));
  await fs.writeText(keptAs, text, { hidden, mustBeNew: true });
  return keptAs;
}

export type Settings = Record<string, unknown>;

export interface SettingsFile extends JsonFile<Settings> {
  /** Changes only the keys given; whatever else is kept there (by another window) stays. */
  keep(patch: Settings): Promise<Settings>;
}

/** An app's settings file (/System/write.json): a plain object, changed one key or a few at a time. */
export function settingsFile(fs: FileSystem, path: string): SettingsFile {
  const file = jsonFile<Settings>(fs, path, raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Settings) : null), () => ({}));
  return { ...file, keep: patch => file.change(now => ({ ...now, ...patch })) };
}
