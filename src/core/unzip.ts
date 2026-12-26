// Reads .zip, .gz, .tar and .tar.gz/.tgz files (no browser needed except DecompressionStream, which Node has too).
// Nothing inside an archive is trusted: every stored name is split into parts and each part made safe, so "../x",
// "/etc/x" or "C:\x" can only ever land inside the folder being extracted to. Unpacking stops at a size cap, so a
// small file that claims to hold gigabytes ("zip bomb") is refused part-way instead of filling the store.
import { crc32 } from './zip.ts';
import { formatSize } from './format.ts';
import { cleanName } from '../fs/names.ts';

export class ArchiveError extends Error {}

// The upper half of the old DOS code page (CP437), which zip names are in unless the "names are UTF-8" flag is set:
// Windows' own zipper and older tools still write it, so "Köln" arrives as 4B 94 6C 6E.
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/** A zip entry's name: UTF-8 when flagged so, or when it reads as UTF-8 anyway (some tools never set the flag); else CP437. */
export function zipName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (!utf8Flag) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return Array.from(bytes, b => (b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80])).join('');
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export interface ArchiveEntry {
  /** Safe parts, e.g. ["docs", "a.txt"]; never "", ".", "..". */
  parts: string[];
  folder: boolean;
  /** The unpacked size the archive claims (checked while unpacking). */
  size: number;
  /** When the file was last changed, as the archive stores it (ms), if it does. */
  modified?: number;
  /** Locked with a zip password: listed, but read() refuses it (an extract skips it and says so). */
  locked?: boolean;
  /**
   * Not a file this opener makes (a link, a sparse file, a device or a pipe in a .tar): listed with the reason, and
   * read() refuses it with that reason, so an extract names it under "Left out" instead of losing it without a word.
   */
  leftOut?: string;
  /** Cut short or otherwise not whole: listed (with why, in `leftOut`) so it is named, never unpacked in part. */
  damaged?: boolean;
  /** A .zip entry that points at the packed bytes of an earlier one: listed (with why, in `leftOut`), never unpacked. */
  shared?: boolean;
  /** The file's bytes. Aborting `signal` (Stop) ends a long unpack part-way, with ArchiveStopped. */
  read(signal?: AbortSignal): Promise<Uint8Array>;
}

/** The most one file may unpack to, and the most a whole archive may. */
export const MAX_ENTRY = 200 * 1024 * 1024;
export const MAX_TOTAL = 500 * 1024 * 1024;
export const MAX_ENTRIES = 20000;

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

/** "a/../b\\c" -> ["a", "b", "c"]: separators split, empty/dot parts dropped, each part cleaned. */
export function safeParts(raw: string): string[] {
  return raw
    .split(/[\/\\]+/)
    .filter(p => p !== '' && p !== '.' && p !== '..' && !/^[a-zA-Z]:$/.test(p))
    .map(cleanName);
}

const BOMB = 'A file inside unpacks to far more than it says. It was not opened (this is how "zip bombs" fill a disk).';
const DAMAGED = 'Part of this archive is damaged and cannot be unpacked.';

/** Thrown when the person stops the reading (or closes the window): nothing more is unpacked. */
export class ArchiveStopped extends ArchiveError {
  constructor() {
    super('Reading was stopped.');
  }
}

/** Unpacks `data`; past `limit` bytes out it stops with `over` (the "zip bomb" words, unless the caller has truer ones). */
async function unpack(data: Uint8Array, format: 'gzip' | 'deflate-raw', limit: number, signal?: AbortSignal, over = BOMB): Promise<Uint8Array> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format)).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw new ArchiveStopped();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new ArchiveError(over);
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError(DAMAGED);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---- inflate -------------------------------------------------------------------------------------------------------
// The browser's own unpacker cannot say where a packed stream ends, which a .gz of several members needs to know: the
// next member starts right after the end of this one (and its 8-byte trailer). So those are unpacked here, in one pass.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A Huffman code as a lookup on the next `bits` bits: each slot holds symbol << 4 | code length (0: no such code). */
interface Code {
  slots: Int32Array;
  bits: number;
}

function huffman(lengths: ArrayLike<number>, from: number, n: number): Code {
  const count = new Uint16Array(16);
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const len = lengths[from + i];
    count[len]++;
    if (len > bits) bits = len;
  }
  count[0] = 0;
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = (left << 1) - count[len];
    if (left < 0) throw new ArchiveError(DAMAGED);
  }
  const next = new Uint16Array(16);
  for (let len = 1, code = 0; len < 16; len++) next[len] = code = (code + count[len - 1]) << 1;
  const slots = new Int32Array(1 << bits);
  for (let sym = 0; sym < n; sym++) {
    const len = lengths[from + sym];
    if (!len) continue;
    const code = next[len]++;
    let rev = 0;
    for (let k = 0; k < len; k++) rev = (rev << 1) | ((code >> k) & 1);
    for (let i = rev; i < slots.length; i += 1 << len) slots[i] = (sym << 4) | len;
  }
  return { slots, bits };
}

let fixed: [Code, Code] | null = null;
function fixedCodes(): [Code, Code] {
  if (!fixed) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288);
    fixed = [huffman(l, 0, 288), huffman(new Uint8Array(30).fill(5), 0, 30)];
  }
  return fixed;
}

const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/**
 * Unpacks one raw "deflate" stream starting at b[start], and says where it ends (the byte after its last block).
 * Stops past `limit` bytes out; gives the page a moment now and then, and stops when `signal` is aborted.
 */
export async function inflateRaw(b: Uint8Array, start: number, limit: number, signal?: AbortSignal): Promise<{ out: Uint8Array; end: number }> {
  let pos = start;
  let buf = 0;
  let cnt = 0;
  let out = new Uint8Array(Math.min(limit, 4096));
  let len = 0;
  const fill = (n: number) => {
    while (cnt < n) {
      // Past the end reads as zeros, so a short code at the very end can be looked up; a stream that truly runs
      // past the end is caught below.
      if (pos >= b.length + 4) throw new ArchiveError(DAMAGED);
      buf |= (pos < b.length ? b[pos] : 0) << cnt;
      pos++;
      cnt += 8;
    }
  };
  const take = (n: number): number => {
    if (!n) return 0;
    fill(n);
    const v = buf & ((1 << n) - 1);
    buf >>>= n;
    cnt -= n;
    return v;
  };
  const decode = (c: Code): number => {
    fill(c.bits);
    const slot = c.slots[buf & ((1 << c.bits) - 1)];
    if (!slot) throw new ArchiveError(DAMAGED);
    const l = slot & 15;
    buf >>>= l;
    cnt -= l;
    return slot >> 4;
  };
  const room = (n: number) => {
    if (len + n <= out.length) return;
    if (len + n > limit) throw new ArchiveError(BOMB);
    const bigger = new Uint8Array(Math.min(limit, Math.max(out.length * 2, len + n)));
    bigger.set(out.subarray(0, len));
    out = bigger;
  };
  let lastPause = performance.now();
  let work = 0;
  const breathe = async () => {
    if (performance.now() - lastPause > 30) {
      await pause();
      lastPause = performance.now();
    }
    if (signal?.aborted) throw new ArchiveStopped();
  };
  for (let last = 0; !last; ) {
    await breathe();
    last = take(1);
    const type = take(2);
    if (type === 0) {
      // Stored: from the next whole byte, a length, its complement, then that many bytes as they are.
      buf >>>= cnt & 7;
      cnt -= cnt & 7;
      pos -= cnt >> 3;
      buf = 0;
      cnt = 0;
      if (pos + 4 > b.length) throw new ArchiveError(DAMAGED);
      const n = u16(b, pos);
      if ((n ^ 0xffff) !== u16(b, pos + 2) || pos + 4 + n > b.length) throw new ArchiveError(DAMAGED);
      room(n);
      out.set(b.subarray(pos + 4, pos + 4 + n), len);
      len += n;
      pos += 4 + n;
      continue;
    }
    let lit: Code;
    let dist: Code;
    if (type === 1) [lit, dist] = fixedCodes();
    else if (type === 2) {
      const nlit = take(5) + 257;
      const ndist = take(5) + 1;
      const nlen = take(4) + 4;
      if (nlit > 286 || ndist > 30) throw new ArchiveError(DAMAGED);
      const lens = new Uint8Array(19);
      for (let i = 0; i < nlen; i++) lens[ORDER[i]] = take(3);
      const lenCode = huffman(lens, 0, 19);
      const all = new Uint8Array(nlit + ndist);
      for (let i = 0; i < all.length; ) {
        const sym = decode(lenCode);
        if (sym < 16) all[i++] = sym;
        else {
          let value = 0;
          let times: number;
          if (sym === 16) {
            if (!i) throw new ArchiveError(DAMAGED);
            value = all[i - 1];
            times = 3 + take(2);
          } else times = sym === 17 ? 3 + take(3) : 11 + take(7);
          if (i + times > all.length) throw new ArchiveError(DAMAGED);
          all.fill(value, i, i + times);
          i += times;
        }
      }
      if (!all[256]) throw new ArchiveError(DAMAGED);
      lit = huffman(all, 0, nlit);
      dist = huffman(all, nlit, ndist);
    } else throw new ArchiveError(DAMAGED);
    for (;;) {
      if (work > 1 << 20) {
        work = 0;
        await breathe();
      }
      const sym = decode(lit);
      if (sym < 256) {
        room(1);
        out[len++] = sym;
        work++;
        continue;
      }
      if (sym === 256) break;
      const s = sym - 257;
      if (s >= 29) throw new ArchiveError(DAMAGED);
      const n = LEN_BASE[s] + take(LEN_EXTRA[s]);
      const d = decode(dist);
      if (d >= 30) throw new ArchiveError(DAMAGED);
      const back = DIST_BASE[d] + take(DIST_EXTRA[d]);
      if (back > len) throw new ArchiveError(DAMAGED);
      room(n);
      for (let i = 0, from = len - back; i < n; i++) out[len++] = out[from + i];
      work += n;
    }
  }
  // The rest of the last byte is padding; whole bytes still held were read ahead and belong to what follows.
  pos -= cnt >> 3;
  if (pos > b.length) throw new ArchiveError(DAMAGED);
  return { out: out.subarray(0, len), end: pos };
}

export function isZip(b: Uint8Array): boolean {
  return b.length >= 4 && u32(b, 0) === 0x04034b50 || (b.length >= 22 && u32(b, 0) === 0x06054b50);
}

/**
 * Where the zip's end record starts, or -1. It is looked for from the back, but a comment may itself hold the four
 * bytes "PK\x05\x06": a record is only taken as the real one when its comment length reaches the end of the file.
 * If none fits exactly (bytes added after the zip), the last one found is used.
 */
function zipEnd(b: Uint8Array): number {
  let loose = -1;
  for (let at = b.length - 22; at >= Math.max(0, b.length - 22 - 65535); at--) {
    if (u32(b, at) !== 0x06054b50) continue;
    if (at + 22 + u16(b, at + 20) === b.length) return at;
    if (loose < 0) loose = at;
  }
  return loose;
}

/** A DOS date and time as a zip stores them, in local time, as ms; undefined when it is not a real date. */
function dosDate(time: number, date: number): number | undefined {
  const year = 1980 + (date >> 9);
  const month = (date >> 5) & 15;
  const day = date & 31;
  const hour = time >> 11;
  const minute = (time >> 5) & 63;
  const second = (time & 31) * 2;
  // 31 February or hour 31 is no date at all: Date would roll it on into March or the next day, a date the file never had.
  if (!month || month > 12 || !day || day > new Date(year, month, 0).getDate() || hour > 23 || minute > 59 || second > 59) return undefined;
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}
export function isGzip(b: Uint8Array): boolean {
  return b.length >= 18 && b[0] === 0x1f && b[1] === 0x8b;
}
export function isTar(b: Uint8Array): boolean {
  return b.length >= 512 && String.fromCharCode(...b.subarray(257, 262)) === 'ustar' || (b.length >= 512 && tarChecksumOk(b.subarray(0, 512)));
}

// ---- zip -----------------------------------------------------------------------------------------------------------

/**
 * The refusals of a whole zip, in the words of what it is opened as: an archive in the Archive Opener (and the apps
 * that read their own files as zips), or a book in the Reader, which lists nothing and is no opener.
 */
const ZIP_WORDS = {
  archive: {
    opener: 'this opener',
    locked: 'This opener does not unlock zip passwords.',
    zip64: 'This .zip uses the "ZIP64" format for very large archives, which this opener does not read.',
    many: `This archive holds more than ${MAX_ENTRIES.toLocaleString('en-GB')} items, which is more than this opener will list.`,
    big: `This archive says it unpacks to more than ${formatSize(MAX_TOTAL)}, which is more than this opener will unpack.`,
  },
  book: {
    opener: 'the Reader',
    locked: 'The Reader does not unlock zip passwords.',
    zip64: 'This book is packed in the "ZIP64" format for very large archives, which the Reader does not read.',
    many: `This book is made of more than ${MAX_ENTRIES.toLocaleString('en-GB')} files, more than the Reader opens in one book.`,
    big: `This book says it unpacks to more than ${formatSize(MAX_TOTAL)}, more than the Reader opens in one book.`,
  },
};

/** Unix file kinds, in the top half of a zip entry's external attributes when the zip was made on unix. */
const UNIX_KIND = 0o170000;
const UNIX_FOLDER = 0o040000;
const UNIX_LINK = 0o120000;

export function readZip(b: Uint8Array, as: keyof typeof ZIP_WORDS = 'archive'): ArchiveEntry[] {
  const words = ZIP_WORDS[as];
  const end = zipEnd(b);
  if (end < 0) throw new ArchiveError('This does not look like a complete .zip file (its table of contents is missing). It may be cut short.');
  const count = u16(b, end + 10);
  let at = u32(b, end + 16);
  // Bytes in front of the zip (a self-extracting program renamed .zip) push every offset along. When the table of
  // contents is not where the end record says, it is looked for just before the end record instead.
  let shift = 0;
  const cdSize = u32(b, end + 12);
  if (count > 0 && at !== 0xffffffff && u32(b, at) !== 0x02014b50 && end - cdSize > at && u32(b, end - cdSize) === 0x02014b50) {
    shift = end - cdSize - at;
    at += shift;
  }
  // A count of 65,535 is a "ZIP64" zip only when its ZIP64 end locator sits just before the end record: a plain zip
  // may hold exactly that many, which is simply more than the cap below.
  const zip64 = end >= 20 && u32(b, end - 20) === 0x07064b50;
  if ((count === 0xffff && zip64) || at === 0xffffffff) throw new ArchiveError(words.zip64);
  if (count > MAX_ENTRIES) throw new ArchiveError(words.many);
  const entries: ArchiveEntry[] = [];
  let claimed = 0;
  let unnamed = 0;
  // Where each file's packed bytes lie (its local header to the end of its data), to find entries that share them.
  const spans: Array<{ index: number; from: number; to: number; size: number }> = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || u32(b, at) !== 0x02014b50) throw new ArchiveError('The table of contents of this .zip is damaged.');
    const madeOn = b[at + 5];
    const flags = u16(b, at + 8);
    const method = u16(b, at + 10);
    const crc = u32(b, at + 16);
    let packed = u32(b, at + 20);
    let size = u32(b, at + 24);
    const nameLen = u16(b, at + 28);
    const extraLen = u16(b, at + 30);
    const commentLen = u16(b, at + 32);
    let local = u32(b, at + 42);
    const external = u32(b, at + 38);
    const modified = dosDate(u16(b, at + 12), u16(b, at + 14));
    const nameBytes = b.subarray(at + 46, at + 46 + nameLen);
    let rawName = zipName(nameBytes, (flags & 0x800) !== 0);
    const extra = b.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
    // Info-ZIP's Unicode Path field (id 0x7075): the name in UTF-8, beside a main name in an old code page (where
    // "日本.txt" is "??.txt"). It is taken only when the sum it carries is that of the main name, so a field left
    // behind by a tool that renamed the entry afterwards is not used.
    for (let x = 0; x + 4 <= extra.length; x += 4 + u16(extra, x + 2)) {
      const len = u16(extra, x + 2);
      if (u16(extra, x) !== 0x7075 || len < 5 || x + 4 + len > extra.length || extra[x + 4] !== 1) continue;
      if (u32(extra, x + 5) === crc32(nameBytes)) {
        try {
          rawName = new TextDecoder('utf-8', { fatal: true }).decode(extra.subarray(x + 9, x + 4 + len));
        } catch {
          // Not UTF-8 after all: the main name stands.
        }
      }
      break;
    }
    // A size or place of 0xFFFFFFFF means the real one is in the "ZIP64" extra field (id 1), in the order unpacked
    // size, packed size, place. Streaming zippers write it even for tiny files.
    if (size === 0xffffffff || packed === 0xffffffff || local === 0xffffffff) {
      for (let x = 0; x + 4 <= extra.length; x += 4 + u16(extra, x + 2)) {
        if (u16(extra, x) !== 1) continue;
        let y = x + 4;
        const end64 = Math.min(extra.length, y + u16(extra, x + 2));
        const next = (): number => {
          if (y + 8 > end64) throw new ArchiveError('The table of contents of this .zip is damaged.');
          const value = u32(extra, y) + u32(extra, y + 4) * 2 ** 32;
          y += 8;
          return value;
        };
        if (size === 0xffffffff) size = next();
        if (packed === 0xffffffff) packed = next();
        if (local === 0xffffffff) local = next();
        break;
      }
    }
    local += shift;
    at += 46 + nameLen + extraLen + commentLen;
    let parts = safeParts(rawName);
    // What the entry is, by the file kind a zip made on unix (or a Mac) keeps in the top half of its attributes, or
    // else by the DOS folder flag. A folder is most often written with a "/" at the end; some tools give only the
    // flag, and an entry so marked that holds nothing is a folder too, not an empty file.
    const unixKind = madeOn === 3 || madeOn === 19 ? (external >>> 16) & UNIX_KIND : 0;
    const flaggedFolder = unixKind ? unixKind === UNIX_FOLDER : (external & 0x10) !== 0;
    const folder = /[\/\\]$/.test(rawName) || (flaggedFolder && size === 0);
    if (parts.length === 0) {
      // A folder named only "/" or ".." is the archive's own top: nothing to make. A file with no usable name is
      // still listed, under a made-up one, rather than vanishing without a word.
      if (folder) continue;
      parts = [`unnamed file ${++unnamed}`];
    }
    if (folder) {
      entries.push({ parts, folder, size: 0, modified, read: async () => new Uint8Array() });
      continue;
    }
    // A symbolic link (its bytes are the place it points to), a device or a pipe is not made, as in a .tar: it is
    // listed with why, so an extract names it under "Left out" rather than writing a small file of its target.
    if (unixKind && unixKind !== 0o100000 && unixKind !== UNIX_FOLDER) {
      const leftOut = unixKind === UNIX_LINK
        ? `“${parts.join('/')}” is a link to another place. Links are not made, so nothing outside the folder can be reached.`
        : `“${parts.join('/')}” is a device or a pipe, not a file.`;
      entries.push({ parts, folder: false, size: 0, modified, leftOut, read: async () => { throw new ArchiveError(leftOut); } });
      continue;
    }
    claimed += size;
    const read = async (signal?: AbortSignal): Promise<Uint8Array> => {
      if (flags & 1) throw new ArchiveError(`“${parts.join('/')}” is locked with a password. ${words.locked}`);
      if (local + 30 > b.length || u32(b, local) !== 0x04034b50) throw new ArchiveError(`“${parts.join('/')}” is damaged in this .zip.`);
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
      const data = b.subarray(start, start + packed);
      if (data.length < packed) throw new ArchiveError(`“${parts.join('/')}” is cut short in this .zip.`);
      // Every byte is checked against the sum the .zip carries (CRC-32): a damaged file is refused, not quietly extracted.
      const checked = (out: Uint8Array): Uint8Array => {
        if (crc32(out) !== crc) throw new ArchiveError(`“${parts.join('/')}” is damaged in this .zip (its bytes do not add up to the sum the .zip carries).`);
        return out;
      };
      if (method === 0) {
        // Stored as it is: the two sizes must agree, or a size check made on the listed size would mean nothing.
        if (packed !== size) throw new ArchiveError(`“${parts.join('/')}” is not the size the .zip says. It may be damaged.`);
        return checked(data.slice());
      }
      if (method === 8) {
        // Too big to unpack in a browser tab is said as itself, by name: the file is not a zip bomb for being big. The
        // claimed size stays the unpack limit, so a file that unpacks to more than it says is still the bomb.
        if (size > MAX_ENTRY) throw new ArchiveError(`“${parts.join('/')}” unpacks to ${formatSize(size)}, more than the ${formatSize(MAX_ENTRY)} the desktop unpacks for one file. It was not opened.`);
        // Past the size listed it is refused, in words that fit: a file listed as empty that holds data is damaged,
        // not "far more than it says".
        const over = size === 0
          ? `“${parts.join('/')}” is listed in this .zip as empty, but it holds data. It may be damaged, so it was not opened.`
          : `“${parts.join('/')}” unpacks to more than the ${formatSize(size)} this .zip lists for it. It was not opened: it may be damaged, or made to fill a disk, as "zip bombs" are.`;
        const out = await unpack(data, 'deflate-raw', size, signal, over);
        if (out.length !== size) throw new ArchiveError(`“${parts.join('/')}” did not unpack to the size the .zip says. It may be damaged.`);
        return checked(out);
      }
      throw new ArchiveError(`“${parts.join('/')}” is packed a way ${words.opener} does not read (method ${method}). Only the usual "deflate" and "stored" are read.`);
    };
    if (local + 30 <= b.length && u32(b, local) === 0x04034b50) {
      spans.push({ index: entries.length, from: local, to: local + 30 + u16(b, local + 26) + u16(b, local + 28) + packed, size });
    }
    entries.push({ parts, folder, size, modified, locked: (flags & 1) !== 0, read });
  }
  // Entries that point into the packed bytes of another (a few KB written out as hundreds of MB): no zip program makes
  // them, as each file has its own header and data. The first in the file comes out; the others are listed, left out
  // and named, and do not count toward the size limit, as they are never unpacked.
  spans.sort((x, y) => x.from - y.from || x.index - y.index);
  // The span the next must start at or after: the last whole one, stretched over any that point into it.
  let ownerIndex = -1;
  let ownerTo = 0;
  for (const s of spans) {
    if (ownerIndex >= 0 && s.from < ownerTo) {
      const e = entries[s.index];
      const ownerName = entries[ownerIndex].parts.join('/');
      const leftOut = `“${e.parts.join('/')}” shares its packed data with “${ownerName}” in this .zip, which zip programs never do, so it was not unpacked.`;
      entries[s.index] = { ...e, leftOut, shared: true, read: async () => { throw new ArchiveError(leftOut); } };
      claimed -= s.size;
      ownerTo = Math.max(ownerTo, s.to);
    } else {
      ownerIndex = s.index;
      ownerTo = s.to;
    }
  }
  if (claimed > MAX_TOTAL) throw new ArchiveError(words.big);
  return entries;
}

// ---- tar -----------------------------------------------------------------------------------------------------------

function tarChecksumOk(head: Uint8Array): boolean {
  const stored = parseInt(new TextDecoder().decode(head.subarray(148, 156)).replace(/\0.*$/s, '').trim(), 8);
  if (!Number.isFinite(stored)) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : head[i];
  return sum === stored;
}

const text = (b: Uint8Array) => new TextDecoder('utf-8').decode(b).replace(/\0.*$/s, '');

/**
 * A pax header's records, "<length> <key>=<value>\n" one after another, where the length counts the whole record in
 * bytes. Each is read from where the last one ended, by its length, so a value that itself holds " path=" (a comment)
 * is that value, not a name. From a record whose length is wrong (a careless writer) on, the rest is read a line at
 * a time, each line's key taken only at its start.
 */
function paxRecords(data: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  const put = (record: string) => {
    const equals = record.indexOf('=');
    if (equals > 0) out.set(record.slice(0, equals), record.slice(equals + 1));
  };
  let at = 0;
  while (at < data.length) {
    let space = at;
    while (space < data.length && space - at < 20 && data[space] >= 0x30 && data[space] <= 0x39) space++;
    const end = at + Number(String.fromCharCode(...data.subarray(at, space)));
    if (space === at || data[space] !== 0x20 || end > data.length || end <= space + 1 || data[end - 1] !== 0x0a) {
      for (const line of new TextDecoder('utf-8').decode(data.subarray(at)).split('\n')) {
        const m = /^\d+ (.*)$/s.exec(line);
        if (m) put(m[1]);
      }
      break;
    }
    put(new TextDecoder('utf-8').decode(data.subarray(space + 1, end - 1)));
    at = end;
  }
  return out;
}

/**
 * A .tar's entries. One cut short in its last file (a download that stopped, a full disk) still gives the files before
 * it: the cut file is listed, and refuses to unpack, with words naming it, and `notes` (if given) is told what is missing.
 */
export function readTar(b: Uint8Array, notes?: string[]): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  let at = 0;
  let longName: string | null = null;
  let longLink: string | null = null;
  let paxTime: number | undefined;
  let total = 0;
  // The files read so far, by their safe path: a hard link names one of them (tar stores the file first).
  const files = new Map<string, ArchiveEntry>();
  while (at + 512 <= b.length) {
    const head = b.subarray(at, at + 512);
    if (head.every(x => x === 0)) break;
    if (!tarChecksumOk(head)) throw new ArchiveError('This .tar is damaged (a header does not add up).');
    const size = parseInt(text(head.subarray(124, 136)).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new ArchiveError('This .tar is damaged (a size cannot be read).');
    const type = String.fromCharCode(head[156] || 48);
    const dataAt = at + 512;
    const data = b.subarray(dataAt, dataAt + size);
    if (data.length < size) {
      // Cut short inside this item: what came before is whole. Nothing is ever made from the part that is there.
      const file = type === '0' || type === '7';
      if (!entries.length && !file) throw new ArchiveError('This .tar is cut short.');
      let raw = longName ?? text(head.subarray(0, 100));
      if (longName === null && text(head.subarray(257, 262)) === 'ustar') {
        const prefix = text(head.subarray(345, 500));
        if (prefix) raw = prefix + '/' + raw;
      }
      const parts = safeParts(raw);
      const before = entries.filter(e => !e.folder).length;
      if (file && parts.length && !/[\/\\]$/.test(raw)) {
        const name = parts.join('/');
        const why = `“${name}” is cut short in this .tar: only ${formatSize(data.length)} of its ${formatSize(size)} are there, so it was not unpacked.`;
        entries.push({ parts, folder: false, size, leftOut: why, damaged: true, read: async () => { throw new ArchiveError(why); } });
        const rest = before ? ` The ${before === 1 ? 'file' : 'files'} before it ${before === 1 ? 'is' : 'are'} whole.` : '';
        notes?.push(`This .tar is cut short: “${name}” is not whole and cannot be unpacked.${rest}`);
      } else notes?.push('This .tar is cut short: its end is missing. The files listed are whole.');
      return entries;
    }
    at = dataAt + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = text(data);
      continue;
    }
    // GNU's long link target, for the entry that follows (as "L" is its long name).
    if (type === 'K') {
      longLink = text(data);
      continue;
    }
    if (type === 'x') {
      const pax = paxRecords(data);
      if (pax.has('path')) longName = pax.get('path')!;
      if (pax.has('linkpath')) longLink = pax.get('linkpath')!;
      const t = /^\d+(?:\.\d+)?$/.exec(pax.get('mtime') ?? '');
      if (t) paxTime = Math.round(Number(t[0]) * 1000);
      continue;
    }
    if (type === 'g') continue;
    let raw = longName ?? text(head.subarray(0, 100));
    if (longName === null && text(head.subarray(257, 262)) === 'ustar') {
      const prefix = text(head.subarray(345, 500));
      if (prefix) raw = prefix + '/' + raw;
    }
    longName = null;
    const link = longLink ?? text(head.subarray(157, 257));
    longLink = null;
    // When the file was last changed: seconds since 1970 in octal (a long-header "mtime" wins, as it is exact).
    const seconds = parseInt(text(head.subarray(136, 148)).trim(), 8);
    const modified = paxTime ?? (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined);
    paxTime = undefined;
    const parts = safeParts(raw);
    if (parts.length === 0) continue;
    // Old tar programs wrote a folder as an ordinary entry (type 0 or none) whose name ends in "/": a folder too.
    // GNU's "D" is a folder with a list of its names, which is not needed to make it.
    if (type === '5' || type === 'D' || ((type === '0' || type === '7') && /[\/\\]$/.test(raw))) entries.push({ parts, folder: true, size: 0, modified, read: async () => new Uint8Array() });
    else if (type === '0' || type === '7') {
      total += size;
      if (total > MAX_TOTAL) throw new ArchiveError('This archive unpacks to more than 500 MB, which is more than this opener will unpack.');
      const file: ArchiveEntry = { parts, folder: false, size, modified, read: async () => data.slice() };
      entries.push(file);
      files.set(parts.join('/'), file);
    } else if (type === '1' && files.has(safeParts(link).join('/'))) {
      // A hard link: the second and later names of one file. Its bytes are the earlier file's, which is already inside
      // the archive and already given a safe name, so it comes out as a copy of that file.
      const target = files.get(safeParts(link).join('/'))!;
      total += target.size;
      if (total > MAX_TOTAL) throw new ArchiveError('This archive unpacks to more than 500 MB, which is more than this opener will unpack.');
      const file: ArchiveEntry = { parts, folder: false, size: target.size, modified, read: target.read };
      entries.push(file);
      files.set(parts.join('/'), file);
    } else if (type !== 'V') {
      // Anything else is not made: a symbolic link could point outside the folder, and devices and pipes are not files
      // here. It is still listed, with why, so an extract names it rather than leaving it out without a word. (A "V" is
      // the tape's own label, not an item.)
      const name = `“${parts.join('/')}”`;
      const leftOut = type === '1' ? `${name} is a hard link to “${safeParts(link).join('/')}”, which this archive does not hold before it.`
        : type === '2' ? `${name} is a link to another place (“${link}”). Links are not made, so nothing outside the folder can be reached.`
        : type === 'S' ? `${name} is a sparse file, which this opener does not unpack.`
        : type === '3' || type === '4' || type === '6' ? `${name} is a device or a pipe, not a file.`
        : `${name} is a kind of item this opener does not unpack (tar type “${type}”).`;
      entries.push({ parts, folder: false, size: 0, modified, leftOut, read: async () => { throw new ArchiveError(leftOut); } });
    }
    if (entries.length > MAX_ENTRIES) throw new ArchiveError(ZIP_WORDS.archive.many);
  }
  // A piece of a header left at the end (not the zero blocks a .tar ends with): an item after these was cut off.
  if (at < b.length && entries.length && b.subarray(at).some(x => x !== 0)) notes?.push('This .tar is cut short: its end is missing. The files listed are whole.');
  return entries;
}

// ---- gzip ----------------------------------------------------------------------------------------------------------

/** The file name stored in a .gz header, if any. */
export function gzipName(b: Uint8Array): string | null {
  if (!isGzip(b) || !(b[3] & 8)) return null;
  let at = 10;
  if (b[3] & 4) at += 2 + u16(b, 10);
  const end = b.indexOf(0, at);
  if (end < 0) return null;
  const parts = safeParts(new TextDecoder('latin1').decode(b.subarray(at, end)));
  return parts[parts.length - 1] ?? null;
}

/** Where the packed data of the gzip member at b[at] starts, after its header. */
function gzipBody(b: Uint8Array, at: number): number {
  if (at + 18 > b.length || b[at] !== 0x1f || b[at + 1] !== 0x8b || b[at + 2] !== 8) throw new ArchiveError(DAMAGED);
  const flags = b[at + 3];
  let p = at + 10;
  if (flags & 4) p += 2 + u16(b, p);
  for (const bit of [8, 16]) {
    if (!(flags & bit)) continue;
    const zero = b.indexOf(0, p);
    if (zero < 0) throw new ArchiveError(DAMAGED);
    p = zero + 1;
  }
  if (flags & 2) p += 2;
  if (p >= b.length) throw new ArchiveError(DAMAGED);
  return p;
}

/**
 * Unpacks a .gz whole, even one made of several members one after another (cat a.gz b.gz, pigz, bgzip), which a
 * single gzip unpacker stops after the first of. Most are one member, which the browser's own unpacker reads fastest.
 * Otherwise each member is read once, start to end: it ends where its packed stream ends, then its 8-byte trailer
 * (checksum and size, both checked), and the next member must start right there. Nothing is searched for.
 */
async function gunzipAll(b: Uint8Array, signal?: AbortSignal, notes?: string[]): Promise<Uint8Array> {
  try {
    return await unpack(b, 'gzip', MAX_TOTAL, signal);
  } catch (error) {
    if (error instanceof ArchiveStopped || (error instanceof ArchiveError && error.message === BOMB)) throw error;
  }
  const pieces: Uint8Array[] = [];
  let total = 0;
  let start = 0;
  while (start < b.length) {
    // Zero bytes padding the end (some tape tools) are not another member.
    if (pieces.length && b.subarray(start).every(x => x === 0)) break;
    // Other bytes that are not the start of another member (a tool that wrote past the end, a copy with something
    // added): what came before checked out whole, so it is given, and the person told what was left.
    if (pieces.length && (b[start] !== 0x1f || b[start + 1] !== 0x8b)) {
      const extra = b.length - start;
      notes?.push(`This .gz has ${extra === 1 ? '1 extra byte' : `${extra.toLocaleString('en-GB')} extra bytes`} after its end, which ${extra === 1 ? 'was' : 'were'} left out. What it holds is whole: its own check adds up.`);
      break;
    }
    const { out, end } = await inflateRaw(b, gzipBody(b, start), MAX_TOTAL - total, signal);
    if (end + 8 > b.length || u32(b, end) !== crc32(out) || u32(b, end + 4) !== out.length >>> 0) throw new ArchiveError(DAMAGED);
    pieces.push(out);
    total += out.length;
    start = end + 8;
  }
  if (pieces.length === 1) return pieces[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Any of the three; `name` is the archive's own file name (used to name what a plain .gz holds). Aborting `signal`
 * stops the unpacking of a .gz part-way (ArchiveStopped). An archive damaged only at its end (a .gz with bytes after
 * it, a .tar cut short in its last file) gives what is whole, and `notes`, if given, is told what was not.
 */
export async function readArchive(bytes: Uint8Array, name: string, signal?: AbortSignal, notes?: string[]): Promise<ArchiveEntry[]> {
  if (isZip(bytes)) return readZip(bytes);
  if (isGzip(bytes)) {
    const inner = await gunzipAll(bytes, signal, notes);
    if (isTar(inner)) return readTar(inner, notes);
    const plain = gzipName(bytes) ?? (cleanName(name.replace(/\.(gz|tgz)$/i, '')) || 'file');
    // The gzip header's MTIME (seconds since 1970, 0 when not stored) is the date of the file it holds.
    const seconds = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
    return [{ parts: [plain], folder: false, size: inner.length, modified: seconds ? seconds * 1000 : undefined, read: async () => inner }];
  }
  if (isTar(bytes)) return readTar(bytes, notes);
  // A zip with something in front of it (a self-extracting program) starts with other bytes but still ends in a zip.
  if (zipEnd(bytes) >= 0) return readZip(bytes);
  if (bytes[0] === 0x37 && bytes[1] === 0x7a) throw new ArchiveError('This is a .7z archive. This opener reads .zip, .gz and .tar only.');
  if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72) throw new ArchiveError('This is a .rar archive. This opener reads .zip, .gz and .tar only.');
  throw new ArchiveError('This is not a .zip, .gz or .tar file this opener can read. It may be damaged, or another kind of file with the wrong name.');
}
