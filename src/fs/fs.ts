// Files and folders, built out of store records (src/store). Every folder is one record holding its list of
// entries; every file is one record holding its bytes. Only the root folder has a fixed key ("/"); everything else
// has a random key, so the server never learns a name.
//
// A folder of more than PART_ENTRIES entries is kept in parts: its own record (the head) holds the first part and the
// keys of the others, each a record of its own. A change sends only the parts it changed, not the whole list again (a
// folder of 1,000 files filled one file at a time sent tens of MB that way), and checks that every other part is still
// as it read it, so a change made meanwhile in another window to any part of the folder is still caught.
//
// Every change is ONE store commit, so it happens completely or not at all. Each commit names the version of every
// folder it read; if another window or device changed one of them first, the store refuses, and the change is
// worked out again from fresh copies (up to three times) instead of overwriting what the other device did.
//
// Saving over a file writes its bytes to a NEW record and deletes the old one in the same commit. That way the
// folder record changes too, so two devices saving the same file are caught like any other clash.
import { serialQueue } from '../core/serial.ts';
import { baseName, damagedName, joinPath, nameKey, nameProblem, parentPath, splitPath, uniqueName, uniqueNameAmong } from './names.ts';
import { FileChanged, FolderDamaged, FsError, RecordMissing } from './errors.ts';
import { isStoreKey, newKey, ROOT_KEY, StoreConflict, StoreError, type ReadWatch, type Store, type StoreOp, type StoreRecord } from '../store/store.ts';

export interface Entry {
  name: string;
  /** The store key holding the file's bytes or the folder's entry list. */
  id: string;
  kind: 'file' | 'folder';
  /** Bytes; 0 for a folder. */
  size: number;
  /** Milliseconds since 1970. */
  modified: number;
  /** Kept out of File Explorer and the desktop (the desktop's own settings). */
  hidden?: boolean;
  /** A file's earlier versions (see Version); none for a folder. */
  versions?: Version[];
}

/**
 * An earlier version of a file: the record its contents were in before it was saved over, kept instead of deleted, in
 * the same save. So a version costs no bytes to make, is sealed like every record when the files are encrypted, counts
 * toward the storage limit as any record does, and goes wherever the file's entry goes (rename, move, the Recycle Bin
 * and back). Only deleting the file for good, or the rules below, take it away.
 */
export interface Version {
  /** The store key of the record holding those contents. */
  id: string;
  size: number;
  /** When those contents were saved (the file's "modified" then). */
  modified: number;
  /** When they became an earlier version (the save over them). */
  kept: number;
}

/** At most this many earlier versions per file: the oldest goes when another is kept. */
export const VERSIONS_KEPT = 10;
/** None older than this (by when it was kept): taken away when the file is next saved, or its versions are listed. */
export const VERSION_MAX_AGE = 30 * 86_400_000;
/** At most one version is kept per file in this time: saves within it of the newest kept version do not make another. */
export const VERSION_GAP = 10 * 60 * 1000;

const isVersion = (v: any, fileId: string): v is Version =>
  !!v && typeof v.id === 'string' && v.id !== ROOT_KEY && v.id !== fileId && isStoreKey(v.id)
  && [v.size, v.modified, v.kept].every(n => typeof n === 'number' && Number.isFinite(n));

/** A file's earlier versions as kept in its entry: only well-formed ones, each record once, newest kept first. */
export function versionsOf(entry: Entry): Version[] {
  if (entry.kind !== 'file' || !Array.isArray(entry.versions)) return [];
  const ids = new Set<string>();
  const out: Version[] = [];
  for (const v of entry.versions) {
    if (!isVersion(v, entry.id) || ids.has(v.id)) continue;
    ids.add(v.id);
    out.push({ id: v.id, size: v.size, modified: v.modified, kept: v.kept });
  }
  return out.sort((a, b) => b.kept - a.kept);
}

/** The versions the rules keep (VERSIONS_KEPT, VERSION_MAX_AGE) and the ones they take away, at `now`. */
function pruneVersions(list: Version[], now: number): { keep: Version[]; gone: Version[] } {
  const keep: Version[] = [];
  const gone: Version[] = [];
  for (const v of [...list].sort((a, b) => b.kept - a.kept)) {
    if (keep.length < VERSIONS_KEPT && v.kept >= now - VERSION_MAX_AGE) keep.push(v);
    else gone.push(v);
  }
  return { keep, gone };
}

/** The entry with this list of versions (the field left out when there are none). */
function withVersions(entry: Entry, list: Version[]): Entry {
  const { versions: _versions, ...rest } = entry;
  return list.length ? { ...rest, versions: list } : rest;
}

/**
 * Whether saving over the file at `path` keeps an earlier version: files the person sees, not the desktop's own (the
 * System folder, where apps keep their settings, recovery copies and the Recycle Bin, and any hidden file).
 */
function makesVersions(path: string, old: Entry): boolean {
  return !old.hidden && nameKey(splitPath(path)[0] ?? '') !== nameKey(SYSTEM_FOLDER);
}

interface FolderRecord {
  v: 1;
  entries: Entry[];
}


export { FileChanged, FolderDamaged, FsError, RecordMissing };

/**
 * A save meant to replace the copy the person opened found nothing at that path: the file was deleted, or moved
 * somewhere else, after it was opened. Nothing was written. A kind of FileChanged, so code that reads again on a change
 * still does; saveOver (shell/savefile.ts) asks before saving it there again.
 */
export class FileGone extends FileChanged {
  constructor(name: string) {
    super(name, '');
    this.message = `“${name}” was deleted or moved somewhere else after you opened it, so it was not saved there.`;
    this.name = 'FileGone';
  }
}

export const STANDARD_FOLDERS = ['Desktop', 'Documents', 'Pictures', 'Videos', 'Music'];
export const SYSTEM_FOLDER = 'System';

// A change another window beat to it is read again and redone, after a short random wait that grows each time, so
// several windows changing one folder at the same moment take turns instead of colliding again.
const MAX_TRIES = 6;
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

/** A folder is kept in records of at most this many entries each: its head, then as many parts as it needs. */
export const PART_ENTRIES = 100;
/** How many of a big folder's parts are read at the same time. */
const PART_READS_AT_ONCE = 4;
/**
 * The most file records one delete clears in the same save that takes the folders away. The server takes at most 10,000
 * operations in one save (STORE_MAX_OPS, server/lib/store.php); a delete of more files than this clears them in later
 * saves of this many each (see remove).
 */
const DELETES_AT_ONCE = 5000;
/**
 * Where the keys of file records a big delete still has to clear are kept (see remove): a hidden file in the System
 * folder, written in the same save that takes the items away, so a page closed or a batch refused part-way leaves a list
 * the next tidy-up (clearLeftovers) finishes from, not records nothing names for good.
 */
export const LEFTOVERS_NAME = 'records-to-clear.json';
const LEFTOVERS_PATH = `/${SYSTEM_FOLDER}/${LEFTOVERS_NAME}`;

/** The keys a leftovers list holds: store keys only, never the root's, and nothing from a list that cannot be read. */
function leftoverKeys(data: Uint8Array): string[] {
  try {
    const parsed = JSON.parse(fromUtf8.decode(data));
    if (parsed && parsed.v === 1 && Array.isArray(parsed.keys)) return parsed.keys.filter(isPartKey);
  } catch {
    // A damaged list clears nothing.
  }
  return [];
}
/**
 * A copy of more files than this, or of more bytes, is written in parts (see copy): the server takes at most 10,000
 * operations and, by default, 256 MB in one save (max_commit_bytes, or less where the host's post_max_size is smaller).
 */
const COPY_FILES_AT_ONCE = 5000;
const COPY_BYTES_AT_ONCE = 32 * 1024 * 1024;
/**
 * The most records a copy's last save (its folders), or a copy made in one save (its files and folders), may hold:
 * under the server's 10,000, with room for the checks on the folders a path goes through and the folder pasted into.
 */
const COPY_RECORDS_AT_ONCE = 9000;

/** One item of a copy being planned: the entry as it will be (with its new id), and for a folder what goes in it. */
interface CopyNode {
  entry: Entry;
  /** The id of the original, for refusing to copy a folder into itself. */
  from: string;
  children?: CopyNode[];
}

/** What copying some paths would make (see FileSystem.copyLook). */
interface CopyLook {
  tops: CopyNode[];
  files: Array<{ from: string; to: string; name: string; size: number }>;
  bytes: number;
  /** How many records the copy's folders take (each is a head and a part for every 100 entries past the first). */
  folderRecords: number;
}

/** One record a folder is kept in (its head, under the folder's own key, or a part), as read or as planned. */
interface Seg {
  key: string;
  /** The version read; '' for a record not there yet. */
  version: string;
  entries: Entry[];
}

/** A folder as read: all its entries in one list, the head's version, and the records they came from. */
interface Loaded {
  version: string;
  folder: FolderRecord;
  segs: Seg[];
}

function encodeFolder(folder: FolderRecord): Uint8Array {
  return utf8.encode(JSON.stringify(folder));
}

/**
 * A folder's head record. Without parts it is the record a folder always had ({v: 1, entries}). With parts it is v 2:
 * an older version of the desktop then says the folder cannot be read, rather than showing (and saving over) only its
 * first part. A part is {v: 2, part: 1, entries}.
 */
function encodeHead(entries: Entry[], parts: string[]): Uint8Array {
  return utf8.encode(JSON.stringify(parts.length ? { v: 2, entries, parts } : { v: 1, entries }));
}

function encodePart(entries: Entry[]): Uint8Array {
  return utf8.encode(JSON.stringify({ v: 2, part: 1, entries }));
}

const isPartKey = (k: unknown): k is string => typeof k === 'string' && k !== ROOT_KEY && isStoreKey(k);

/** A folder's head record: its own entries and the keys of its other parts. FolderDamaged when it is not one. */
function decodeHead(key: string, data: Uint8Array): { entries: Entry[]; parts: string[] } {
  try {
    const parsed = JSON.parse(fromUtf8.decode(data));
    if (parsed && parsed.v === 1 && Array.isArray(parsed.entries)) return { entries: parsed.entries, parts: [] };
    if (parsed && parsed.v === 2 && !parsed.part && Array.isArray(parsed.entries) && Array.isArray(parsed.parts) && parsed.parts.every(isPartKey)) {
      return { entries: parsed.entries, parts: parsed.parts };
    }
  } catch {
    // Reported below.
  }
  throw new FolderDamaged(key);
}

/** The entries of one of a folder's parts (`key` the folder's own, for the error). */
function decodePart(key: string, data: Uint8Array): Entry[] {
  try {
    const parsed = JSON.parse(fromUtf8.decode(data));
    if (parsed && parsed.v === 2 && parsed.part === 1 && Array.isArray(parsed.entries)) return parsed.entries;
  } catch {
    // Reported below.
  }
  throw new FolderDamaged(key);
}

const sameEntries = (a: Entry[], b: Entry[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

/**
 * Where a folder's entries go when it is written: each entry stays in the record it was read from (a file saved again
 * keeps its place by name), new ones fill the last record and then new parts, and a part left empty goes. So a change
 * to one entry rewrites one record. Packed afresh when the parts have thinned out to under half full, and back to one
 * record (the head alone) once the folder holds PART_ENTRIES or fewer.
 */
function planSegs(key: string, old: Seg[], entries: Entry[]): Array<{ key: string; entries: Entry[] }> {
  if (entries.length <= PART_ENTRIES) return [{ key, entries }];
  const from = old.length ? old : [{ key, version: '', entries: [] }];
  const at = new Map<string, number>();
  const byName = new Map<string, number>();
  from.forEach((s, i) => s.entries.forEach(e => (at.set(e.id, i), byName.set(nameKey(e.name), i))));
  const placed: Entry[][] = from.map(() => []);
  const newcomers: Entry[] = [];
  for (const e of entries) {
    const i = at.get(e.id) ?? byName.get(nameKey(e.name));
    if (i === undefined || placed[i].length >= PART_ENTRIES) newcomers.push(e);
    else placed[i].push(e);
  }
  let segs = from.map((s, i) => ({ key: s.key, entries: placed[i] })).filter((s, i) => i === 0 || s.entries.length);
  for (const e of newcomers) {
    let last = segs[segs.length - 1];
    if (last.entries.length >= PART_ENTRIES) segs.push((last = { key: newKey(), entries: [] }));
    last.entries.push(e);
  }
  const fewest = Math.ceil(entries.length / PART_ENTRIES);
  if (segs.length > fewest * 2) {
    // Thinned out (many deleted): packed again, keeping the keys there are, so fewer records are read for the folder.
    const all = segs.flatMap(s => s.entries);
    const keys = segs.map(s => s.key);
    segs = [];
    for (let i = 0; i < all.length; i += PART_ENTRIES) segs.push({ key: keys[segs.length] ?? newKey(), entries: all.slice(i, i + PART_ENTRIES) });
  }
  return segs;
}

/**
 * The sizes of the records a folder with these entries is kept in, packed as planSegs packs a folder written whole
 * (the Task Manager's estimate of what folders count against the storage limit).
 */
export function folderRecordSizes(entries: Entry[]): number[] {
  const segs = planSegs(ROOT_KEY, [], entries);
  const parts = segs.slice(1).map(() => '00000000-0000-4000-8000-000000000000');
  return segs.map((s, i) => (i === 0 ? encodeHead(s.entries, parts) : encodePart(s.entries)).length);
}

const isEntry = (e: any): e is Entry =>
  !!e && typeof e.name === 'string' && !!e.name && typeof e.id === 'string' && e.id !== ROOT_KEY && isStoreKey(e.id) && (e.kind === 'file' || e.kind === 'folder')
  && typeof e.size === 'number' && Number.isFinite(e.size) && typeof e.modified === 'number' && Number.isFinite(e.modified);

/** The start of an entry as JSON.stringify writes it (name, id, kind first): enough to find its record again. */
const ENTRY_HEAD = /^\{"name":("(?:[^"\\]|\\.)*"),"id":"([0-9a-f-]{36})","kind":"(file|folder)"/;

/**
 * The entries that can still be read from a damaged folder record's text (one cut short, say): every whole entry, and
 * an entry cut part-way whose name, record and kind are still there (its size and date are then not known). The same
 * record twice keeps the first; nothing is made up.
 */
export function mendFolderText(text: string): Entry[] {
  const found: Entry[] = [];
  const ids = new Set<string>();
  const keep = (e: Entry) => {
    if (ids.has(e.id)) return;
    ids.add(e.id);
    found.push(e);
  };
  for (let at = text.indexOf('{"name"'); at >= 0; at = text.indexOf('{"name"', at + 1)) {
    let whole: Entry | null = null;
    // An entry ends at one of the next few "}" (a name may hold one); the first that reads as a whole entry is it.
    for (let end = text.indexOf('}', at), tries = 0; end >= 0 && tries < 20; end = text.indexOf('}', end + 1), tries++) {
      try {
        const e: unknown = JSON.parse(text.slice(at, end + 1));
        if (isEntry(e)) {
          whole = { name: e.name, id: e.id, kind: e.kind, size: e.size, modified: e.modified, ...(e.hidden === true ? { hidden: true } : {}) };
          // A mended folder keeps a file's earlier versions too.
          const kept = versionsOf({ ...whole, versions: (e as Entry).versions });
          if (kept.length) whole.versions = kept;
        }
        break;
      } catch {
        // Not the end of this entry yet.
      }
    }
    if (!whole) {
      const head = ENTRY_HEAD.exec(text.slice(at, at + 4096));
      if (head) {
        let name = '';
        try {
          name = JSON.parse(head[1]);
        } catch {
          // Not a name that can be read.
        }
        const part = { name, id: head[2], kind: head[3] as Entry['kind'], size: 0, modified: Date.now() };
        if (isEntry(part)) whole = part;
      }
    }
    if (whole) keep(whole);
  }
  return found;
}

/** The keys of the parts a damaged head record still names. */
function partKeysIn(text: string): string[] {
  const list = /"parts":\[([^\]]*)/.exec(text)?.[1] ?? '';
  return [...new Set(list.match(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g) ?? [])];
}

/** Entries put back together from several records: the same record once, and a name used twice made unique. */
function uniqueEntries(list: Entry[]): Entry[] {
  const ids = new Set<string>();
  const taken = new Set<string>();
  const out: Entry[] = [];
  for (const e of list) {
    if (ids.has(e.id)) continue;
    ids.add(e.id);
    const name = uniqueNameAmong(e.name, taken, e.kind === 'folder');
    taken.add(nameKey(name));
    out.push(name === e.name ? e : { ...e, name });
  }
  return out;
}

function findEntry(folder: FolderRecord, name: string): Entry | undefined {
  // The very name first: two names kept side by side by an older version (a final sigma and a sigma, which are one
  // name now) can each still be opened by their own.
  const exact = name.normalize('NFC');
  const key = nameKey(name);
  return folder.entries.find(e => e.name === exact) ?? folder.entries.find(e => nameKey(e.name) === key);
}

/**
 * findEntry for many names in one folder (writeFiles: thousands of new files): the folder is gone through once, not
 * once per name, with the same rule (the very name first, then the same name in another case or Unicode form, the
 * first such entry in the folder winning). `add` keeps it up to date as entries are pushed.
 */
function entryFinder(folder: FolderRecord): { find: (name: string) => Entry | undefined; add: (e: Entry) => void } {
  const exact = new Map<string, Entry>();
  const byKey = new Map<string, Entry>();
  const add = (e: Entry) => {
    if (!exact.has(e.name)) exact.set(e.name, e);
    const key = nameKey(e.name);
    if (!byKey.has(key)) byKey.set(key, e);
  };
  for (const e of folder.entries) add(e);
  return { find: name => exact.get(name.normalize('NFC')) ?? byKey.get(nameKey(name)), add };
}

/**
 * The entries `paths` name, each folder they are in read once (pasting thousands of items from one folder: c.entry
 * would copy that folder's whole list for each). A name not found is looked up again through c.entry, which says why.
 */
async function entriesAt(c: Change, paths: string[]): Promise<Entry[]> {
  return (await placedAt(c, paths)).map(p => p.entry);
}

/** entriesAt with the key of the folder each entry is in (moving thousands of items: see move). */
async function placedAt(c: Change, paths: string[]): Promise<Array<{ path: string; parent: string; entry: Entry }>> {
  const finders = new Map<string, ReturnType<typeof entryFinder>>();
  const keys = new Map<string, string>();
  const out: Array<{ path: string; parent: string; entry: Entry }> = [];
  for (const path of paths) {
    const name = baseName(path);
    let found: { path: string; parent: string; entry: Entry } | undefined;
    if (name) {
      const up = parentPath(path);
      let parent = keys.get(up);
      if (parent === undefined) {
        parent = await c.folderKey(up);
        keys.set(up, parent);
      }
      let finder = finders.get(parent);
      if (!finder) {
        finder = entryFinder(await c.folder(parent));
        finders.set(parent, finder);
      }
      const entry = finder.find(name);
      if (entry) found = { path, parent, entry };
    }
    out.push(found ?? { path, ...(await c.entry(path)) });
  }
  return out;
}

/** A copy called off part-way (the Terminal's Ctrl+C): nothing of it was added. */
const copyStopped = () => new FsError('The copy was stopped before it was finished, so nothing was added.');

/** A big copy's files in batches of at most COPY_FILES_AT_ONCE files and COPY_BYTES_AT_ONCE bytes (a bigger file alone). */
function copyBatches<T extends { size: number }>(files: T[]): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [];
  let bytes = 0;
  for (const f of files) {
    if (batch.length && (batch.length >= COPY_FILES_AT_ONCE || bytes + f.size > COPY_BYTES_AT_ONCE)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(f);
    bytes += f.size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** A date a caller asks a new file to keep (ms since 1970), or undefined if it is not one a file can have. */
function keptDate(ms: number | undefined): number | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? Math.round(ms) : undefined;
}

/** The words for a name already taken. A hidden entry (the desktop's own System folder) is never named. */
function takenMessage(taken: Entry, words: string): string {
  return taken.hidden ? 'That name is kept for the desktop itself. Choose another name.' : words;
}

/**
 * Drops any path inside another path of the list: acting on the outer one already covers it. The same item named twice
 * (in another letter case or Unicode spelling) counts once, not as each inside the other and so dropped altogether.
 */
function outermost(paths: string[]): string[] {
  const byKey = new Map(paths.map(p => {
    const path = joinPath(p);
    return [nameKey(path) + '/', path] as const;
  }));
  // Each path's own folders above it, looked up among the keys: thousands of paths are not each checked against all.
  return [...byKey].filter(([key]) => {
    for (let cut = key.indexOf('/', 1); cut > 0 && cut < key.length - 1; cut = key.indexOf('/', cut + 1)) {
      if (byKey.has(key.slice(0, cut + 1))) return false;
    }
    return true;
  }).map(([, path]) => path);
}

/** A folder reached through a remembered copy is gone: the copy was old, so the change is worked out again from fresh ones. */
class StaleRead extends Error {}

function checkName(name: string): void {
  const problem = nameProblem(name);
  if (problem) throw new FsError(problem);
}

/** One attempt at a change: the folders it read (with their versions) and the operations it will commit. */
class Change {
  private fs: FileSystem;
  private read = new Map<string, Loaded>();
  private written = new Map<string, FolderRecord>();
  /** Folders deleted by this change: every record they are kept in goes. */
  private dropped = new Set<string>();
  /** Records written again even when their entries are as read: damaged ones being mended (replaceDamaged). */
  private rewrite = new Set<string>();
  /** Where each written folder's entries went (commitOps), for remembering it once committed. */
  private planned = new Map<string, Seg[]>();
  readonly ops: StoreOp[] = [];
  /**
   * The first attempt may read remembered copies, which another window may have made old; a later one has dropped them,
   * so what it reads is what is there. Anything missing on the first attempt is looked for again on a second (StaleRead).
   */
  private fresh: boolean;

  constructor(fs: FileSystem, fresh: boolean) {
    this.fs = fs;
    this.fresh = fresh;
  }

  async folder(key: string): Promise<FolderRecord> {
    const folder = await this.folderIfThere(key);
    if (!folder) throw new FsError('A folder is not there any more. It may have been deleted in another window.');
    return folder;
  }

  /** The folder's record, or null when the record itself is gone (a damaged store: store-check calls it "missing"). */
  async folderIfThere(key: string): Promise<FolderRecord | null> {
    const written = this.written.get(key);
    if (written) return written;
    let seen = this.read.get(key);
    if (!seen) {
      const loaded = await this.fs.loadFolderIfThere(key);
      if (!loaded) {
        // Another window may have deleted and remade the folder above it: the remembered copy named a record that is gone.
        if (!this.fresh) throw new StaleRead();
        return null;
      }
      seen = loaded;
      this.read.set(key, seen);
    }
    return structuredClone(seen.folder);
  }


  /** Something a path names is not in the folder read: said so, unless the folder was a remembered copy that may be old. */
  private missing(message: string): never {
    if (!this.fresh) throw new StaleRead();
    throw new FsError(message);
  }

  /** Walks a path of folder names from the root; returns the folder's key. */
  async folderKey(path: string): Promise<string> {
    let key = ROOT_KEY;
    for (const part of splitPath(path)) {
      const entry = findEntry(await this.folder(key), part);
      if (!entry) this.missing(`The folder "${part}" is not there any more. It may have been moved or deleted.`);
      if (entry.kind !== 'folder') throw new FsError(`"${part}" is a file, not a folder.`);
      key = entry.id;
    }
    return key;
  }

  async entry(path: string): Promise<{ parent: string; entry: Entry }> {
    const name = baseName(path);
    if (!name) throw new FsError('That is the top folder; it cannot be changed.');
    const parent = await this.folderKey(parentPath(path));
    const entry = findEntry(await this.folder(parent), name);
    if (!entry) this.missing(`"${name}" is not there any more. It may have been moved or deleted.`);
    return { parent, entry };
  }

  /** The folder is written as it is now when the change is committed (only the records of it that changed). */
  saveFolder(key: string, folder: FolderRecord, isNew = false): void {
    if (isNew) this.read.delete(key);
    this.written.set(key, folder);
  }

  /**
   * Writes a mended folder over the records it was read from, damaged ones included (`segs`, with the versions read and
   * what could be read of each), which must still be the copies read. `damaged`: the keys of those records to write
   * again whatever they hold (the head too when it names a part that is gone).
   */
  replaceDamaged(key: string, segs: Seg[], folder: FolderRecord, damaged: string[]): void {
    this.read.set(key, { version: segs[0].version, folder: { v: 1, entries: segs.flatMap(s => s.entries) }, segs });
    this.written.set(key, folder);
    for (const k of damaged) this.rewrite.add(k);
  }

  putBytes(key: string, data: Uint8Array): void {
    this.ops.push({ op: 'put', key, expect: '', data });
  }

  /** Deletes a record. A folder (every record of it) must still be at the version read, or something new inside it would be lost. */
  drop(key: string, kind: 'file' | 'folder'): void {
    if (kind === 'folder') this.dropped.add(key);
    else this.ops.push({ op: 'del', key, expect: '*' });
  }

  /** Every record under a folder, deepest first, for deleting it. A folder whose own record is gone has nothing to drop. */
  async collect(entry: Entry, into: Array<{ key: string; kind: 'file' | 'folder' }>): Promise<void> {
    if (entry.kind === 'folder') {
      const folder = await this.folderIfThere(entry.id);
      if (!folder) return;
      for (const child of folder.entries) await this.collect(child, into);
    }
    into.push({ key: entry.id, kind: entry.kind });
    // A file's earlier versions go with it (deleting for good).
    for (const v of versionsOf(entry)) into.push({ key: v.id, kind: 'file' });
  }

  async bytesOf(entry: Entry): Promise<Uint8Array> {
    const record = await this.fs.store.get(entry.id);
    if (!record) this.missing(`"${entry.name}" is not there any more. It may have been deleted in another window.`);
    return record.data;
  }

  /**
   * What is committed: the writes, and a check on every folder this change only read (the folders a path went
   * through). Without the checks, a save into a folder that another window or device had moved or put in the Recycle
   * Bin would land there, unseen, because the folder's own record had not changed, only its place.
   */
  commitOps(): StoreOp[] {
    const ops: StoreOp[] = [...this.ops];
    this.planned.clear();
    for (const [key, folder] of this.written) {
      if (this.dropped.has(key)) continue;
      const old = this.read.get(key)?.segs ?? [];
      const before = new Map(old.map(s => [s.key, s]));
      const plan = planSegs(key, old, folder.entries);
      const parts = plan.slice(1).map(s => s.key);
      const oldParts = old.slice(1).map(s => s.key);
      plan.forEach((s, i) => {
        const was = before.get(s.key);
        // A record whose entries (and, for the head, list of parts) are as read is not sent again: it is checked below.
        if (was && !this.rewrite.has(s.key) && sameEntries(was.entries, s.entries) && (i > 0 || parts.join() === oldParts.join())) return;
        ops.push({ op: 'put', key: s.key, expect: was?.version ?? '', data: i === 0 ? encodeHead(s.entries, parts) : encodePart(s.entries) });
      });
      for (const s of old) if (!plan.some(p => p.key === s.key)) ops.push({ op: 'del', key: s.key, expect: s.version });
      this.planned.set(key, plan.map(s => ({ ...s, version: before.get(s.key)?.version ?? '' })));
    }
    for (const key of this.dropped) for (const s of this.read.get(key)?.segs ?? []) ops.push({ op: 'del', key: s.key, expect: s.version });
    const checks: StoreOp[] = [...this.read.values()].flatMap(seen => seen.segs.map(s => ({ op: 'check' as const, key: s.key, expect: s.version })));
    return [...ops, ...checks];
  }

  commitCache(versions: Record<string, string>): void {
    for (const [key, plan] of this.planned) {
      const segs = plan.map(s => ({ ...s, version: versions[s.key] ?? s.version }));
      if (segs.every(s => s.version)) this.fs.remember(key, { version: segs[0].version, folder: { v: 1, entries: segs.flatMap(s => s.entries) }, segs });
      else this.fs.forget(key);
    }
    for (const key of this.dropped) this.fs.forget(key);
  }
}

export class FileSystem {
  readonly store: Store;
  private cache = new Map<string, Loaded>();
  private listeners = new Set<(paths: string[]) => void>();

  constructor(store: Store) {
    this.store = store;
  }

  /** Called with the folder paths that changed after every change made through this object. */
  onChange(listener: (paths: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  remember(key: string, loaded: Loaded): void {
    this.cache.set(key, structuredClone(loaded));
  }

  forget(key: string): void {
    this.cache.delete(key);
  }

  /** Forgets every remembered folder (another tab changed something). */
  forgetAll(): void {
    this.cache.clear();
  }

  async loadFolder(key: string, fresh = false): Promise<Loaded> {
    const loaded = await this.loadFolderIfThere(key, fresh);
    if (!loaded) throw new FsError('A folder is not there any more. It may have been deleted in another window.');
    return loaded;
  }

  /** As loadFolder, but null when the folder's record is gone. A part that cannot be read is FolderDamaged. */
  async loadFolderIfThere(key: string, fresh = false): Promise<Loaded | null> {
    const cached = this.cache.get(key);
    if (cached && !fresh) return cached;
    // Read fresh, but the copy held may still be current: asked "has it changed?", the store sends no bytes when not.
    let first: StoreRecord | null | undefined;
    if (cached && this.store.getIfChanged) {
      const head = await this.store.getIfChanged(key, cached.version);
      if (head === 'same' && await this.partsSame(cached)) return cached;
      if (head !== 'same') first = head;
    }
    for (let attempt = 1; ; attempt++) {
      const record = first !== undefined && attempt === 1 ? first : await this.store.get(key);
      if (!record) return key === ROOT_KEY ? this.createRoot() : null;
      const loaded = await this.withParts(key, record);
      if (loaded) return loaded;
      // A part gone: another window may have rewritten the folder between the two reads. Read again; a part still
      // missing from the same head is a damaged folder.
      const again = await this.store.get(key);
      if (attempt < 3 && again?.version !== record.version) continue;
      throw new FolderDamaged(key);
    }
  }

  /** Whether every part of a folder held still has the version it was read at (asked a few at a time). */
  private async partsSame(held: Loaded): Promise<boolean> {
    const parts = held.segs.slice(1);
    let next = 0;
    let same = true;
    const asker = async (): Promise<void> => {
      while (same && next < parts.length) {
        const seg = parts[next++];
        if ((await this.store.getIfChanged!(seg.key, seg.version)) !== 'same') same = false;
      }
    };
    await Promise.all(Array.from({ length: Math.min(PART_READS_AT_ONCE, parts.length) }, asker));
    return same;
  }

  /** The folder whose head record is this, with its parts read; null when one of them is not there. */
  private async withParts(key: string, record: StoreRecord): Promise<Loaded | null> {
    const head = decodeHead(key, record.data);
    const segs: Seg[] = [{ key, version: record.version, entries: head.entries }];
    // A few at a time, not all at once: a folder of thousands of entries has dozens of parts, and that many requests
    // at once can be refused by a small host (or PHP's own test server) before any is answered.
    const parts: (StoreRecord | null)[] = new Array(head.parts.length).fill(null);
    let next = 0;
    const reader = async (): Promise<void> => {
      while (next < head.parts.length) {
        const i = next++;
        parts[i] = await this.store.get(head.parts[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PART_READS_AT_ONCE, head.parts.length) }, reader));
    for (let i = 0; i < parts.length; i++) {
      const r = parts[i];
      if (!r) return null;
      segs.push({ key: head.parts[i], version: r.version, entries: decodePart(key, r.data) });
    }
    const loaded: Loaded = { version: record.version, folder: { v: 1, entries: segs.flatMap(s => s.entries) }, segs };
    this.cache.set(key, loaded);
    return loaded;
  }

  /** The first time a store is used: the top folder with Desktop, Documents, Pictures, Videos, Music, System. */
  private async createRoot(): Promise<Loaded> {
    const now = Date.now();
    const ops: StoreOp[] = [];
    const entries: Entry[] = [];
    for (const name of [...STANDARD_FOLDERS, SYSTEM_FOLDER]) {
      const id = newKey();
      ops.push({ op: 'put', key: id, expect: '', data: encodeFolder({ v: 1, entries: [] }) });
      entries.push({ name, id, kind: 'folder', size: 0, modified: now, ...(name === SYSTEM_FOLDER ? { hidden: true } : {}) });
    }
    const root: FolderRecord = { v: 1, entries };
    ops.push({ op: 'put', key: ROOT_KEY, expect: '', data: encodeFolder(root) });
    try {
      const versions = await this.store.commit(ops);
      const loaded: Loaded = { version: versions[ROOT_KEY], folder: root, segs: [{ key: ROOT_KEY, version: versions[ROOT_KEY], entries }] };
      this.remember(ROOT_KEY, loaded);
      return loaded;
    } catch (error) {
      // Another window created it at the same moment: use theirs. Read once, not through loadFolder: a top folder the
      // store refuses as "already there" yet answers "not there" for (a proxy or a broken host answering 404) would
      // otherwise send one save after another for ever.
      if (!(error instanceof StoreConflict)) throw error;
      const record = await this.store.get(ROOT_KEY);
      if (!record) throw new FsError('The top folder of your files could not be read just now (the server answered "not there", yet it is there). Nothing was changed. Reload the page; if this keeps happening, the server needs looking at.');
      const loaded = await this.withParts(ROOT_KEY, record);
      if (!loaded) throw new FolderDamaged(ROOT_KEY);
      return loaded;
    }
  }

  async readRecord(key: string, name: string, watch?: ReadWatch): Promise<Uint8Array> {
    const record = await this.store.get(key, watch);
    if (!record) throw new RecordMissing(key, name);
    return record.data;
  }

  /**
   * Runs a change, retrying from fresh copies if another window or device got in first. `plan` must only read
   * through the Change it is given and must not have side effects, because it may run more than once.
   */
  private async change<T>(plan: (c: Change) => Promise<{ result: T; changed: string[] }>): Promise<T> {
    // Changes made from this window run one after another, so two of our own saves never collide with each other
    // (only another window or device can cause a clash).
    return this.queue(async () => {
      // A change that waits long for the server (a dead or very slow connection) holds every one after it: said, so
      // the page does not look as if saving had stopped. It is not cut off: whether a sent change was kept would be unknown.
      let slow = false;
      const timer = setTimeout(() => {
        slow = true;
        this.onSlow?.(true);
      }, this.slowMs);
      try {
        return await this.attempt(plan);
      } finally {
        clearTimeout(timer);
        if (slow) this.onSlow?.(false);
      }
    });
  }

  private readonly queue = serialQueue();
  /** How long a change may wait before `onSlow` hears of it. */
  slowMs = 15_000;
  /** Told true when a change has waited `slowMs` for the server, and false when it ends (saved or failed). */
  onSlow: ((slow: boolean) => void) | null = null;

  private async attempt<T>(plan: (c: Change) => Promise<{ result: T; changed: string[] }>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const c = new Change(this, attempt > 1);
      let done: { result: T; changed: string[] };
      try {
        done = await plan(c);
        c.commitCache(await this.store.commit(c.commitOps()));
      } catch (error) {
        // A remembered copy that turned out old costs one more look, at once; a clash with another window waits its turn.
        if (error instanceof StaleRead) {
          this.cache.clear();
          continue;
        }
        if (!(error instanceof StoreConflict)) throw error;
        this.cache.clear();
        if (attempt >= MAX_TRIES) {
          throw new FsError('Another window or device kept changing these files at the same time, so nothing was changed. Try again.');
        }
        await new Promise(resolve => setTimeout(resolve, Math.random() * 30 * attempt));
        continue;
      }
      for (const listener of this.listeners) listener(done.changed);
      return done.result;
    }
  }

  // ---- Reading -------------------------------------------------------------------------------------------------

  /** The entries of a folder, read fresh from the store. Hidden entries only when asked. */
  async list(path: string, withHidden = false): Promise<Entry[]> {
    try {
      return await this.listFrom(path, withHidden, false);
    } catch (error) {
      // The remembered folders on the way may be old (another window moved, deleted or remade one): looked at again
      // fresh before saying it is gone.
      if (!(error instanceof FsError)) throw error;
      this.cache.clear();
      return this.listFrom(path, withHidden, true);
    }
  }

  private async listFrom(path: string, withHidden: boolean, fresh: boolean): Promise<Entry[]> {
    let key = ROOT_KEY;
    for (const part of splitPath(path)) {
      const entry = findEntry((await this.loadFolder(key, fresh)).folder, part);
      if (!entry || entry.kind !== 'folder') throw new FsError(`The folder "${part}" is not there. It may have been moved or deleted.`);
      key = entry.id;
    }
    const { folder } = await this.loadFolder(key, true);
    return folder.entries.filter(e => withHidden || !e.hidden).map(e => ({ ...e }));
  }

  /** The entry at a path, or null if nothing is there. The top folder has no entry. */
  async stat(path: string): Promise<Entry | null> {
    const name = baseName(path);
    if (!name) return null;
    try {
      const siblings = await this.list(parentPath(path), true);
      return findEntry({ v: 1, entries: siblings }, name) ?? null;
    } catch (error) {
      // A damaged folder on the way is not "nothing there": something made in its place would hide what it holds.
      if (error instanceof FsError && !(error instanceof FolderDamaged)) return null;
      throw error;
    }
  }

  /** The ids of the folders along a path, from the top, each inside the one before; null when one is not a folder. */
  async folderIds(path: string): Promise<string[] | null> {
    const parts = splitPath(path);
    const ids: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const entry = await this.stat(joinPath(...parts.slice(0, i + 1)));
      if (entry?.kind !== 'folder') return null;
      ids.push(entry.id);
    }
    return ids;
  }

  /**
   * Where the folders with these ids (as folderIds gave them) are now: a folder renamed on the way, here or in another
   * window, is followed to its new name. Null when one was moved elsewhere or deleted.
   */
  async folderPathOf(ids: string[]): Promise<string | null> {
    const parts: string[] = [];
    for (const id of ids) {
      const found = (await this.list(joinPath(...parts), true)).find(e => e.id === id && e.kind === 'folder');
      if (!found) return null;
      parts.push(found.name);
    }
    return joinPath(...parts);
  }

  async exists(path: string): Promise<boolean> {
    return splitPath(path).length === 0 || (await this.stat(path)) !== null;
  }

  /** A file's bytes; `watch` follows a long read and can stop it (store.ts ReadWatch). */
  async readFile(path: string, watch?: ReadWatch): Promise<Uint8Array> {
    const entry = await this.stat(path);
    if (!entry) throw new FsError(`"${baseName(path)}" is not there. It may have been moved or deleted.`);
    if (entry.kind !== 'file') throw new FsError(`"${entry.name}" is a folder, not a file.`);
    return this.readRecord(entry.id, entry.name, watch);
  }

  async readText(path: string): Promise<string> {
    return fromUtf8.decode(await this.readFile(path));
  }

  // ---- Earlier versions (see Version) --------------------------------------------------------------------------

  /**
   * The file at `path` and its earlier versions, newest first. Versions past VERSION_MAX_AGE (or past VERSIONS_KEPT) are
   * taken away first, in a change of their own.
   */
  async versions(path: string): Promise<{ entry: Entry; versions: Version[] }> {
    const entry = await this.stat(path);
    if (!entry) throw new FsError(`"${baseName(path)}" is not there. It may have been moved or deleted.`);
    if (entry.kind !== 'file') throw new FsError(`"${entry.name}" is a folder; only files have earlier versions.`);
    const list = versionsOf(entry);
    if (!pruneVersions(list, Date.now()).gone.length) return { entry, versions: list };
    const now = await this.changeVersions(path, (e, l) => ({ entry: e, list: pruneVersions(l, Date.now()).keep }));
    return { entry: now, versions: versionsOf(now) };
  }

  /** The contents of one earlier version of the file at `path`. */
  async readVersion(path: string, versionId: string, watch?: ReadWatch): Promise<Uint8Array> {
    const entry = await this.stat(path);
    const v = entry ? versionsOf(entry).find(x => x.id === versionId) : undefined;
    if (!entry || !v) throw new FsError('That earlier version is not there any more. It may have been restored or deleted in another window.');
    return this.readRecord(v.id, entry.name, watch);
  }

  /**
   * Puts an earlier version back as the file's contents. The contents there now become an earlier version first, so a
   * restore can itself be undone; nothing is copied, the two records only change places, in one change. Asked again
   * after an answer that never came (the version is the file now), it is done already.
   */
  async restoreVersion(path: string, versionId: string): Promise<Entry> {
    return this.changeVersions(path, (entry, list) => {
      const v = list.find(x => x.id === versionId);
      if (!v) {
        if (entry.id === versionId) return null;
        throw new FsError('That earlier version is not there any more. It may have been restored or deleted in another window.');
      }
      const now = Date.now();
      const rest = [{ id: entry.id, size: entry.size, modified: entry.modified, kept: now }, ...list.filter(x => x !== v)];
      return { entry: { ...entry, id: v.id, size: v.size, modified: now }, list: rest };
    });
  }

  /** Deletes one earlier version for good. One already gone is no error. */
  async deleteVersion(path: string, versionId: string): Promise<Entry> {
    return this.changeVersions(path, (entry, list) => (list.some(v => v.id === versionId) ? { entry, list: list.filter(v => v.id !== versionId) } : null));
  }

  /**
   * One change to a file's earlier versions: `edit` gives the entry and list as they are to be (null: nothing to do).
   * Every version the new list leaves out, and the rules take away, is deleted in the same change, unless it is the
   * file's own contents now.
   */
  private changeVersions(path: string, edit: (entry: Entry, list: Version[]) => { entry: Entry; list: Version[] } | null): Promise<Entry> {
    return this.change(async c => {
      const { parent, entry } = await c.entry(path);
      if (entry.kind !== 'file') throw new FsError(`"${entry.name}" is a folder; only files have earlier versions.`);
      const before = versionsOf(entry);
      const next = edit(entry, before);
      if (!next) return { result: { ...entry }, changed: [] };
      const { keep } = pruneVersions(next.list, Date.now());
      const updated = withVersions(next.entry, keep);
      const still = new Set([updated.id, ...keep.map(v => v.id)]);
      for (const v of [entry.id, ...before.map(x => x.id)]) if (!still.has(v)) c.drop(v, 'file');
      const folder = await c.folder(parent);
      folder.entries = folder.entries.map(e => (e.id === entry.id ? updated : e));
      c.saveFolder(parent, folder);
      return { result: { ...updated }, changed: [parentPath(path)] };
    });
  }

  // ---- Changing ------------------------------------------------------------------------------------------------

  /**
   * Mends the folder at `path` when a record it is kept in is damaged or gone (FolderDamaged): each damaged record is
   * first kept, whole, as a file beside the folder ("Trash.damaged-2026-12-26-140502.json", hidden when the folder is), then
   * the folder is written again with every entry that can still be read (mendFolderText for a damaged record). Both in one
   * change, over the copies read, so a mend made meanwhile in another window is not done twice. No file or folder record
   * is deleted: what a damaged record no longer names stays in the store (the server's store check lists it). Null when
   * the folder needs no mending. `keptAs` is '' when nothing was there to keep (a part that is gone).
   */
  async mendFolder(path: string): Promise<{ keptAs: string; entries: Entry[] } | null> {
    const name = baseName(path);
    if (!name) return null;
    return this.change(async c => {
      const parentKey = await c.folderKey(parentPath(path));
      const parent = await c.folder(parentKey);
      const entry = findEntry(parent, name);
      if (!entry || entry.kind !== 'folder') return { result: null, changed: [] };
      const record = await this.store.get(entry.id);
      if (!record) return { result: null, changed: [] };
      const damaged: Uint8Array[] = [];
      const damagedKeys: string[] = [];
      let head: { entries: Entry[]; parts: string[] };
      try {
        head = decodeHead(entry.id, record.data);
      } catch {
        const words = fromUtf8.decode(record.data);
        head = { entries: mendFolderText(words), parts: partKeysIn(words) };
        damaged.push(record.data);
        damagedKeys.push(entry.id);
      }
      const segs: Seg[] = [{ key: entry.id, version: record.version, entries: head.entries }];
      let gone = 0;
      for (const k of head.parts) {
        const part = await this.store.get(k);
        if (!part) {
          gone++;
          damagedKeys.push(entry.id);
          continue;
        }
        let entries: Entry[];
        try {
          entries = decodePart(entry.id, part.data);
        } catch {
          entries = mendFolderText(fromUtf8.decode(part.data));
          damaged.push(part.data);
          damagedKeys.push(k);
        }
        segs.push({ key: k, version: part.version, entries });
      }
      if (!damaged.length && !gone) return { result: null, changed: [] };
      let keptAs = '';
      if (damaged.length) {
        const keptName = uniqueName(damagedName(entry.name), parent.entries.map(e => e.name), false);
        const keptId = newKey();
        const bytes = damaged.length === 1 ? damaged[0] : utf8.encode(damaged.map(d => fromUtf8.decode(d)).join('\n'));
        c.putBytes(keptId, bytes);
        parent.entries.push({ name: keptName, id: keptId, kind: 'file', size: bytes.length, modified: Date.now(), ...(entry.hidden ? { hidden: true } : {}) });
        c.saveFolder(parentKey, parent);
        keptAs = joinPath(parentPath(path), keptName);
      }
      const entries = uniqueEntries(segs.flatMap(s => s.entries));
      c.replaceDamaged(entry.id, segs, { v: 1, entries }, damagedKeys);
      return { result: { keptAs, entries: entries.map(e => ({ ...e })) }, changed: [parentPath(path), joinPath(path)] };
    });
  }

  /**
   * Mends the first damaged folder on the way to `path`, the folder itself included, nearest the top first (File
   * Explorer's "Repair this folder", E1): a damaged folder further up stops every folder below it being read. Returns
   * which folder was mended and what mendFolder found, or null when none on the way needed it.
   */
  async repairPath(path: string): Promise<{ path: string; keptAs: string; entries: Entry[] } | null> {
    const parts = splitPath(path);
    for (let i = 1; i <= parts.length; i++) {
      const at = joinPath(...parts.slice(0, i));
      const mended = await this.mendFolder(at);
      if (mended) return { path: at, ...mended };
    }
    return null;
  }

  /**
   * Creates the file, or replaces its contents if it exists. Returns the saved entry. With `replacing` (the id of the copy
   * the person opened; every save makes a new id), a different copy found there at the moment of saving is not replaced:
   * FileChanged is thrown instead, and FileGone when nothing is there any more (deleted or moved meanwhile), rather
   * than making the file again unasked. The check is part of the commit, so a save from another device in between is
   * caught.
   */
  async writeFile(path: string, data: Uint8Array, options: { hidden?: boolean; mustBeNew?: boolean; replacing?: string; id?: string } = {}): Promise<Entry> {
    const name = baseName(path);
    // `id`, the new copy's id, may be chosen by the caller: saveOver keeps it, so a save the server took but whose answer
    // was lost is known as the window's own on its next Save.
    if (options.id !== undefined && !/^[0-9a-f-]{36}$/.test(options.id)) throw new FsError('That is not an id a file can have.');
    // Saving over a file keeps the copy from before as an earlier version (see Version). If storage is full, the save
    // is tried once more without keeping one: a save never fails for the sake of a version.
    let keepVersion = true;
    let keptOne = false;
    try {
      return await this.writeOnce(path, name, data, options, () => keepVersion, kept => (keptOne = kept));
    } catch (error) {
      if (!(keptOne && error instanceof StoreError && error.status === 507)) throw error;
      keepVersion = false;
      return this.writeOnce(path, name, data, options, () => keepVersion, kept => (keptOne = kept));
    }
  }

  private writeOnce(path: string, name: string, data: Uint8Array, options: { hidden?: boolean; mustBeNew?: boolean; replacing?: string; id?: string }, mayKeep: () => boolean, keeping: (kept: boolean) => void): Promise<Entry> {
    return this.change(async c => {
      const parentKey = await c.folderKey(parentPath(path));
      const folder = await c.folder(parentKey);
      const old = findEntry(folder, name);
      // Only a new name is checked: a file made before a name was refused ("nul.txt") must still save in place.
      if (!old) checkName(name);
      if (old && (old.kind === 'folder' || options.mustBeNew)) {
        throw new FsError(takenMessage(old, `There is already ${old.kind === 'folder' ? 'a folder' : 'a file'} called "${old.name}" here.`));
      }
      if (old && options.replacing && old.id !== options.replacing) throw new FileChanged(old.name, old.id);
      if (!old && options.replacing) throw new FileGone(name);
      const id = options.id ?? newKey();
      c.putBytes(id, data);
      const now = Date.now();
      let entry: Entry = { name: old?.name ?? name, id, kind: 'file', size: data.length, modified: now };
      if (options.hidden ?? old?.hidden) entry.hidden = true;
      keeping(false);
      if (old) {
        // The copy from before becomes an earlier version, unless one was kept less than VERSION_GAP ago (autosave
        // cannot flood the list) or this is one of the desktop's own files. A clock far ahead of the newest one's does not
        // stop versions for good.
        let list = versionsOf(old);
        const since = list.length ? now - list[0].kept : Infinity;
        const keep = mayKeep() && makesVersions(path, old) && old.id !== id && !(since >= -VERSION_GAP && since < VERSION_GAP);
        if (keep) {
          list = [{ id: old.id, size: old.size, modified: old.modified, kept: now }, ...list];
          keeping(true);
        } else {
          c.drop(old.id, 'file');
        }
        const { keep: kept, gone } = pruneVersions(list, now);
        for (const v of gone) c.drop(v.id, 'file');
        entry = withVersions(entry, kept);
        folder.entries[folder.entries.indexOf(old)] = entry;
      } else {
        folder.entries.push(entry);
      }
      c.saveFolder(parentKey, folder);
      return { result: { ...entry }, changed: [parentPath(path)] };
    });
  }

  /**
   * Makes several new files in one folder in ONE change, so the folder's record is sent once for all of them, not once
   * per file (the Archive Opener's Extract all: thousands of small files in one folder). All or nothing: a name already
   * there, or used twice in the batch, refuses the whole batch, as writeFile with mustBeNew does for one file.
   * `modified` (ms), when given, is the date the file keeps (the one an archive stores for it); otherwise it is now.
   */
  async writeFiles(folderPath: string, files: Array<{ name: string; data: Uint8Array; modified?: number }>): Promise<Entry[]> {
    if (!files.length) return [];
    for (const f of files) checkName(f.name);
    return this.change(async c => {
      const parentKey = await c.folderKey(folderPath);
      const folder = await c.folder(parentKey);
      const made: Entry[] = [];
      const now = Date.now();
      const names = entryFinder(folder);
      for (const f of files) {
        const old = names.find(f.name);
        if (old) throw new FsError(takenMessage(old, `There is already ${old.kind === 'folder' ? 'a folder' : 'a file'} called "${old.name}" here.`));
        const id = newKey();
        c.putBytes(id, f.data);
        const entry: Entry = { name: f.name, id, kind: 'file', size: f.data.length, modified: keptDate(f.modified) ?? now };
        folder.entries.push(entry);
        names.add(entry);
        made.push({ ...entry });
      }
      c.saveFolder(parentKey, folder);
      return { result: made, changed: [joinPath(folderPath)] };
    });
  }

  async writeText(path: string, text: string, options?: { hidden?: boolean; mustBeNew?: boolean; replacing?: string }): Promise<Entry> {
    return this.writeFile(path, utf8.encode(text), options);
  }

  /**
   * Gives a file a new "modified" time and changes nothing else: only its folder's record is written, and the file's
   * bytes are neither read nor sent again (the Terminal's touch). With `replacing`, as writeFile: a different copy found
   * there is left as it is (FileChanged), and nothing there is FileGone.
   */
  async setModified(path: string, when: number, options: { replacing?: string } = {}): Promise<Entry> {
    const name = baseName(path);
    return this.change(async c => {
      const parentKey = await c.folderKey(parentPath(path));
      const folder = await c.folder(parentKey);
      const old = findEntry(folder, name);
      if (!old && options.replacing) throw new FileGone(name);
      if (!old) throw new FsError(`"${name}" is not there any more. It may have been moved or deleted.`);
      if (old.kind !== 'file') throw new FsError(`"${old.name}" is a folder, not a file.`);
      if (options.replacing && old.id !== options.replacing) throw new FileChanged(old.name, old.id);
      old.modified = when;
      c.saveFolder(parentKey, folder);
      return { result: { ...old }, changed: [parentPath(path)] };
    });
  }

  async mkdir(path: string, options: { hidden?: boolean } = {}): Promise<Entry> {
    const name = baseName(path);
    checkName(name);
    return this.change(async c => {
      const parentKey = await c.folderKey(parentPath(path));
      const folder = await c.folder(parentKey);
      const old = findEntry(folder, name);
      if (old) throw new FsError(takenMessage(old, `There is already ${old.kind === 'folder' ? 'a folder' : 'a file'} called "${old.name}" here.`));
      const id = newKey();
      c.saveFolder(id, { v: 1, entries: [] }, true);
      const entry: Entry = { name, id, kind: 'folder', size: 0, modified: Date.now(), ...(options.hidden ? { hidden: true } : {}) };
      folder.entries.push(entry);
      c.saveFolder(parentKey, folder);
      return { result: { ...entry }, changed: [parentPath(path)] };
    });
  }

  /** Creates any missing folders along a path (for the desktop's own System folder and its settings). A file in the way is refused. */
  async ensureFolder(path: string, options: { hidden?: boolean } = {}): Promise<void> {
    const parts = splitPath(path);
    for (let i = 1; i <= parts.length; i++) {
      const sub = joinPath(...parts.slice(0, i));
      let there = await this.stat(sub);
      if (!there) {
        try {
          await this.mkdir(sub, i === parts.length ? options : {});
          continue;
        } catch (error) {
          // Made in another window at the same moment: theirs will do, as long as it is a folder.
          there = error instanceof FsError ? await this.stat(sub) : null;
          if (!there) throw error;
        }
      }
      if (there.kind !== 'folder') throw new FsError(`"${there.name}" is a file, not a folder.`);
    }
  }

  async rename(path: string, newName: string): Promise<Entry> {
    checkName(newName);
    return this.change(async c => {
      const { parent, entry } = await c.entry(path);
      const folder = await c.folder(parent);
      const clash = findEntry(folder, newName);
      if (clash && clash.id !== entry.id) throw new FsError(takenMessage(clash, `There is already something called "${clash.name}" here.`));
      const renamed = { ...entry, name: newName };
      folder.entries = folder.entries.map(e => (e.id === entry.id ? renamed : e));
      c.saveFolder(parent, folder);
      return { result: renamed, changed: [parentPath(path)] };
    });
  }

  /**
   * Moves entries into a folder, keeping their names. A name already taken there refuses the whole move (nothing is moved),
   * or with `keepBoth` the moved item gets " (2)", " (3)"... added, in the same change, so nothing is renamed and then left.
   */
  async move(paths: string[], toFolder: string, options: { keepBoth?: boolean } = {}): Promise<Entry[]> {
    return this.change(async c => {
      const destKey = await c.folderKey(toFolder);
      const ancestors = await this.ancestorKeys(c, toFolder);
      const moved: Entry[] = [];
      const changed = new Set([joinPath(toFolder)]);
      // Thousands of items at once: each folder they leave is read once and written once, and the names in the folder
      // they go to are looked up in one finder and one set kept up to date, not gone through again for each item.
      const dest = await c.folder(destKey);
      const names = entryFinder(dest);
      const taken = new Set(dest.entries.map(e => nameKey(e.name)));
      const leaving = new Map<string, Set<string>>();
      for (const { path, parent, entry } of await placedAt(c, outermost(paths))) {
        if (parent === destKey) continue;
        if (entry.kind === 'folder' && ancestors.includes(entry.id)) {
          throw new FsError(`"${entry.name}" cannot be moved into itself or one of its own folders.`);
        }
        let ids = leaving.get(parent);
        if (!ids) leaving.set(parent, (ids = new Set()));
        ids.add(entry.id);
        const clash = names.find(entry.name);
        if (clash && !options.keepBoth) throw new FsError(takenMessage(clash, `"${toFolder}" already has something called "${clash.name}".`) + ' Nothing was moved.');
        const placed = clash ? { ...entry, name: uniqueNameAmong(entry.name, taken, entry.kind === 'folder') } : entry;
        dest.entries.push(placed);
        names.add(placed);
        taken.add(nameKey(placed.name));
        moved.push({ ...placed });
        changed.add(parentPath(path));
      }
      for (const [parent, ids] of leaving) {
        const from = await c.folder(parent);
        from.entries = from.entries.filter(e => !ids.has(e.id));
        c.saveFolder(parent, from);
      }
      if (moved.length) c.saveFolder(destKey, dest);
      return { result: moved, changed: [...changed] };
    });
  }

  /**
   * Copies entries into a folder. A name already taken there gets " (2)", " (3)"... added. An ordinary copy is one save,
   * all or nothing. A big one (more than COPY_FILES_AT_ONCE files, COPY_BYTES_AT_ONCE bytes or COPY_RECORDS_AT_ONCE
   * records with its folders, which one save could not
   * carry) is written in parts: first the files' records, a batch at a time, where no folder names them yet; then, in
   * one last save, the copy's folders and its name in `toFolder`. So nothing of the copy can be seen, or opened half
   * made, before it is all there. If a batch fails, what was written is deleted again and the person is told nothing
   * was added.
   *
   * `stopped` (the Terminal's Ctrl+C) is asked between files: once it says true, the copy is called off with an FsError,
   * and, as with a failed batch, nothing of it is added and the records already written are cleared away.
   */
  async copy(paths: string[], toFolder: string, options: { stopped?: () => boolean } = {}): Promise<Entry[]> {
    const stopped = options.stopped ?? (() => false);
    let look: CopyLook;
    try {
      look = await this.copyLook(paths, toFolder, false, stopped);
    } catch (error) {
      if (!(error instanceof StaleRead)) throw error;
      look = await this.copyLook(paths, toFolder, true, stopped);
    }
    // Few files but very many folders is big too: every folder is a record of the same save.
    if (look.files.length <= COPY_FILES_AT_ONCE && look.bytes <= COPY_BYTES_AT_ONCE && look.files.length + look.folderRecords <= COPY_RECORDS_AT_ONCE) {
      return this.copyAtOnce(paths, toFolder, stopped);
    }
    // Looked at again from fresh copies of every folder: the parts are written from this look, not checked again later.
    return this.copyInParts(await this.copyLook(paths, toFolder, true, stopped), toFolder, stopped);
  }

  private async copyAtOnce(paths: string[], toFolder: string, stopped: () => boolean): Promise<Entry[]> {
    return this.change(async c => {
      const destKey = await c.folderKey(toFolder);
      const ancestors = await this.ancestorKeys(c, toFolder);
      const copies: Entry[] = [];
      // The names taken in the folder pasted into, made once and kept up to date (thousands of items pasted at once).
      const taken = new Set((await c.folder(destKey)).entries.map(e => nameKey(e.name)));
      for (const entry of await entriesAt(c, outermost(paths))) {
        if (entry.kind === 'folder' && ancestors.includes(entry.id)) {
          throw new FsError(`"${entry.name}" cannot be copied into itself.`);
        }
        const dest = await c.folder(destKey);
        const copy = await this.copyEntry(c, entry, uniqueNameAmong(entry.name, taken, entry.kind === 'folder'), stopped);
        dest.entries.push(copy);
        taken.add(nameKey(copy.name));
        c.saveFolder(destKey, dest);
        copies.push({ ...copy });
      }
      return { result: copies, changed: [joinPath(toFolder)] };
    });
  }

  /** What copying these paths would make, under new ids. Reads only; `fresh` forgets every remembered folder first. */
  private async copyLook(paths: string[], toFolder: string, fresh: boolean, stopped: () => boolean): Promise<CopyLook> {
    if (fresh) this.cache.clear();
    const c = new Change(this, fresh);
    const ancestors = await this.ancestorKeys(c, toFolder);
    const look: CopyLook = { tops: [], files: [], bytes: 0, folderRecords: 0 };
    const walk = async (entry: Entry, name: string): Promise<CopyNode> => {
      if (stopped()) throw copyStopped();
      const id = newKey();
      if (entry.kind === 'file') {
        look.files.push({ from: entry.id, to: id, name: entry.name, size: entry.size });
        look.bytes += entry.size;
        return { entry: withVersions({ ...entry, id, name }, []), from: entry.id };
      }
      const children: CopyNode[] = [];
      for (const child of (await c.folder(entry.id)).entries) children.push(await walk(child, child.name));
      look.folderRecords += Math.max(1, Math.ceil(children.length / PART_ENTRIES));
      return { entry: withVersions({ ...entry, id, name }, []), from: entry.id, children };
    };
    for (const entry of await entriesAt(c, outermost(paths))) {
      if (entry.kind === 'folder' && ancestors.includes(entry.id)) throw new FsError(`"${entry.name}" cannot be copied into itself.`);
      look.tops.push(await walk(entry, entry.name));
    }
    return look;
  }

  /** The big copy (see copy). */
  private async copyInParts(look: CopyLook, toFolder: string, stopped: () => boolean): Promise<Entry[]> {
    const where = baseName(joinPath(toFolder)) || 'your files';
    // The last save holds every folder record of the copy: a tree of thousands of folders cannot be copied at once.
    if (look.folderRecords > COPY_RECORDS_AT_ONCE) {
      throw new FsError(`That has too many folders to copy in one go (${look.folderRecords.toLocaleString('en-GB')} folder records). Nothing was added to "${where}". Copy a few folders at a time.`);
    }
    const written: string[] = [];
    let sending: string[] = [];
    try {
      for (const batch of copyBatches(look.files)) {
        if (stopped()) throw copyStopped();
        sending = batch.map(f => f.to);
        const ops: StoreOp[] = new Array(batch.length);
        let next = 0;
        const reader = async (): Promise<void> => {
          while (next < batch.length) {
            if (stopped()) throw copyStopped();
            const i = next++;
            const record = await this.store.get(batch[i].from);
            if (!record) throw new FsError(`"${batch[i].name}" is not there any more. It may have been deleted in another window.`);
            ops[i] = { op: 'put', key: batch[i].to, expect: '', data: record.data };
          }
        };
        await Promise.all(Array.from({ length: Math.min(PART_READS_AT_ONCE, batch.length) }, reader));
        await this.commitPart(ops);
        written.push(...sending);
        sending = [];
      }
    } catch (error) {
      // Its answer lost, the failed batch may still have been written: its keys are cleared too (deleting a key that is
      // not there is no harm).
      await this.clearUnnamed([...written, ...sending]);
      throw new FsError(`Copying stopped part-way, so nothing was added to "${where}". ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      return await this.change(async c => {
        const destKey = await c.folderKey(toFolder);
        const ancestors = await this.ancestorKeys(c, toFolder);
        const dest = await c.folder(destKey);
        const place = (node: CopyNode): void => {
          if (!node.children) return;
          for (const child of node.children) place(child);
          c.saveFolder(node.entry.id, { v: 1, entries: node.children.map(k => ({ ...k.entry })) }, true);
        };
        const copies: Entry[] = [];
        const taken = new Set(dest.entries.map(e => nameKey(e.name)));
        for (const top of look.tops) {
          // The folder pasted into may have been moved into the one copied since the look.
          if (top.children && ancestors.includes(top.from)) throw new FsError(`"${top.entry.name}" cannot be copied into itself.`);
          place(top);
          const copy = { ...top.entry, name: uniqueNameAmong(top.entry.name, taken, top.entry.kind === 'folder') };
          dest.entries.push(copy);
          taken.add(nameKey(copy.name));
          copies.push({ ...copy });
        }
        c.saveFolder(destKey, dest);
        return { result: copies, changed: [joinPath(toFolder)] };
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      // No answer, or a stumble (the server unreachable, a gateway's 5xx): the last save may have gone through with its
      // answer lost. Then the copy is there, and is kept; its files must not be cleared away under it.
      if (error instanceof StoreError && (error.status === 0 || error.status >= 500)) {
        let there: Entry[] | null = null;
        try {
          there = await this.list(toFolder, true);
        } catch {
          // Cannot be told now.
        }
        const tops = new Set(look.tops.map(t => t.entry.id));
        const landed = there?.filter(e => tops.has(e.id)) ?? [];
        if (landed.length) {
          for (const listener of this.listeners) listener([joinPath(toFolder)]);
          return landed.map(e => ({ ...e }));
        }
        if (!there) throw new FsError(`The copy may not have finished: the server's answer to its last part did not come. Look in "${where}" before copying again. ${why}`);
      }
      // Refused, or not there after all: nothing names the files written, so they are cleared away.
      await this.clearUnnamed(written);
      throw new FsError(`Copying stopped at the last step, so nothing was added to "${where}". ${why}`);
    }
  }

  /**
   * Writes one batch of a big copy's file records (new keys no folder names yet), tried again while the server cannot be
   * reached or stumbles. Its keys are new, so a "these are already there" on a later try means the earlier try went
   * through with its answer lost (a save is all or nothing).
   */
  private async commitPart(ops: StoreOp[]): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.store.commit(ops);
        return;
      } catch (error) {
        if (attempt > 1 && error instanceof StoreConflict) return;
        const passing = error instanceof StoreError && (error.status === 0 || error.status >= 500);
        if (!passing || attempt >= 3) throw error;
        await new Promise(resolve => setTimeout(resolve, 500 * attempt));
      }
    }
  }

  private async copyEntry(c: Change, entry: Entry, name: string, stopped: () => boolean): Promise<Entry> {
    // Nothing is saved until every file is read, so a stop here adds nothing and leaves nothing behind.
    if (stopped()) throw copyStopped();
    const id = newKey();
    if (entry.kind === 'file') {
      c.putBytes(id, await c.bytesOf(entry));
    } else {
      const children: Entry[] = [];
      for (const child of (await c.folder(entry.id)).entries) children.push(await this.copyEntry(c, child, child.name, stopped));
      c.saveFolder(id, { v: 1, entries: children }, true);
    }
    // A copy keeps the time its original was last changed, as other desktops do. It starts with no earlier versions:
    // they are the original's records, and two entries naming one record would lose it when either is deleted.
    return withVersions({ ...entry, id, name }, []);
  }

  /**
   * Deletes entries and everything inside them, all at once. With `ids` (the copies as listed before): only an entry
   * still that same copy goes; one saved again or gone since is left alone, in the same commit, so a change made in
   * between is never deleted. Returns how many went.
   */
  async remove(paths: string[], options: { ids?: string[] } = {}): Promise<number> {
    const only = options.ids ? new Set(options.ids) : null;
    const { count, later } = await this.change(async c => {
      const changed = new Set<string>();
      let count = 0;
      const files: string[] = [];
      for (const path of outermost(paths)) {
        if (only) {
          const now = findEntry(await c.folder(await c.folderKey(parentPath(path))), baseName(path));
          if (!now || !only.has(now.id)) continue;
        }
        const { parent, entry } = await c.entry(path);
        const records: Array<{ key: string; kind: 'file' | 'folder' }> = [];
        await c.collect(entry, records);
        for (const r of records) {
          if (r.kind === 'folder') c.drop(r.key, 'folder');
          else files.push(r.key);
        }
        const folder = await c.folder(parent);
        folder.entries = folder.entries.filter(e => e.id !== entry.id);
        c.saveFolder(parent, folder);
        changed.add(parentPath(path));
        count++;
      }
      // Up to DELETES_AT_ONCE files go in this same save, all or nothing. More would make a save the server refuses
      // (a folder that could be put in the Recycle Bin but never emptied from it): then this save takes the items out
      // of their folders and deletes every folder record under them, still all at once and checked against the
      // versions read, and the files' records, which nothing names any more, are cleared afterwards in batches. Their
      // keys go on the leftovers list in this same save, so what a closed page or a refused batch leaves is cleared later.
      const later = files.length > DELETES_AT_ONCE ? files : [];
      if (!later.length) for (const key of files) c.drop(key, 'file');
      else if (await this.noteLeftovers(c, later, [])) changed.add(`/${SYSTEM_FOLDER}`);
      return { result: { count, later }, changed: [...changed] };
    });
    await this.clearUnnamed(later);
    return count;
  }

  /**
   * In change `c`: the leftovers list (LEFTOVERS_PATH) with `add` put on and `cleared` taken off, written as a new
   * record as every file save is, or taken away when nothing is left on it. False when there was nothing to write (or no
   * System folder to keep it in). An old list that cannot be read is replaced, never a reason for the change to fail.
   */
  private async noteLeftovers(c: Change, add: string[], cleared: string[]): Promise<boolean> {
    const system = findEntry(await c.folder(ROOT_KEY), SYSTEM_FOLDER);
    if (system?.kind !== 'folder') return false;
    const folder = await c.folder(system.id);
    const old = findEntry(folder, LEFTOVERS_NAME);
    if (old && old.kind !== 'file') return false;
    const record = old ? await this.store.get(old.id) : null;
    const keys = new Set(record ? leftoverKeys(record.data) : []);
    for (const key of cleared) keys.delete(key);
    for (const key of add) if (isPartKey(key)) keys.add(key);
    if (!old && !keys.size) return false;
    if (old) {
      c.drop(old.id, 'file');
      folder.entries = folder.entries.filter(e => e !== old);
    }
    if (keys.size) {
      const data = utf8.encode(JSON.stringify({ v: 1, keys: [...keys] }));
      const id = newKey();
      c.putBytes(id, data);
      folder.entries.push({ name: LEFTOVERS_NAME, id, kind: 'file', size: data.length, modified: Date.now(), hidden: true });
    }
    c.saveFolder(system.id, folder);
    return true;
  }

  /** Changes the leftovers list on its own (see noteLeftovers); a list that could not be changed now is left as it is. */
  private async updateLeftovers(add: string[], cleared: string[]): Promise<void> {
    if (!add.length && !(await this.stat(LEFTOVERS_PATH))) return;
    try {
      await this.change(async c => ({ result: null, changed: (await this.noteLeftovers(c, add, cleared)) ? [`/${SYSTEM_FOLDER}`] : [] }));
    } catch (error) {
      console.warn('The list of deleted files\' records still to clear could not be updated just now.', error);
    }
  }

  private leftoversRun: Promise<void> | null = null;

  /**
   * Clears the records on the leftovers list (what a big delete or a stopped copy could not clear at the time: the page
   * was closed, or the server refused), a batch at a time; the shell calls it with its other tidying. One run at a time.
   */
  clearLeftovers(): Promise<void> {
    this.leftoversRun ??= (async () => {
      try {
        const entry = await this.stat(LEFTOVERS_PATH);
        if (entry?.kind !== 'file') return;
        const record = await this.store.get(entry.id);
        const keys = record ? leftoverKeys(record.data) : [];
        if (keys.length) await this.clearUnnamed(keys);
        else await this.updateLeftovers([], []);
      } finally {
        this.leftoversRun = null;
      }
    })();
    return this.leftoversRun;
  }

  /**
   * Deletes file records that no folder names any more (what a big delete leaves, see remove), a batch at a time, each
   * tried a few times. What is deleted is already gone from every folder, so a batch that still fails is given up with a
   * warning in the console: the person's files are as they asked. What was cleared comes off the leftovers list and
   * what was not goes on it (a stopped copy's records were not on it yet), so a later clearLeftovers finishes the job.
   */
  private async clearUnnamed(keys: string[]): Promise<void> {
    if (!keys.length) return;
    for (let from = 0; from < keys.length; from += DELETES_AT_ONCE) {
      const ops: StoreOp[] = keys.slice(from, from + DELETES_AT_ONCE).map(key => ({ op: 'del', key, expect: '*' }));
      for (let attempt = 1; ; attempt++) {
        try {
          await this.store.commit(ops);
          break;
        } catch (error) {
          if (attempt >= 3) {
            console.warn(`${keys.length - from} records of deleted files could not be cleared from the server just now; they are cleared later.`, error);
            await this.updateLeftovers(keys.slice(from), keys.slice(0, from));
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 500 * attempt));
        }
      }
    }
    await this.updateLeftovers([], keys);
  }

  /** The keys of a folder and every folder above it, for refusing to move a folder into itself. */
  private async ancestorKeys(c: Change, path: string): Promise<string[]> {
    const parts = splitPath(path);
    const keys: string[] = [];
    for (let i = 0; i <= parts.length; i++) keys.push(await c.folderKey(joinPath(...parts.slice(0, i))));
    return keys;
  }
}
