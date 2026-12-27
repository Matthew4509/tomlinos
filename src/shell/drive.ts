// A folder on a drive (a USB stick, a second hard disk, any folder of the computer) that the person picked, for Files'
// "Copy to a drive..." / "Copy from a drive..." and AI Models' "Save model to a drive..." / "Load model from a
// drive...". Chrome and Edge give the page a folder through the File System Access API (showDirectoryPicker), and only
// the folder picked, only after the person picked it. Firefox and Safari have no such picker: they get a plain message,
// a download instead of a write, and a folder upload (<input webkitdirectory>) instead of a read.
//
// Everything is streamed: files are read with File.stream() and written with createWritable() a piece at a time, so a
// model of gigabytes is never held in memory. A write goes to a hidden copy the browser keeps until close(): a
// stopped write (abort()) leaves the file on the drive as it was. Nothing on a drive is replaced without asking first.

/** The parts of the File System Access API used here (written out: not every TypeScript DOM library has them yet). */
export interface DriveWritable {
  write(data: Uint8Array | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}
export interface DriveFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<DriveWritable>;
}
export interface DriveDirHandle {
  readonly kind: 'directory';
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DriveFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DriveDirHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<DriveFileHandle | DriveDirHandle>;
}
type Picker = (options?: { mode?: 'read' | 'readwrite'; id?: string; startIn?: string }) => Promise<DriveDirHandle>;

/** Whether this browser can be given a folder on a drive to read and write (Chrome and Edge on a computer). */
export function hasFolderPicker(): boolean {
  return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

/** The plain words for a browser without the folder picker. */
export const NO_FOLDER_PICKER = 'This browser cannot be given a folder on a drive (only Chrome and Edge on a computer can).';

/** One name inside a folder: a single part, no path, nothing a drive's file system would read as something else. */
export function driveNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name) return 'it has no name';
  if (name.length > 200) return 'its name is too long';
  if (name === '.' || name === '..' || /[/\\:*?"<>|\u0000-\u001f]/.test(name)) return 'its name is not a plain file name';
  if (/[. ]$/.test(name)) return 'its name ends in a dot or a space';
  return null;
}

/** A folder the person picked (or one inside it). Read-only when it came from a folder upload (Firefox, Safari). */
export interface DriveFolder {
  readonly name: string;
  /** The file of this name directly in this folder, or null. */
  file(name: string): Promise<File | null>;
  /** The names in this folder: files and folders. */
  entries(): Promise<Array<{ name: string; kind: 'file' | 'folder' }>>;
  /** A folder inside this one (made when `create` and it is not there), or null. */
  folder(name: string, create?: boolean): Promise<DriveFolder | null>;
  /** Present only when the folder can be written to. A new file's (or a replaced one's) writer. */
  write?(name: string): Promise<DriveWritable>;
  remove?(name: string): Promise<void>;
}

const missing = (error: unknown): boolean => ['NotFoundError', 'TypeMismatchError'].includes((error as Error)?.name);

export function folderFromHandle(dir: DriveDirHandle): DriveFolder {
  const check = (name: string) => {
    const why = driveNameProblem(name);
    if (why) throw new Error(`“${name}” cannot be used on a drive: ${why}.`);
  };
  return {
    name: dir.name,
    async file(name) {
      check(name);
      try {
        return await (await dir.getFileHandle(name)).getFile();
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async entries() {
      const out: Array<{ name: string; kind: 'file' | 'folder' }> = [];
      for await (const e of dir.values()) out.push({ name: e.name, kind: e.kind === 'file' ? 'file' : 'folder' });
      return out;
    },
    async folder(name, create = false) {
      check(name);
      try {
        return folderFromHandle(await dir.getDirectoryHandle(name, { create }));
      } catch (error) {
        if (missing(error) && !create) return null;
        throw error;
      }
    },
    async write(name) {
      check(name);
      return (await dir.getFileHandle(name, { create: true })).createWritable({ keepExistingData: false });
    },
    async remove(name) {
      check(name);
      await dir.removeEntry(name).catch(error => {
        if (!missing(error)) throw error;
      });
    },
  };
}

/** The files of a folder upload (each with webkitRelativePath "Folder/inner/name"), as a read-only folder. */
export function folderFromFiles(files: File[]): DriveFolder {
  type Node = { files: Map<string, File>; dirs: Map<string, Node> };
  const make = (): Node => ({ files: new Map(), dirs: new Map() });
  const root = make();
  let top = '';
  for (const f of files) {
    const parts = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/').filter(Boolean);
    top ||= parts.length > 1 ? parts[0] : '';
    let at = root;
    for (const part of parts.slice(parts.length > 1 ? 1 : 0, -1)) {
      let next = at.dirs.get(part);
      if (!next) at.dirs.set(part, next = make());
      at = next;
    }
    at.files.set(parts[parts.length - 1], f);
  }
  const wrap = (node: Node, name: string): DriveFolder => ({
    name,
    file: async n => node.files.get(n) ?? null,
    entries: async () => [...[...node.files.keys()].map(n => ({ name: n, kind: 'file' as const })), ...[...node.dirs.keys()].map(n => ({ name: n, kind: 'folder' as const }))],
    folder: async n => (node.dirs.has(n) ? wrap(node.dirs.get(n)!, n) : null),
  });
  return wrap(root, top);
}

/**
 * Asks the person for a folder (Chrome, Edge). Null when they closed the picker. `id` lets the browser open the picker
 * where the same kind of pick was made last time.
 */
export async function pickDriveFolder(mode: 'read' | 'readwrite', id: string): Promise<DriveFolder | null> {
  const picker = (globalThis as { showDirectoryPicker?: Picker }).showDirectoryPicker;
  if (!picker) return null;
  try {
    return folderFromHandle(await picker({ mode, id }));
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') return null;
    throw error;
  }
}

/** Opens a folder upload (Firefox, Safari: read-only). Null when nothing was picked. */
export function pickUploadFolder(): Promise<DriveFolder | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.setAttribute('webkitdirectory', '');
    input.className = 'visually-hidden';
    input.tabIndex = -1;
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])];
      input.remove();
      resolve(files.length ? folderFromFiles(files) : null);
    }, { once: true });
    input.addEventListener('cancel', () => {
      input.remove();
      resolve(null);
    }, { once: true });
    document.body.append(input);
    input.click();
  });
}

/**
 * Copies a stream into a writer a piece at a time. Stops (and abort()s the writer, so the file on the drive stays as it
 * was) when `signal` is aborted; returns false then. A failure also aborts the writer, then throws.
 */
export async function streamInto(source: ReadableStream<Uint8Array>, out: DriveWritable, signal: AbortSignal, onChunk?: (chunk: Uint8Array) => void): Promise<boolean> {
  const reader = source.getReader();
  try {
    for (;;) {
      if (signal.aborted) {
        await out.abort().catch(() => undefined);
        return false;
      }
      const { value, done } = await reader.read();
      if (done) break;
      onChunk?.(value);
      await out.write(value);
    }
    if (signal.aborted) {
      await out.abort().catch(() => undefined);
      return false;
    }
    await out.close();
    return true;
  } catch (error) {
    await out.abort().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
    if (signal.aborted) void source.cancel().catch(() => undefined);
  }
}
