// Archive Opener's Extract, without its window: the chosen entries are written into a new folder named after the
// archive, each file with the date the archive stores for it. Two entries whose names come to the same one in a folder
// get " (2)" rather than one writing over the other; folders nested deeper than MAX_DEPTH, files locked with a
// password and damaged files are left out and counted; the files of one folder go in batches, one save each. The
// window (../archive.ts) chooses the folder, shows the progress and the Stop button, and says how it went.
import { joinPath, nameKey, uniqueNameAmong } from '../../fs/names.ts';
import { ArchiveError, ArchiveStopped, type ArchiveEntry } from '../../core/unzip.ts';
import { formatSize } from '../../core/format.ts';
import { StoreError } from '../../store/store.ts';

/** Folders inside folders an extract makes, at most: a deeper entry is left out (and said), not a near-endless walk. */
export const MAX_DEPTH = 64;

/** Extract writes the files of one folder this many at a time (or this many bytes), one save per batch. */
export const BATCH_FILES = 500;
export const BATCH_BYTES = 4 * 1024 * 1024;

/** What Extract needs of the file system. */
export interface ExtractFs {
  mkdir(path: string): Promise<{ name: string }>;
  ensureFolder(path: string): Promise<unknown>;
  writeFiles(folder: string, files: Array<{ name: string; data: Uint8Array; modified?: number }>): Promise<unknown>;
}

/** How an extract is going, kept up to date as it runs (so a failure part way can still say how far it got). */
export interface ExtractRun {
  /** Files written so far. */
  done: number;
  /** Entries left out for being nested too deep. */
  deep: number;
  /** What could not come out (locked, damaged), and what came out under another name. */
  skipped: string[];
  renamed: string[];
  /** The files chosen. */
  fileCount: number;
  /** The folder made for them: its name on disk, and its path ('' until it is made). */
  target: string;
  root: string;
}

export const extractRun = (pick: ArchiveEntry[]): ExtractRun => ({ done: 0, deep: 0, skipped: [], renamed: [], fileCount: pick.filter(p => !p.folder).length, target: '', root: '' });

const keyOf = (parts: string[]) => parts.map(nameKey).join('/');

/**
 * Extracts `pick` into a new folder `name` (or the name the file system gives it) inside `folder`, filling `run` as it
 * goes. 'stopped' when `stopped()` turned true (what was written stays), 'aborted' when `aborted()` did (the window
 * closed). `signal`, aborted with Stop, ends a long unpack part-way; a file whose unpack Stop came during is not saved.
 * An ArchiveError from the archive itself, or a file system error, is thrown.
 */
export async function extractEntries(
  fs: ExtractFs, pick: ArchiveEntry[], folder: string, name: string, run: ExtractRun,
  o: { stopped: () => boolean; aborted: () => boolean; reaching?: (n: number, shownAs: string) => void; signal?: AbortSignal },
): Promise<'done' | 'stopped' | 'aborted'> {
  // Files looked at so far (written, waiting in a batch, or left out), for "Extracting 12 of 300".
  let reached = 0;
  // The names given out in each folder (files and folders alike): two entries whose names come to the same one there
  // ("a.txt" and "A.TXT", "q?.txt" and "q_.txt", "café" written two ways, a file "x" and a folder "x/") get " (2)"
  // rather than one writing over the other or the extract stopping.
  const given = new Map<string, Set<string>>();
  // Each folder in the archive (by its folded path) -> the name it was given on disk.
  const folderNames = new Map<string, string>();
  run.target = (await fs.mkdir(joinPath(folder, name))).name;
  const root = (run.root = joinPath(folder, run.target));
  const giveName = (dir: string[], wanted: string, isFolder: boolean, shownAs: string): string => {
    // Kept as name keys, one set per folder: an archive of thousands of files in one folder is not gone through again
    // for each.
    const names = given.get(keyOf(dir)) ?? new Set<string>();
    const got = uniqueNameAmong(wanted, names, isFolder);
    names.add(nameKey(got));
    given.set(keyOf(dir), names);
    if (got !== wanted) run.renamed.push(`${shownAs} came out as “${got}”`);
    return got;
  };
  /** Makes the folders of `parts` (as named on disk) and returns their names on disk. */
  const ensure = async (parts: string[]): Promise<string[]> => {
    const real: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const key = keyOf(parts.slice(0, i + 1));
      let got = folderNames.get(key);
      if (got === undefined) {
        got = giveName(real, parts[i], true, `the folder “${parts.slice(0, i + 1).join('/')}/”`);
        await fs.ensureFolder(joinPath(root, ...real, got));
        folderNames.set(key, got);
      }
      real.push(got);
    }
    return real;
  };
  // Files of one folder are written in batches, one save each, so the folder's list is sent once per batch, not once
  // per file (which grew with the square of the count: thousands of files took hours). A batch is all or nothing.
  let batch: Array<{ name: string; data: Uint8Array; modified?: number }> = [];
  // Each batch file's name as the archive shows it, for "left out" words.
  let batchShown: string[] = [];
  let batchDir = '';
  let batchBytes = 0;
  /** The server's own refusal of a save as too big for one request (its 413). A full store (507) is not this. */
  const tooBig = (error: unknown) => error instanceof StoreError && error.status === 413;
  const flush = async () => {
    if (!batch.length) return;
    const files = batch;
    const shown = batchShown;
    batch = [];
    batchShown = [];
    batchBytes = 0;
    try {
      await fs.writeFiles(batchDir, files);
      run.done += files.length;
      return;
    } catch (error) {
      // Refused whole as too big for one save, so nothing of it was written: each file is sent on its own, and one the
      // server will not take even alone is left out and named. Any other failure (a full store, say) stops the extract.
      if (!tooBig(error)) throw error;
    }
    for (let i = 0; i < files.length; i++) {
      try {
        await fs.writeFiles(batchDir, [files[i]]);
        run.done++;
      } catch (error) {
        if (!tooBig(error)) throw error;
        run.skipped.push(`“${shown[i]}” (${formatSize(files[i].data.length)}) is too big for this server to take in one save`);
      }
    }
  };
  for (const e of pick) {
    if (o.aborted()) return 'aborted';
    if (o.stopped()) break;
    // A file's depth is the folders it sits in (its name is not one); a folder's counts itself. A file in exactly
    // MAX_DEPTH folders comes out, as "more than 64 folders deep" says.
    if ((e.folder ? e.parts.length : e.parts.length - 1) > MAX_DEPTH) {
      run.deep++;
      continue;
    }
    if (e.folder) {
      await ensure(e.parts);
      continue;
    }
    const shownAs = e.parts.join('/');
    o.reaching?.(++reached, shownAs);
    if (e.locked) {
      run.skipped.push(`“${shownAs}” is locked with a password`);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await e.read(o.signal);
    } catch (error) {
      if (error instanceof ArchiveStopped) {
        if (o.aborted()) return 'aborted';
        break;
      }
      // A damaged or unreadable file is left out and named; the rest still come out.
      if (!(error instanceof ArchiveError)) throw error;
      run.skipped.push(error.message);
      continue;
    }
    if (o.aborted()) return 'aborted';
    // Stop pressed while this file was being unpacked: it is not sent, as Stop said nothing more would be.
    if (o.stopped()) break;
    const dir = await ensure(e.parts.slice(0, -1));
    const fileName = giveName(dir, e.parts[e.parts.length - 1], false, `“${shownAs}”`);
    const dirPath = joinPath(root, ...dir);
    if (batch.length && batchDir !== dirPath) await flush();
    batchDir = dirPath;
    // Each file keeps the date the archive stores for it (today's only when it stores none).
    batch.push({ name: fileName, data: bytes, modified: e.modified });
    batchShown.push(shownAs);
    batchBytes += bytes.length;
    if (batch.length >= BATCH_FILES || batchBytes >= BATCH_BYTES) await flush();
    if (o.stopped()) break;
  }
  await flush();
  return o.stopped() ? 'stopped' : 'done';
}
