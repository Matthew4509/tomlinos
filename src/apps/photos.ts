// Pictures: shows one picture at a time, fitted to the window or at full size, and steps through the other
// pictures in the same folder with the arrow keys. A picture is shown as an image only, so scripts inside an SVG
// never run.
import { css, h, on } from '../core/dom.ts';
import { formatSize } from '../core/format.ts';
import { baseName, joinPath, nameKey, parentPath } from '../fs/names.ts';
import { fileTypeOf } from '../shell/filetypes.ts';
import type { FileTypeChoice } from '../shell/filepicker.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { blobUrl, mediaTypeOf } from './media.ts';
import { pictureTooBig } from '../core/imagesize.ts';
import { APPS } from './catalog.ts';
import { openableViewer } from './viewer.ts';

const MAX_IMAGE_BYTES = 60 * 1024 * 1024;

const drop = (u: string | null) => {
  if (u) URL.revokeObjectURL(u);
};
export const photosApp: AppDef = {
  ...APPS.photos,
  launch(app, arg) {
    app.root.classList.add('photos');
    return openableViewer(app, arg, { name: 'Pictures', openTitle: 'Open a picture', folder: '/Pictures', types: PICTURE_TYPES, load: showPictures });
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

async function showPictures(app: AppHandle, arg: string | undefined): Promise<void> {
  const shell = app.shell;
  if (!arg) {
    app.setTitle(APPS.photos.title);
    app.root.append(h('p', { class: 'app-message' }, 'Use File > Open to choose a picture.'));
    return;
  }
  const folder = parentPath(arg);
  let names: string[] = [];
  try {
    names = (await shell.fs.list(folder)).filter(e => e.kind === 'file' && fileTypeOf(e.name).apps.includes('photos')).map(e => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch {
    names = [];
  }
  if (!names.some(n => nameKey(n) === nameKey(baseName(arg)))) names = [baseName(arg)];
  let index = Math.max(0, names.findIndex(n => nameKey(n) === nameKey(baseName(arg))));
  let fitted = true;
  let url: string | null = null;
  let generation = 0;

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
  async function show(): Promise<void> {
    const mine = ++generation;
    const name = names[index];
    prev.disabled = index === 0;
    next.disabled = index >= names.length - 1;
    label.textContent = `${name}  (${index + 1} of ${names.length})`;
    app.setTitle(name);
    status.textContent = 'Loading...';
    try {
      const path = joinPath(folder, name);
      const entry = await shell.fs.stat(path);
      if (!entry) throw new Error('That picture is not there any more. It may have been moved or deleted.');
      if (entry.size > MAX_IMAGE_BYTES) throw new Error(`This picture is ${formatSize(entry.size)}. Pictures up to ${formatSize(MAX_IMAGE_BYTES)} open here.`);
      const type = mediaTypeOf(name);
      if (!type) throw new Error('This kind of picture cannot be shown.');
      const bytes = await shell.fs.readFile(path);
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
      const size = img.naturalWidth && img.naturalHeight ? `${img.naturalWidth} × ${img.naturalHeight} pixels` : 'Drawing with no fixed size';
      status.textContent = `${size}, ${formatSize(entry.size)}`;
    } catch (error) {
      if (mine !== generation) return;
      css(img, { display: 'none' });
      status.textContent = error instanceof Error ? error.message : 'This picture could not be opened.';
    }
  }
  const step = (d: number) => {
    const to = Math.max(0, Math.min(names.length - 1, index + d));
    if (to !== index) {
      index = to;
      void show();
    }
  };
  on(prev, 'click', () => step(-1), app.signal);
  on(next, 'click', () => step(1), app.signal);
  const editThis = () => void shell.openApp('photoedit', joinPath(folder, names[index]));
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
  layout();
  await show();
  view.focus({ preventScroll: true });
}
