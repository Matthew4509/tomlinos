// Reader: the book reader (public/reader/, the same one the front page and the lock screen show), in a window, for a
// signed-in person. Here it also has the Gutenberg library (server/api/books.php) and My books: this window answers
// the Reader's handshake, so its Save button says "Save to TOMLIN OS" and each saved book is a text file in
// Documents › Books, listed in a hidden index (/System/reader-books.json) with where it came from. Only this window's
// own frame is answered: the lock screen's Reader gets nothing, so a locked screen shows no saved books.
import { h, on } from '../core/dom.ts';
import { baseName, cleanName, joinPath, splitExtension, uniqueName } from '../fs/names.ts';
import { extensionOf } from '../shell/filetypes.ts';
import type { AppDef } from '../shell/types.ts';
import { changeFile } from '../shell/jsonfile.ts';
import { APPS } from './catalog.ts';

export const BOOKS_FOLDER = '/Documents/Books';
export const SHELF_PATH = '/System/reader-books.json';
/** Where each Gutenberg book was left (chapter, how far through), kept with the person's files, not in the browser. */
export const PLACES_PATH = '/System/reader-places.json';
const PLACES_MAX = 500;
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
}

/** A file name for a book: its title and author, without characters a file name cannot hold, at most 100 letters. */
export function bookFileName(title: string, author: string): string {
  const base = `${title} - ${author}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
  // Cut to whole letters, then made a usable name: cleanName drops direction marks and the like, and keeps the name under
  // the 255-byte limit (100 Chinese or Japanese letters are 300 bytes).
  const short = cleanName(Array.from(base).slice(0, 100).join(''));
  return cleanName(`${short === 'Untitled' ? 'Book' : short}.txt`);
}

/** Only rows that make sense: a Gutenberg number, a title, a path in Documents › Books. */
export function cleanShelf(raw: unknown): SavedBook[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r: Partial<SavedBook>) => {
    const id = Number(r?.id);
    const path = String(r?.path ?? '');
    if (!Number.isInteger(id) || id < 1 || !r?.title || !path.startsWith(`${BOOKS_FOLDER}/`)) return [];
    return [{ id, title: String(r.title).slice(0, 300), author: String(r.author ?? '').slice(0, 200), years: String(r.years ?? '').slice(0, 40), genres: Array.isArray(r.genres) ? r.genres.map(String).slice(0, 8) : [], saved: Number(r.saved) || 0, path }];
  });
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
 * Changes to the hidden indexes, one after another: each reads the index, changes it and writes it back, so two at
 * once (two saves, a save and a removal, or two Reader windows) would each write over what the other added.
 */
let turns: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const run = turns.then(change, change);
  turns = run.catch(() => undefined);
  return run;
}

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

    /**
     * A hidden index's contents, or undefined when there is no such file yet. Any other failure (the store did not
     * answer, the file cannot be read or is not JSON) is thrown, so nothing is written over an index that is there.
     */
    async function readIndex(path: string, what: string): Promise<unknown> {
      if (!(await fs.stat(path))) return undefined;
      let text: string;
      try {
        text = await fs.readText(path);
      } catch (error) {
        throw new Error(`${what} could not be read just now (${error instanceof Error ? error.message : String(error)}), so nothing was changed. Try again.`);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${what} (${path}) is damaged, so it was left as it is and nothing was changed.`);
      }
    }
    /** The file the window was opened with, as a book: its title, author and plain text. */
    async function readBookFile(): Promise<{ title: string; author: string; text: string }> {
      if (!filePath) throw new Error('no file was opened');
      const entry = await fs.stat(filePath);
      if (!entry || entry.kind !== 'file') throw new Error('that file is not there any more');
      if (entry.size > MAX_FILE_BYTES) throw new Error('that file is too big for the Reader');
      const name = baseName(filePath);
      const title = splitExtension(name)[0];
      if (extensionOf(name) === 'epub') {
        const { epubToText } = await import('./reader-epub.ts');
        return epubToText(await fs.readFile(filePath), title);
      }
      // A saved book is named "Title - Author.txt".
      const cut = title.lastIndexOf(' - ');
      return cut > 0 ? { title: title.slice(0, cut), author: title.slice(cut + 3), text: await fs.readText(filePath) } : { title, author: '', text: await fs.readText(filePath) };
    }

    async function readShelf(): Promise<SavedBook[]> {
      return cleanShelf(await readIndex(SHELF_PATH, 'The list of My books'));
    }
    /**
     * Reads an index again, applies one change and writes it over the copy just read, so another Reader window's book
     * or place saved in between is kept (the change is redone on top of it). A damaged index is left alone (readIndex).
     */
    function changeIndex<T>(path: string, read: () => Promise<T>, apply: (now: T) => T, indent?: number): Promise<T> {
      return changeFile(fs, path, async () => {
        const id = (await fs.stat(path))?.id ?? '';
        const next = apply(await read());
        return { id, text: JSON.stringify(next, null, indent), result: next };
      }, { hidden: true });
    }
    const changeShelf = (apply: (list: SavedBook[]) => SavedBook[]) => changeIndex(SHELF_PATH, readShelf, apply, 1);

    /** Books (pg-<n>) whose kept place could not be read when they were last opened in this window. */
    const placeUnread = new Set<string>();
    async function readPlaces(): Promise<Record<string, { chapter: number; ratio: number }>> {
      const raw = await readIndex(PLACES_PATH, 'The reading places');
      if (raw === undefined) return {};
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`The reading places (${PLACES_PATH}) are damaged, so they were left as they are.`);
      return raw as Record<string, { chapter: number; ratio: number }>;
    }

    async function save(book: Record<string, unknown>): Promise<void> {
      const id = Number(book.id);
      const text = typeof book.text === 'string' ? book.text : '';
      if (!Number.isInteger(id) || id < 1 || !text) throw new Error('that book did not arrive whole');
      const list = await readShelf();
      const had = list.find(b => b.id === id);
      await fs.ensureFolder('/Documents');
      await fs.ensureFolder(BOOKS_FOLDER);
      let path = had?.path;
      if (!path) {
        // The folder's names and the index's own (a book whose file is not there just now still has its name).
        const names = [...(await fs.list(BOOKS_FOLDER, true)).map(e => e.name), ...list.map(b => b.path.slice(BOOKS_FOLDER.length + 1))];
        path = joinPath(BOOKS_FOLDER, uniqueName(bookFileName(String(book.title ?? ''), String(book.author ?? '')), names));
      }
      await fs.writeText(path, text);
      const row: SavedBook = cleanShelf([{ ...book, id, saved: Date.now(), path }])[0];
      await changeShelf(now => [...now.filter(b => b.id !== id), row]);
    }

    on(window, 'message', (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
      const d = (e.data ?? {}) as Record<string, unknown>;
      const reply = (answer: Record<string, unknown>) => frame.contentWindow?.postMessage({ rid: d.rid, ...answer }, location.origin);
      const fail = (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) });
      if (d.type === 'reader-hello') {
        frame.contentWindow?.postMessage({ type: 'reader-host', name: 'TOMLIN OS' }, location.origin);
      } else if (d.type === 'reader-save') {
        inTurn(() => save((d.book ?? {}) as Record<string, unknown>)).then(() => reply({ ok: true }), fail);
      } else if (d.type === 'reader-shelf') {
        readShelf().then(books => reply({ books: books.map(({ path, ...rest }) => rest) }), fail);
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
        if (!/^pg-\d{1,7}$/.test(id)) return fail(new Error('not a book'));
        if (d.type === 'reader-place-get') {
          readPlaces().then(all => {
            placeUnread.delete(id);
            reply({ place: all[id] ?? null });
          }, error => {
            // The book opens at its start; its kept place must not be replaced by where it is read from now.
            placeUnread.add(id);
            fail(error);
          });
          return;
        }
        inTurn(async () => {
          const p = (d.place ?? {}) as { chapter?: unknown; ratio?: unknown };
          const chapter = Number(p.chapter);
          const ratio = Number(p.ratio);
          if (!Number.isInteger(chapter) || chapter < 0 || !(ratio >= 0 && ratio <= 1)) return fail(new Error('not a place'));
          // The place could not be read when this book was opened, so the Reader started it from the beginning: a
          // place kept for it is left as it is (until the book is opened again and its place read), not replaced.
          let kept = true;
          await changeIndex(PLACES_PATH, readPlaces, all => {
            if (placeUnread.has(id) && all[id]) {
              kept = false;
              return all;
            }
            delete all[id];
            all[id] = { chapter, ratio };
            // Only the most recent books are kept.
            return Object.fromEntries(Object.entries(all).slice(-PLACES_MAX));
          });
          if (!kept) return fail(new Error('The place kept for this book could not be read when it was opened, so it was left as it is.'));
          placeUnread.delete(id);
          reply({ ok: true });
        }).catch(fail);
      } else if (d.type === 'reader-close') app.close();
    }, signal);
  },
};
