// The pictures in Write documents. The document itself holds only a short id for each picture ("p3"); the bytes
// live here, once, shown through a blob: address (the desktop's pages allow pictures from blob: and from itself, never
// data: addresses or outside sites). Shared by every Write window on the page, so a picture copied from one document
// pastes into another. A .docx keeps each picture as its own file inside (word/media/). A picture is let go (its
// bytes and its address) once the last window that has had it in its document closes, unless it is in the last
// thing copied from a Write window (it may still be pasted).
import { imageSize, MAX_PICTURE_PIXELS } from '../../core/imagesize.ts';

export type PictureType = 'image/png' | 'image/jpeg' | 'image/gif';

export interface Picture {
  bytes: Uint8Array;
  type: PictureType;
  url: string;
  /** The picture's own size in pixels. */
  w: number;
  h: number;
}

const store = new Map<string, Picture>();
const byUrl = new Map<string, string>();
let next = 1;

/** The kind of picture these bytes are (the three a Word document can hold everywhere), or null. */
export function pictureType(b: Uint8Array): PictureType | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  return null;
}

/** What a document's reader says it left out for a picture over MAX_PICTURE_PIXELS (see pictureTooBig). */
export const TOO_BIG_PICTURES = `pictures too big to open here (over ${MAX_PICTURE_PIXELS / 1e6} million pixels)`;

/** Whether these bytes are a PNG, JPEG or GIF that says it is over MAX_PICTURE_PIXELS (addPicture refuses it). */
export function pictureOverSize(bytes: Uint8Array): boolean {
  const size = pictureType(bytes) ? imageSize(bytes) : null;
  return !!size && size.width * size.height > MAX_PICTURE_PIXELS;
}

/**
 * Keeps a picture and gives its id; null when the bytes are not a PNG, JPEG or GIF this can show, or say it is bigger
 * than the desktop decodes (the shared pictureTooBig limit): no address is made for a picture the browser would need
 * gigabytes to show.
 */
export function addPicture(bytes: Uint8Array): string | null {
  const type = pictureType(bytes);
  const size = imageSize(bytes);
  if (!type || !size || size.width < 1 || size.height < 1 || size.width * size.height > MAX_PICTURE_PIXELS) return null;
  const id = `p${next++}`;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  store.set(id, { bytes, type, url, w: size.width, h: size.height });
  byUrl.set(url, id);
  return id;
}

/** Each open window's pictures: every one that has been in its document (its Undo can bring one back). */
const holders = new Set<Set<string>>();
/** The pictures in the last thing copied or cut from a Write window. */
let copied = new Set<string>();

/**
 * The pictures one window holds: add to it every picture that comes into its document. When `signal` ends (the
 * window closes), each of them no other open window holds, and not just copied, is let go.
 */
export function pictureHolder(signal: AbortSignal): Set<string> {
  const held = new Set<string>();
  holders.add(held);
  signal.addEventListener('abort', () => {
    holders.delete(held);
    for (const id of held) {
      if (copied.has(id) || [...holders].some(other => other.has(id))) continue;
      const p = store.get(id);
      if (!p) continue;
      URL.revokeObjectURL(p.url);
      store.delete(id);
      byUrl.delete(p.url);
    }
  }, { once: true });
  return held;
}

/** The pictures in what was just copied or cut: kept while it is the last thing copied, whichever window closes. */
export function noteCopied(ids: Iterable<string>): void {
  copied = new Set(ids);
}

export const picture = (id: string): Picture | undefined => store.get(id);
export const imageUrl = (id: string): string | null => store.get(id)?.url ?? null;
/** The id of the picture shown at this blob: address (copied from a Write window), or null. */
export const imageByUrl = (url: string): string | null => byUrl.get(url) ?? null;

export const EXTENSION: Record<PictureType, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' };
