// A picture's width and height, read from its first bytes, before anything decodes it. A small file can declare
// an enormous picture (a 2 KB PNG of 60,000 x 60,000 pixels needs 14 GB to decode) and crash the tab; the apps that
// show or edit pictures check this first and refuse with a reason.
// Knows PNG, GIF, JPEG, WebP, BMP, ICO and AVIF; anything else answers null (the browser's own limits then apply).

import { formatSize } from './format.ts';

export interface ImageSize {
  width: number;
  height: number;
}

/** Pictures bigger than this many pixels are refused by the apps (about 200 MB of memory once decoded). */
export const MAX_PICTURE_PIXELS = 50_000_000;

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const i32le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);

export function imageSize(b: Uint8Array): ImageSize | null {
  // AVIF first: its leading box size (00 00 01 00 for a 256-byte ftyp) could pass for an icon's header.
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return avifSize(b);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return gifSize(b);
  if (b.length >= 22 && b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0 && u16le(b, 4) > 0) return icoSize(b);
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    // The header's own length at 14 says which layout follows: 12 is the old OS/2 one with 16-bit sizes at 18 and
    // 20; 40 or more has 32-bit sizes at 18 and 22 (a negative height means the rows run top-down).
    const header = i32le(b, 14);
    if (header === 12) return { width: u16le(b, 18), height: u16le(b, 20) };
    return { width: Math.abs(i32le(b, 18)), height: Math.abs(i32le(b, 22)) };
  }
  if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === 'VP8X') return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    if (kind === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: walk the markers to the first "start of frame".
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      const len = u16be(b, i + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
      }
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  }
  return null;
}

/**
 * A GIF's size is its "screen", but browsers grow the picture to fit the first frame when that frame is bigger, so a
 * 1 x 1 screen can hold a 20,000 x 20,000 frame. The blocks are walked to the first frame and the larger size kept.
 */
function gifSize(b: Uint8Array): ImageSize {
  let width = u16le(b, 6);
  let height = u16le(b, 8);
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1));
  const skipBlocks = () => {
    while (i < b.length && b[i] !== 0) i += b[i] + 1;
    i++;
  };
  while (i < b.length) {
    if (b[i] === 0x21) {
      i += 2;
      skipBlocks();
    } else if (b[i] === 0x2c && i + 9 < b.length) {
      width = Math.max(width, u16le(b, i + 1) + u16le(b, i + 5));
      height = Math.max(height, u16le(b, i + 3) + u16le(b, i + 7));
      break;
    } else break;
  }
  return { width, height };
}

/**
 * An icon file holds several pictures, each a PNG or a bare bitmap; the biggest of them counts. Every entry the file
 * lists is read (as many as fit in it), not only the first 256: the browser may show any of them.
 */
function icoSize(b: Uint8Array): ImageSize | null {
  let best: ImageSize | null = null;
  const count = u16le(b, 4);
  for (let n = 0; n < count && 6 + 16 * n + 16 <= b.length; n++) {
    const e = 6 + 16 * n;
    const at = (b[e + 12] | (b[e + 13] << 8) | (b[e + 14] << 16) | (b[e + 15] << 24)) >>> 0;
    let size: ImageSize = { width: b[e] || 256, height: b[e + 1] || 256 };
    if (at + 24 <= b.length && b[at] === 0x89 && b[at + 1] === 0x50 && b[at + 2] === 0x4e && b[at + 3] === 0x47) {
      size = { width: u32be(b, at + 16), height: u32be(b, at + 20) };
    } else if (at + 12 <= b.length && i32le(b, at) >= 40) {
      // A bare bitmap's height counts its see-through mask too, so it is twice the picture's.
      size = { width: Math.abs(i32le(b, at + 4)), height: Math.abs(i32le(b, at + 8)) / 2 };
    }
    if (!best || size.width * size.height > best.width * best.height) best = size;
  }
  return best;
}

interface Box {
  type: string;
  /** Where the box's contents start and end (the end never past the file's). */
  start: number;
  end: number;
}

/**
 * The boxes of an ISO file (AVIF, HEIF, MP4) between from and to. Each box is its size (32 bits, or 1 and then 64
 * bits, or 0 for "to the end"), its four-letter type, then its contents. A size smaller than its own header ends the
 * walk, and every step moves forward, so a damaged file cannot make it loop or read past the end.
 */
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let i = from;
  while (i + 8 <= to && out.length < 1000) {
    let size = u32be(b, i);
    let head = 8;
    if (size === 1) {
      if (i + 16 > to) break;
      size = u32be(b, i + 8) * 2 ** 32 + u32be(b, i + 12);
      head = 16;
    } else if (size === 0) size = to - i;
    if (size < head) break;
    const end = Math.min(to, i + size);
    out.push({ type: String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]), start: i + head, end });
    i = end;
  }
  return out;
}

/**
 * An AVIF's size, from the "ispe" (image spatial extent) properties in meta / iprp / ipco. A file may list several
 * (a thumbnail, the alpha plane, the tiles of a grid and the grid itself); the biggest counts, as the browser may
 * decode any of them. Null when the file is not an AVIF or lists no size.
 */
function avifSize(b: Uint8Array): ImageSize | null {
  const top = boxes(b, 0, b.length);
  const ftyp = top[0];
  if (!ftyp || ftyp.type !== 'ftyp') return null;
  const brands: string[] = [];
  for (let i = ftyp.start; i + 4 <= ftyp.end; i += 4) if (i !== ftyp.start + 4) brands.push(String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]));
  if (!brands.includes('avif') && !brands.includes('avis')) return null;
  let best: ImageSize | null = null;
  for (const meta of top.filter(x => x.type === 'meta')) {
    // meta is a "full box": a version and flags come before its own boxes.
    for (const iprp of boxes(b, meta.start + 4, meta.end).filter(x => x.type === 'iprp')) {
      for (const ipco of boxes(b, iprp.start, iprp.end).filter(x => x.type === 'ipco')) {
        for (const ispe of boxes(b, ipco.start, ipco.end).filter(x => x.type === 'ispe')) {
          if (ispe.start + 12 > ispe.end) continue;
          const size = { width: u32be(b, ispe.start + 4), height: u32be(b, ispe.start + 8) };
          if (!best || size.width * size.height > best.width * best.height) best = size;
        }
      }
    }
  }
  return best;
}

/** Why a picture of this size is refused, or null when it may be decoded. */
export function pictureTooBig(b: Uint8Array): string | null {
  const s = imageSize(b);
  if (!s) return null;
  if (s.width * s.height > MAX_PICTURE_PIXELS) {
    return `This picture says it is ${s.width.toLocaleString()} × ${s.height.toLocaleString()} pixels, more than the ${MAX_PICTURE_PIXELS / 1e6} million this desktop opens (it would need over ${formatSize(s.width * s.height * 4)} of memory). It is safe where it is.`;
  }
  return null;
}
