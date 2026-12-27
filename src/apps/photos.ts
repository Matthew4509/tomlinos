// Pictures: shows one picture at a time, fitted to the window or at full size, and steps through the other
// pictures in the same folder with the arrow keys. File > Print prints the one showing (shell/print-picture.ts). A picture is shown as an image only, so scripts inside an SVG
// never run.
import { css, h, on } from '../core/dom.ts';
import { errorWords } from '../shell/dialogs.ts';
import { formatSize } from '../core/format.ts';
import { baseName, joinPath, nameKey, parentPath } from '../fs/names.ts';
import { fileTypeOf } from '../shell/filetypes.ts';
import type { FileTypeChoice } from '../shell/filepicker.ts';
import type { BarItem } from '../shell/menubar.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { blobUrl, mediaTypeOf } from '../core/media.ts';
import { pictureTooBig } from '../core/imagesize.ts';
import { APPS } from './catalog.ts';
import { openableViewer } from './viewer.ts';
import { printPicture } from '../shell/print-picture.ts';
import { offerDocument } from '../ai/tools/surfaces.ts';
import { countColours, COUNT_SIDE } from '../ai/tools/colours.ts';
import { canvasPicture } from '../ai/tools/picture.ts';

const MAX_IMAGE_BYTES = 60 * 1024 * 1024;
/** Why the AI's change tools leave a picture in Pictures alone (it is a viewer: changes are made in Photo Editor). */
const VIEW_ONLY = 'Pictures only shows pictures. To change this one, open it in Photo Editor first with open_file_in (app photoedit; the person is asked), then ask again.';

const drop = (u: string | null) => {
  if (u) URL.revokeObjectURL(u);
};
export const photosApp: AppDef = {
  ...APPS.photos,
  launch(app, arg) {
    app.root.classList.add('photos');
    /** Sends the picture showing to the Recycle Bin (none while no picture shows). */
    let deleteShown: (() => Promise<void>) | null = null;
    /** Prints the picture showing (none while no picture shows). */
    let printShown: (() => Promise<void>) | null = null;
    // File > Delete and the Del key (the menu bar runs it): no "are you sure" box, as the Recycle Bin is the undo.
    const fileItems: BarItem[] = [
      { label: 'Print...', icon: 'print', shortcut: 'Ctrl+P', enabled: () => !!printShown, action: () => void printShown?.() },
      { separator: true },
      { label: 'Delete', icon: 'delete', shortcut: 'Delete', enabled: () => !!deleteShown, action: () => void deleteShown?.() },
    ];
    return openableViewer(app, arg, { name: 'Pictures', openTitle: 'Open a picture', folder: '/Pictures', types: PICTURE_TYPES, fileItems,
      load: (a, path) => showPictures(a, path, fn => (deleteShown = fn), fn => (printShown = fn)) });
  },
};

const PICTURE_TYPES: FileTypeChoice[] = [
  { label: 'All pictures', ext: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico'] },
  { label: 'PNG picture', ext: ['png'] },
  { label: 'JPEG picture', ext: ['jpg', 'jpeg', 'jfif'] },
  { label: 'GIF picture', ext: ['gif'] },
  { label: 'WebP picture', ext: ['webp'] },
  { label: 'AVIF picture', ext: ['avif'] },
  { label: 'Bitmap picture', ext: ['bmp'] },
  { label: 'SVG drawing', ext: ['svg'] },
  { label: 'Icon', ext: ['ico'] },
];

/**
 * What a key does in Pictures: E opens Photo Editor, F or 0 switches Fit / Full size, Left and Right step. Each only
 * on its own: with Alt, Ctrl, Shift or Cmd held the key is someone else's (Alt+F opens the File menu, Ctrl+E is not
 * Edit), so it is left alone.
 */
export function picturesKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): 'previous' | 'next' | 'edit' | 'size' | null {
  if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return null;
  if (event.key === 'ArrowLeft') return 'previous';
  if (event.key === 'ArrowRight') return 'next';
  if (event.key === 'e') return 'edit';
  if (event.key === '0' || event.key === 'f') return 'size';
  return null;
}

/**
 * The pictures left once the one at `index` is deleted, and the one to show: the next, or the one before after the
 * last (-1 when none is left).
 */
export function afterDelete(names: string[], index: number): { names: string[]; index: number } {
  const left = names.filter((_, i) => i !== index);
  return { names: left, index: Math.min(index, left.length - 1) };
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** The pictures of a folder's list, in the order Pictures steps through them. */
function pictureNames(entries: Array<{ kind: string; name: string }>): string[] {
  return entries.filter(e => e.kind === 'file' && fileTypeOf(e.name).apps.includes('photos')).map(e => e.name).sort(byName);
}

/**
 * The list once the folder has changed: its pictures as they are now (`fresh`), with the one showing (at `index`)
 * still showing and in its place among them, so Previous and Next go on from it. When that one was deleted meanwhile
 * it stays in the list until the next change after the person moves on. Nothing showing (-1) stays as it is.
 */
export function followFolder(names: string[], index: number, fresh: string[]): { names: string[]; index: number } {
  const showing = names[index];
  const list = [...fresh].sort(byName);
  // Nothing showing because the folder's pictures were all deleted: one put back or added since is shown.
  if (showing === undefined) return !names.length && list.length ? { names: list, index: 0 } : { names: [...names], index };
  let at = list.findIndex(n => nameKey(n) === nameKey(showing));
  if (at < 0) {
    list.push(showing);
    list.sort(byName);
    at = list.indexOf(showing);
  }
  return { names: list, index: at };
}

/** The pictures of `arg`'s folder, from `arg` on (exported for the tests). */
export async function showPictures(app: AppHandle, arg: string | undefined, setDelete: (fn: (() => Promise<void>) | null) => void, setPrint: (fn: (() => Promise<void>) | null) => void = () => {}): Promise<void> {
  const shell = app.shell;
  setDelete(null);
  setPrint(null);
  app.signal.addEventListener('abort', () => setPrint(null), { once: true });
  if (!arg) {
    app.setTitle(APPS.photos.title);
    app.root.append(h('p', { class: 'app-message' }, 'Use File > Open to choose a picture.'));
    return;
  }
  const folder = parentPath(arg);
  let names: string[] = [];
  try {
    names = pictureNames(await shell.fs.list(folder));
  } catch {
    names = [];
  }
  if (!names.some(n => nameKey(n) === nameKey(baseName(arg)))) names = [baseName(arg)];
  let index = Math.max(0, names.findIndex(n => nameKey(n) === nameKey(baseName(arg))));
  let fitted = true;
  let url: string | null = null;
  /** The picture showing, as read, for File > Print (null while none shows). */
  let shown: { name: string; bytes: Uint8Array; type: string } | null = null;
  let generation = 0;
  /** The next picture's bytes, read while this one is looked at, so stepping on shows it at once. `id` is the file's
   *  store key, which a save changes, so a picture saved meanwhile is read again. */
  let ahead: { path: string; read: Promise<{ id: string; bytes: Uint8Array } | null> } | null = null;
  let direction = 1;
  const readAhead = () => {
    const name = names[index + direction];
    ahead = null;
    if (name === undefined || !mediaTypeOf(name)) return;
    const path = joinPath(folder, name);
    const read = (async () => {
      const entry = await shell.fs.stat(path);
      if (!entry || entry.kind !== 'file' || entry.size > MAX_IMAGE_BYTES) return null;
      return { id: entry.id, bytes: await shell.fs.readFile(path) };
    })().catch(() => null);
    ahead = { path, read };
  };

  const prev = h('button', { type: 'button', class: 'tool', 'aria-label': 'Previous picture', title: 'Previous (left arrow)' }, '←');
  const next = h('button', { type: 'button', class: 'tool', 'aria-label': 'Next picture', title: 'Next (right arrow)' }, '→');
  const zoom = h('button', { type: 'button', class: 'tool wide', title: 'Switch between fitting the window and full size' }, 'Full size');
  const edit = h('button', { type: 'button', class: 'tool wide', title: 'Open this picture in Photo Editor (E)' }, 'Edit');
  const label = h('span', { class: 'photo-label' });
  const img = h('img', { class: 'photo-img', alt: '', draggable: 'false' });
  const view = h('div', { class: 'photo-view', tabindex: 0, 'aria-label': 'Picture' }, img);
  const status = h('div', { class: 'statusbar', role: 'status' });
  app.root.append(h('div', { class: 'toolbar' }, prev, next, zoom, edit, label), view, status);

  const layout = () => {
    img.classList.toggle('fit', fitted);
    zoom.textContent = fitted ? 'Full size' : 'Fit window';
  };
  /** The arrows and the "2 of 5" for the picture showing. */
  const place = () => {
    prev.disabled = index === 0;
    next.disabled = index >= names.length - 1;
    label.textContent = `${names[index]}  (${index + 1} of ${names.length})`;
  };
  async function show(): Promise<void> {
    const mine = ++generation;
    const name = names[index];
    place();
    app.setTitle(name);
    status.textContent = 'Loading...';
    shown = null;
    setPrint(null);
    try {
      const path = joinPath(folder, name);
      const entry = await shell.fs.stat(path);
      if (!entry) throw new Error('That picture is not there any more. It may have been moved or deleted.');
      if (entry.size > MAX_IMAGE_BYTES) throw new Error(`This picture is ${formatSize(entry.size)}. Pictures up to ${formatSize(MAX_IMAGE_BYTES)} open here.`);
      const type = mediaTypeOf(name);
      if (!type) throw new Error('This kind of picture cannot be shown.');
      const early = ahead?.path === path ? await ahead.read : null;
      if (mine !== generation) return;
      const bytes = early?.id === entry.id ? early.bytes : await shell.fs.readFile(path);
      if (mine !== generation) return;
      const tooBig = pictureTooBig(bytes);
      if (tooBig) throw new Error(tooBig);
      // An SVG is shown from its own bytes in an <img>, where the browser treats it as a picture only: no script
      // runs and nothing outside is fetched. Opened on its own in a tab it keeps this page's policy, which lets no
      // script written inside a file run.
      const fresh = blobUrl(bytes, type);
      const old = url;
      url = fresh;
      img.alt = name;
      img.src = url;
      drop(old);
      css(img, { display: null });
      await img.decode().catch(() => {
        throw new Error('The browser could not read this picture. The file may be damaged.');
      });
      if (mine !== generation) return;
      // A drawing without its own width and height is drawn to fit whatever room it gets.
      const size = img.naturalWidth && img.naturalHeight ? `${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()} pixels` : 'Drawing with no fixed size';
      status.textContent = `${size}, ${formatSize(entry.size)}`;
      shown = { name, bytes, type };
      setPrint(printThis);
      readAhead();
    } catch (error) {
      if (mine !== generation) return;
      css(img, { display: 'none' });
      status.textContent = errorWords(error, 'This picture could not be opened.');
    }
  }
  const step = (d: number) => {
    if (!names.length) return;
    const to = Math.max(0, Math.min(names.length - 1, index + d));
    if (to !== index) {
      direction = to > index ? 1 : -1;
      index = to;
      void show();
    }
  };
  on(prev, 'click', () => step(-1), app.signal);
  on(next, 'click', () => step(1), app.signal);
  /** File > Print: the picture showing, as its own file holds it. */
  async function printThis(): Promise<void> {
    const now = shown;
    if (!now) return;
    await printPicture(shell, now.name, async () => new Blob([now.bytes as BlobPart], { type: now.type }), img.naturalWidth, img.naturalHeight);
    view.focus({ preventScroll: true });
  }
  const editThis = () => {
    if (names.length) void shell.openApp('photoedit', joinPath(folder, names[index]));
  };
  let deleting = false;
  async function deleteThis(): Promise<void> {
    if (deleting || !names.length) return;
    deleting = true;
    try {
      const name = names[index];
      // Deleted or moved elsewhere meanwhile (another window or tab): there is nothing to delete, so Pictures steps on
      // as after a delete, rather than an error box over a count that is no longer true.
      const gone = await shell.fs.stat(joinPath(folder, name)).then(e => !e, () => false);
      if (app.signal.aborted || names[index] !== name) return;
      if (!gone) {
        const done = await shell.actions.deleteToBin([joinPath(folder, name)]);
        // Another picture opened meanwhile, or the picture was kept (protected, or too big for the bin and not deleted).
        if (app.signal.aborted || done.kept || names[index] !== name) return;
      }
      ({ names, index } = afterDelete(names, index));
      if (names.length) {
        await show();
        return;
      }
      generation++;
      shown = null;
      setPrint(null);
      // A read of the folder sent before the delete landed would bring the deleted picture back.
      listing++;
      drop(url);
      url = null;
      css(img, { display: 'none' });
      img.alt = '';
      label.textContent = '';
      prev.disabled = next.disabled = zoom.disabled = edit.disabled = true;
      app.setTitle(APPS.photos.title);
      status.textContent = `${name} ${gone ? 'is not there any more (it was moved or deleted elsewhere)' : 'was moved to the Recycle Bin'}. No pictures are left in this folder: use File > Open to choose one.`;
      setDelete(null);
    } finally {
      deleting = false;
    }
  }
  setDelete(deleteThis);
  // A picture added to the folder meanwhile (saved from Photo Editor, copied in, or from another tab) comes up with the
  // arrows: the list is read again whenever the folder changes, and the picture showing keeps its place.
  let listing = 0;
  async function relist(): Promise<void> {
    const mine = ++listing;
    let fresh: string[];
    try {
      fresh = pictureNames(await shell.fs.list(folder));
    } catch {
      return; // the folder cannot be read just now: the list stays as it is
    }
    if (mine !== listing || app.signal.aborted) return;
    const wasEmpty = !names.length;
    ({ names, index } = followFolder(names, index, fresh));
    if (!names.length) return;
    if (!wasEmpty) {
      place();
      return;
    }
    // The folder was emptied, and a picture has come back (Undo, or one added): it shows, with its tools.
    zoom.disabled = edit.disabled = false;
    setDelete(deleteThis);
    await show();
  }
  shell.changes.on(paths => {
    if (paths.some(p => nameKey(joinPath(p)) === nameKey(folder))) void relist();
  }, app.signal);
  on(edit, 'click', editThis, app.signal);
  on(zoom, 'click', () => {
    fitted = !fitted;
    layout();
  }, app.signal);
  on(app.root, 'keydown', (event: KeyboardEvent) => {
    const what = picturesKey(event);
    if (what === 'previous') step(-1);
    else if (what === 'next') step(1);
    else if (what === 'edit') editThis();
    else if (what === 'size') {
      fitted = !fitted;
      layout();
    } else return;
    event.preventDefault();
  }, app.signal);
  app.signal.addEventListener('abort', () => {
    generation++;
    drop(url);
    url = null;
  }, { once: true });
  // The picture showing, offered to the AI's image_info (look only: its change tools are told to use Photo Editor).
  offerDocument(app, {
    kind: 'image', app: 'photos', editable: false,
    name: () => names[index] ?? '',
    path: () => (names[index] !== undefined ? joinPath(folder, names[index]) : null),
    async info() {
      const showing = !!shown && img.naturalWidth > 0;
      let colours: Array<{ hex: string | null; share: number }> = [];
      if (showing) {
        const small = h('canvas', { width: COUNT_SIDE, height: COUNT_SIDE });
        const x = small.getContext('2d', { willReadFrequently: true })!;
        try {
          x.drawImage(img, 0, 0, COUNT_SIDE, COUNT_SIDE);
          colours = countColours(x.getImageData(0, 0, COUNT_SIDE, COUNT_SIDE).data);
        } catch {
          // A drawing the browser will not let be read back: its colours are not said.
        }
      }
      return {
        width: showing ? img.naturalWidth : 0, height: showing ? img.naturalHeight : 0, layers: [], active: -1, onMask: false, selection: null,
        colours, bytes: shown?.bytes.length ?? null, saved: true, undo: 0,
      };
    },
    // The picture showing, made small (view_image); null while none shows.
    picture: async () => (shown && img.naturalWidth > 0 ? canvasPicture(img, img.naturalWidth, img.naturalHeight) : null),
    plan: () => ({ ok: false, why: VIEW_ONLY }),
    apply: async () => ({ ok: false, why: VIEW_ONLY }),
  });
  layout();
  await show();
  view.focus({ preventScroll: true });
}
