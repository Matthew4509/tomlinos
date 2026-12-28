// Reader: the book reader (public/reader/, the same one the front page and the lock screen show), in a window, for a
// signed-in person. Here it also has the Gutenberg library (server/api/books.php) and My books: this window answers
// the Reader's handshake, so its Save button says "Save to TOMLIN OS" and each saved book is a text file in
// Documents › Books, listed in a hidden index (/System/reader-books.json) with where it came from. Only this window's
// own frame is answered: the lock screen's Reader gets nothing, so a locked screen shows no saved books.
import { h, on } from '../core/dom.ts';
import { baseName, cleanName, joinPath, splitExtension, uniqueName } from '../fs/names.ts';
import { extensionOf } from '../shell/filetypes.ts';
import type { AppDef } from '../shell/types.ts';
import type { FileSystem } from '../fs/fs.ts';
import { FileChanged, FsError } from '../fs/errors.ts';
import { jsonFile, UNCHANGED } from '../shell/jsonfile.ts';
import { serialQueue } from '../core/serial.ts';
import { decodeFile } from '../core/textfile.ts';
import { APPS } from './catalog.ts';
import { around, offerDocument } from '../ai/tools/surfaces.ts';

/** About how many letters one part of a book is, for the AI's tools (cut at a line break). */
export const PART_LETTERS = 3000;

/** A book's text in parts of about PART_LETTERS letters, each cut at a line break where one is near. */
export function inParts(text: string): string[] {
  const parts: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(text.length, at + PART_LETTERS);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      if (nl > at + PART_LETTERS / 2) end = nl + 1;
    }
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts.length ? parts : [''];
}

export const BOOKS_FOLDER = '/Documents/Books';
export const SHELF_PATH = '/System/reader-books.json';
/** Where each Gutenberg book was left (chapter, how far through), kept with the person's files, not in the browser. */
export const PLACES_PATH = '/System/reader-places.json';
const PLACES_MAX = 500;
/** A place the store would not take is tried again this often, and the person told when one is this long unkept. */
const PLACE_RETRY_MS = 30000;
const PLACE_TELL_MS = 60000;
type Place = { chapter: number; ratio: number };
/** The largest book file the Reader opens from the files. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

export interface SavedBook {
  id: number;
  title: string;
  author: string;
  years: string;
  genres: string[];
  saved: number;
  /** The book's text file in Documents › Books. */
  path: string;
  /** The id of the copy the Reader wrote there: a file with another id was changed since (edited by the person). */
  fileId?: string;
}

/** A file name for a book: its title and author, without characters a file name cannot hold, at most 100 letters. */
export function bookFileName(title: string, author: string): string {
  const base = `${title} - ${author}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
  // Cut to whole letters, then made a usable name: cleanName drops direction marks and the like, and keeps the name under
  // the 255-byte limit (100 Chinese or Japanese letters are 300 bytes).
  const short = cleanName(Array.from(base).slice(0, 100).join(''));
  return cleanName(`${short === 'Untitled' ? 'Book' : short}.txt`);
}

/**
 * A text book's words from its bytes, in the encoding the file is in, as Light Notes reads it: UTF-8, UTF-16 (with its
 * mark or without), or the Windows code page older programs saved in. Bytes that are not text are read as UTF-8.
 */
export function bookText(bytes: Uint8Array): string {
  return decodeFile(bytes)?.text ?? new TextDecoder().decode(bytes);
}

/** Only rows that make sense: a Gutenberg number, a title, a path in Documents › Books. */
export function cleanShelf(raw: unknown): SavedBook[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r: Partial<SavedBook>) => {
    const id = Number(r?.id);
    const path = String(r?.path ?? '');
    if (!Number.isInteger(id) || id < 1 || !r?.title || !path.startsWith(`${BOOKS_FOLDER}/`)) return [];
    return [{ id, title: String(r.title).slice(0, 300), author: String(r.author ?? '').slice(0, 200), years: String(r.years ?? '').slice(0, 40), genres: Array.isArray(r.genres) ? r.genres.map(String).slice(0, 8) : [], saved: Number(r.saved) || 0, path, ...(typeof r.fileId === 'string' && r.fileId ? { fileId: r.fileId.slice(0, 64) } : {}) }];
  });
}

/**
 * Save on a library book: its text goes to its file in Documents › Books and its row onto My books. Saved again, the
 * file is replaced only while it is still the copy the Reader wrote; one the person has changed since (or an older
 * row's file whose text differs) is left as it is, and the book is written under a free name beside it.
 */
export async function saveShelfBook(book: Record<string, unknown>, o: {
  fs: Pick<FileSystem, 'ensureFolder' | 'list' | 'stat' | 'readText' | 'writeText'>;
  readShelf(): Promise<SavedBook[]>;
  changeShelf(apply: (list: SavedBook[]) => SavedBook[]): Promise<unknown>;
}): Promise<void> {
  const { fs } = o;
  const id = Number(book.id);
  const text = typeof book.text === 'string' ? book.text : '';
  if (!Number.isInteger(id) || id < 1 || !text) throw new Error('that book did not arrive whole');
  const list = await o.readShelf();
  const had = list.find(b => b.id === id);
  await fs.ensureFolder('/Documents');
  await fs.ensureFolder(BOOKS_FOLDER);
  const freePath = async () => {
    // The folder's names and the index's own (a book whose file is not there just now still has its name).
    const names = [...(await fs.list(BOOKS_FOLDER, true)).map(e => e.name), ...list.map(b => b.path.slice(BOOKS_FOLDER.length + 1))];
    return joinPath(BOOKS_FOLDER, uniqueName(bookFileName(String(book.title ?? ''), String(book.author ?? '')), names));
  };
  // The row is checked before the file is written: one the shelf would drop (no title) leaves no file behind.
  const rowFor = (path: string, fileId?: string) => cleanShelf([{ ...book, id, saved: Date.now(), path, ...(fileId ? { fileId } : {}) }])[0] as SavedBook | undefined;
  if (!rowFor(had?.path ?? `${BOOKS_FOLDER}/x.txt`)) throw new Error('that book did not arrive whole');
  let path = had?.path;
  let options: { replacing?: string; mustBeNew?: boolean } = { mustBeNew: true };
  if (path) {
    const there = await fs.stat(path);
    if (there && had?.fileId && there.id === had.fileId) options = { replacing: there.id };
    else if (there && !had?.fileId && (await fs.readText(path)) === text) options = { replacing: there.id };
    else if (there) path = undefined;
  }
  path ??= await freePath();
  let entry;
  try {
    entry = await fs.writeText(path, text, options);
  } catch (error) {
    // Changed, or a file put there, while this was saving: that one is kept too.
    if (!(error instanceof FileChanged) && !(error instanceof FsError && options.mustBeNew)) throw error;
    path = await freePath();
    entry = await fs.writeText(path, text, { mustBeNew: true });
  }
  const row = rowFor(path, entry.id)!;
  await o.changeShelf(now => [...now.filter(b => b.id !== id), row]);
}

/**
 * Remove on My books: the book's text file goes to the Recycle Bin (so the removal can be undone there), and its row
 * leaves the shelf only once the file has gone, or was gone already. A file kept (the bin refused it, the person chose
 * not to delete it for good, or the move failed) keeps its row: 'kept', for saying so.
 */
export async function removeShelfBook(id: number, o: {
  readShelf(): Promise<SavedBook[]>;
  exists(path: string): Promise<boolean>;
  deleteToBin(paths: string[]): Promise<{ kept: number }>;
  changeShelf(apply: (list: SavedBook[]) => SavedBook[]): Promise<unknown>;
}): Promise<'removed' | 'kept'> {
  const b = (await o.readShelf()).find(x => x.id === id);
  if (b && (await o.exists(b.path))) {
    const done = await o.deleteToBin([b.path]).catch(() => ({ kept: 1 }));
    if (done.kept > 0) return 'kept';
  }
  await o.changeShelf(now => now.filter(x => x.id !== id));
  return 'removed';
}

/**
 * A book whose place is kept: a Gutenberg book (pg-<n>), a book opened from the files (pg-file-<key>, fileBookKey), or
 * a work of the Reader's built-in library (lib-<work>, as library.json names it).
 */
export const PLACE_ID = /^(?:pg-(?:\d{1,7}|file-[0-9a-f]{8})|lib-[a-z0-9][a-z0-9-]{0,79})$/;

export type Places = Record<string, { chapter: number; ratio: number }>;

/** Only places that make sense, or null for JSON that is not a places file (a list, a number). */
export function cleanPlaces(raw: unknown): Places | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Places = {};
  for (const [id, p] of Object.entries(raw as Record<string, unknown>)) {
    const place = (p ?? {}) as { chapter?: unknown; ratio?: unknown };
    const chapter = Number(place.chapter);
    const ratio = Number(place.ratio);
    if (PLACE_ID.test(id) && Number.isInteger(chapter) && chapter >= 0 && ratio >= 0 && ratio <= 1) out[id] = { chapter, ratio };
  }
  return out;
}

/** The whole objects ("{...}") that can still be read from a damaged index's text, in order. */
function wholeObjects(text: string): unknown[] {
  const found: unknown[] = [];
  for (let at = text.indexOf('{'); at >= 0; ) {
    let next = -1;
    // An object ends at one of the next few "}" (a title may hold one); the first that reads as a whole object is it.
    for (let end = text.indexOf('}', at), tries = 0; end >= 0 && tries < 20; end = text.indexOf('}', end + 1), tries++) {
      try {
        found.push(JSON.parse(text.slice(at, end + 1)));
        next = end + 1;
        break;
      } catch {
        // Not the end of this object yet.
      }
    }
    at = text.indexOf('{', next >= 0 ? next : at + 1);
  }
  return found;
}

/** The books that can still be read from a damaged My books list (cut short, or with a byte mark in front). */
function mendShelf(text: string): SavedBook[] | null {
  const books = cleanShelf(wholeObjects(text));
  return books.length ? books : null;
}

/** The places that can still be read from a damaged places file: every kind PLACE_ID allows (pg- and lib-). */
function mendPlaces(text: string): Places | null {
  const out: Places = {};
  for (const m of text.matchAll(/"((?:pg|lib)-[0-9a-z-]{1,80})"\s*:\s*(\{[^{}]*\})/g)) {
    try {
      Object.assign(out, cleanPlaces({ [m[1]]: JSON.parse(m[2]) }));
    } catch {
      // Not a whole place.
    }
  }
  return Object.keys(out).length ? out : null;
}

/** The id a book opened from the files keeps its place under: eight hex digits made from where the file is. */
export function fileBookKey(path: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193);
  return `file-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

interface Index<T> {
  /** Strict: throws when the file is there and cannot be read just now. A damaged one is first kept aside (see below). */
  read(): Promise<T>;
  /** Reads strictly, applies one change and writes it over the copy just read (another window's change is kept). */
  change(apply: (now: T) => T | typeof UNCHANGED): Promise<T>;
}

/**
 * My books (/System/reader-books.json) and the reading places (/System/reader-places.json). An index that cannot be read
 * just now (the server busy, offline) is never taken as empty and never written over: the read or change fails and can
 * be tried again. A damaged one (cut short, not JSON, the wrong shape, empty) is kept beside it under another name, what
 * can still be read of it is written in its place, and `tell` says so once, with where the old copy is.
 */
export function readerIndexes(fs: FileSystem, tell: (message: string) => void): { shelf: Index<SavedBook[]>; places: Index<Places> } {
  const index = <T>(path: string, what: string, clean: (raw: unknown) => T | null, empty: () => T, mend: (text: string) => T | null, after: string): Index<T> => {
    let damaged = 0;
    const file = jsonFile<T>(fs, path, clean, empty, {
      mend,
      onDamaged: keptAs => {
        damaged++;
        tell(`${what} was damaged. The old copy is kept as ${keptAs}. ${after}`);
      },
    });
    const plainly = (doing: string) => (error: unknown): never => {
      throw new Error(`${what} could not be ${doing} just now (${error instanceof Error ? error.message : String(error)}), so nothing was changed. Try again.`);
    };
    return {
      // A read that finds the file damaged mends it there and then (kept aside, then written afresh), so it is said once.
      read: () => {
        const before = damaged;
        return file.change(now => (damaged !== before ? now : UNCHANGED)).catch(plainly('read'));
      },
      change: apply => file.change(apply).catch(plainly('saved')),
    };
  };
  return {
    shelf: index<SavedBook[]>(SHELF_PATH, 'The list of My books', raw => (Array.isArray(raw) ? cleanShelf(raw) : null), () => [], mendShelf,
      'Books that could still be read stay on the list; the book files in Documents › Books were not touched.'),
    places: index<Places>(PLACES_PATH, 'The list of reading places', cleanPlaces, () => ({}), mendPlaces,
      'Places that could still be read are kept; other books open at their start.'),
  };
}

/**
 * Changes to the hidden indexes, one after another: each reads the index, changes it and writes it back, so two at
 * once (two saves, a save and a removal, or two Reader windows) would each write over what the other added.
 */
const inTurn = serialQueue();

export const readerApp: AppDef = {
  ...APPS.reader,
  async launch(app, arg) {
    const { shell, signal } = app;
    const fs = shell.fs;
    app.root.classList.add('reader-app');
    // A path (a text file or an .epub from the files) is read here and handed to the Reader when it asks.
    let filePath: string | null = null;
    let opened = 0;
    // "library" opens the Gutenberg library; "work:<author>:<work>" one book (a store app asks for that, storeapp.ts).
    const queryFor = (a: string | undefined): string => {
      if (a?.startsWith('/')) {
        filePath = a;
        return `?author=file&n=${++opened}`;
      }
      const book = /^work:([a-z0-9-]{1,80}):([a-z0-9-]{0,80})$/.exec(a ?? '');
      return a === 'library' ? '?author=gutenberg' : book ? `?${new URLSearchParams(book[2] ? { author: book[1], work: book[2] } : { author: book[1] })}` : '';
    };
    const frame = h('iframe', { class: 'reader-app-frame', src: `reader/index.html${queryFor(arg)}`, title: 'Reader' }) as HTMLIFrameElement;
    app.root.append(frame);
    // Keys and clicks inside the frame never reach the desktop, so someone reading for a while would be taken for away
    // and locked out mid-chapter: the frame's own activity is passed on (at most once a second).
    on(frame, 'load', () => {
      let last = 0;
      const pass = () => {
        const now = Date.now();
        if (now - last < 1000) return;
        last = now;
        window.dispatchEvent(new Event('tomlinos-activity'));
      };
      try {
        const inner = frame.contentWindow;
        if (!inner) return;
        for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) on(inner, type, pass, signal, { capture: true, passive: true });
      } catch {
        // Not this site's page (it cannot be): nothing to listen to.
      }
    }, signal);
    // Opened again while open (a store app asking for another book): the Reader loads that one instead.
    app.onReopen(next => {
      const query = queryFor(next);
      if (query) frame.src = `reader/index.html${query}`;
    });

    // The hidden indexes: one that cannot be read just now is never written over, and a damaged one is kept aside under
    // another name and the person told where (readerIndexes).
    const indexes = readerIndexes(fs, message => shell.toast(message));
    const readShelf = indexes.shelf.read;
    const changeShelf = indexes.shelf.change;
    const readPlaces = indexes.places.read;

    /**
     * The file the window was opened with, as a book: its title, author and plain text, and `key`, the id its place is
     * kept under (one per file, so each file book keeps its own place).
     */
    async function readBookFile(): Promise<{ title: string; author: string; text: string; key: string; epub?: boolean }> {
      // Taken once: a reopen with another file while this one is read must not swap the file part way through.
      const path = filePath;
      if (!path) throw new Error('no file was opened');
      const entry = await fs.stat(path);
      if (!entry || entry.kind !== 'file') throw new Error('that file is not there any more');
      if (entry.size > MAX_FILE_BYTES) throw new Error('that file is too big for the Reader');
      const key = fileBookKey(path);
      const name = baseName(path);
      const title = splitExtension(name)[0];
      if (extensionOf(name) === 'epub') {
        const { epubToText } = await import('./reader-epub.ts');
        // Closing the window stops the reading (a big book is read page by page on the desktop's own thread).
        // Said so, so the Reader does not cut it as a Gutenberg text (an EPUB has no licence pages to cut).
        return { ...(await epubToText(await fs.readFile(path), title, signal)), key, epub: true };
      }
      // A saved book is named "Title - Author.txt".
      const cut = title.lastIndexOf(' - ');
      const text = bookText(await fs.readFile(path));
      return cut > 0 ? { title: title.slice(0, cut), author: title.slice(cut + 3), text, key } : { title, author: '', text, key };
    }

    // The AI's PDF and Reader tools read a book opened from the files, as the Reader is handed it (readBookFile), in
    // parts of about PART_LETTERS letters; look only. A library book is not in the files, so they say so.
    let book: { path: string; parts: string[] } | null = null;
    const partsOf = async (): Promise<string[]> => {
      const path = filePath;
      if (!path) throw new Error('This book is from the library, not from your files: the AI can read only books opened from your files.');
      if (book?.path !== path) book = { path, parts: inParts((await readBookFile()).text) };
      return book.parts;
    };
    offerDocument(app, {
      kind: 'pages', app: 'reader', unit: 'part',
      name: () => (filePath ? baseName(filePath) : 'Reader'),
      path: () => filePath,
      pages: async () => (await partsOf()).length,
      pageText: async n => (await partsOf())[n - 1] ?? '',
      async find(words, signal) {
        const out: Array<{ page: number; text: string }> = [];
        const needle = words.trim().toLowerCase();
        if (!needle) return out;
        for (const [i, part] of (await partsOf()).entries()) {
          if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
          const hay = part.toLowerCase();
          for (let at = hay.indexOf(needle); at >= 0 && out.length < 50; at = hay.indexOf(needle, at + needle.length)) out.push({ page: i + 1, text: around(part, at, at + needle.length) });
        }
        return out;
      },
    });

    /** Books whose kept place could not be read when they were last opened in this window. */
    const placeUnread = new Set<string>();

    /**
     * Writes a book's place, in turn with the other index changes. False when it was left as it is on purpose (its
     * kept place could not be read when the book was opened); throws when the store would not take it. `still` is asked
     * in turn, just before writing: a quiet retry gives way to a newer place sent meanwhile.
     */
    function writePlace(id: string, place: Place, still: () => boolean = () => true): Promise<boolean> {
      return inTurn(async () => {
        if (!still()) return true;
        let kept = true;
        await indexes.places.change(all => {
          if (placeUnread.has(id) && all[id]) {
            kept = false;
            return UNCHANGED;
          }
          delete all[id];
          all[id] = place;
          // Only the most recent books are kept.
          return Object.fromEntries(Object.entries(all).slice(-PLACES_MAX));
        });
        if (kept) placeUnread.delete(id);
        return kept;
      });
    }

    /**
     * Places the store would not take (the server busy or out of reach for a moment): the newest for each book, tried
     * again quietly every half minute while the window is open, and once more when it closes. The person is told only
     * when one still has not been kept a minute on, or at the close, since the book would then open at an older place.
     */
    const unkept = new Map<string, { place: Place; since: number; why: string }>();
    let retryTimer = 0;
    let toldUnkept = false;
    const why = (error: unknown) => (error instanceof Error ? error.message : String(error));
    const notKept = (id: string, place: Place, error: unknown) => {
      unkept.set(id, { place, since: unkept.get(id)?.since ?? Date.now(), why: why(error) });
      if (!retryTimer) retryTimer = window.setInterval(() => void retryPlaces(false), PLACE_RETRY_MS);
    };
    const placeKept = (id: string) => {
      unkept.delete(id);
      if (unkept.size) return;
      clearInterval(retryTimer);
      retryTimer = 0;
      toldUnkept = false;
    };
    async function retryPlaces(closing: boolean): Promise<void> {
      for (const [id, wait] of [...unkept]) {
        try {
          await writePlace(id, wait.place, () => unkept.get(id) === wait);
          if (unkept.get(id) === wait) placeKept(id);
        } catch (error) {
          wait.why = why(error);
        }
      }
      const oldest = Math.min(...[...unkept.values()].map(w => w.since));
      if (!unkept.size || (!closing && (toldUnkept || Date.now() - oldest < PLACE_TELL_MS))) return;
      const reason = [...unkept.values()][0].why;
      if (closing) shell.toast(`Your place in the book could not be kept (${reason}). It opens where it was last kept.`);
      else {
        toldUnkept = true;
        shell.toast(`Your place in the book could not be kept just now (${reason}). It is tried again while the Reader is open.`);
      }
    }
    signal.addEventListener('abort', () => {
      clearInterval(retryTimer);
      retryTimer = 0;
      if (unkept.size) void retryPlaces(true);
    }, { once: true });

    const save = (book: Record<string, unknown>): Promise<void> => saveShelfBook(book, { fs, readShelf, changeShelf });

    on(window, 'message', (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
      const d = (e.data ?? {}) as Record<string, unknown>;
      // An answer goes only to the page that asked: after a reopen or a reload the frame holds a new page (the same
      // window, a new document), and a late answer to the old page's request must not meet a new request by its rid.
      const asker = frame.contentDocument;
      const reply = (answer: Record<string, unknown>) => {
        if (frame.contentDocument === asker) frame.contentWindow?.postMessage({ rid: d.rid, ...answer }, location.origin);
      };
      const fail = (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) });
      if (d.type === 'reader-hello') {
        frame.contentWindow?.postMessage({ type: 'reader-host', name: 'TOMLIN OS' }, location.origin);
      } else if (d.type === 'reader-save') {
        inTurn(() => save((d.book ?? {}) as Record<string, unknown>)).then(() => reply({ ok: true }), fail);
      } else if (d.type === 'reader-shelf') {
        readShelf().then(books => reply({ books: books.map(({ path, fileId, ...rest }) => rest) }), fail);
      } else if (d.type === 'reader-file') {
        readBookFile().then(book => reply({ book }), fail);
      } else if (d.type === 'reader-load') {
        readShelf().then(async list => {
          const b = list.find(x => x.id === Number(d.id));
          reply({ text: b ? await fs.readText(b.path) : null });
        }).catch(fail);
      } else if (d.type === 'reader-remove') {
        inTurn(async () => {
          const id = Number(d.id);
          const b = (await readShelf()).find(x => x.id === id);
          const done = await removeShelfBook(id, {
            readShelf, changeShelf,
            exists: path => fs.exists(path),
            deleteToBin: paths => shell.actions.deleteToBin(paths),
          });
          // The shelf is shown again either way; a kept book is still on it, and this says why.
          if (done === 'kept' && b) shell.toast(`“${b.title}” stays on My books: its file was not moved to the Recycle Bin.`);
          reply({ ok: true });
        }).catch(fail);
      } else if (d.type === 'reader-place-get' || d.type === 'reader-place-set') {
        const id = String(d.id ?? '');
        if (!PLACE_ID.test(id)) return fail(new Error('not a book'));
        if (d.type === 'reader-place-get') {
          // In turn with the other index reads and changes: a collection asks for every work's place at once, and a
          // damaged places file is then kept aside, and the person told, once, not once a work.
          inTurn(readPlaces).then(all => {
            placeUnread.delete(id);
            reply({ place: all[id] ?? null });
          }, error => {
            // The book opens at its start; its kept place must not be replaced by where it is read from now.
            placeUnread.add(id);
            fail(error);
          });
          return;
        }
        const p = (d.place ?? {}) as { chapter?: unknown; ratio?: unknown };
        const chapter = Number(p.chapter);
        const ratio = Number(p.ratio);
        if (!Number.isInteger(chapter) || chapter < 0 || !(ratio >= 0 && ratio <= 1)) return fail(new Error('not a place'));
        // The place could not be read when this book was opened, so the Reader started it from the beginning: a
        // place kept for it is left as it is (until the book is opened again and its place read), not replaced.
        writePlace(id, { chapter, ratio }).then(done => {
          placeKept(id);
          if (!done) return fail(new Error('The place kept for this book could not be read when it was opened, so it was left as it is.'));
          reply({ ok: true });
        }, error => {
          // Refused by the store: kept here and tried again quietly (see `unkept`).
          notKept(id, { chapter, ratio }, error);
          fail(error);
        });
      } else if (d.type === 'reader-close') app.close();
    }, signal);
  },
};
