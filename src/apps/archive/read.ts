// Reads .zip, .gz, .tar and .tar.gz/.tgz files (no browser needed except DecompressionStream, which Node has too).
// Nothing inside an archive is trusted: every stored name is split into parts and each part made safe, so "../x",
// "/etc/x" or "C:\x" can only ever land inside the folder being extracted to. Unpacking stops at a size cap, so a
// small file that claims to hold gigabytes ("zip bomb") is refused part-way instead of filling the store.
import { crc32 } from '../../core/zip.ts';
import { cleanName } from '../../fs/names.ts';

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
  read(): Promise<Uint8Array>;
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

async function unpack(data: Uint8Array, format: 'gzip' | 'deflate-raw', limit: number): Promise<Uint8Array> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format)).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new ArchiveError('A file inside unpacks to far more than it says. It was not opened (this is how "zip bombs" fill a disk).');
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError('Part of this archive is damaged and cannot be unpacked.');
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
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
  const month = (date >> 5) & 15;
  const day = date & 31;
  if (!month || month > 12 || !day) return undefined;
  return new Date(1980 + (date >> 9), month - 1, day, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime();
}
export function isGzip(b: Uint8Array): boolean {
  return b.length >= 18 && b[0] === 0x1f && b[1] === 0x8b;
}
export function isTar(b: Uint8Array): boolean {
  return b.length >= 512 && String.fromCharCode(...b.subarray(257, 262)) === 'ustar' || (b.length >= 512 && tarChecksumOk(b.subarray(0, 512)));
}

// ---- zip -----------------------------------------------------------------------------------------------------------

export function readZip(b: Uint8Array): ArchiveEntry[] {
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
  if (count === 0xffff || at === 0xffffffff) throw new ArchiveError('This .zip uses the "ZIP64" format for very large archives, which this opener does not read.');
  if (count > MAX_ENTRIES) throw new ArchiveError(`This archive holds more than ${MAX_ENTRIES} items, which is more than this opener will list.`);
  const entries: ArchiveEntry[] = [];
  let claimed = 0;
  let unnamed = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || u32(b, at) !== 0x02014b50) throw new ArchiveError('The table of contents of this .zip is damaged.');
    const flags = u16(b, at + 8);
    const method = u16(b, at + 10);
    const crc = u32(b, at + 16);
    let packed = u32(b, at + 20);
    let size = u32(b, at + 24);
    const nameLen = u16(b, at + 28);
    const extraLen = u16(b, at + 30);
    const commentLen = u16(b, at + 32);
    let local = u32(b, at + 42);
    const modified = dosDate(u16(b, at + 12), u16(b, at + 14));
    const rawName = zipName(b.subarray(at + 46, at + 46 + nameLen), (flags & 0x800) !== 0);
    // A size or place of 0xFFFFFFFF means the real one is in the "ZIP64" extra field (id 1), in the order unpacked
    // size, packed size, place. Streaming zippers write it even for tiny files.
    if (size === 0xffffffff || packed === 0xffffffff || local === 0xffffffff) {
      const extra = b.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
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
    const folder = /[\/\\]$/.test(rawName);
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
    claimed += size;
    const read = async (): Promise<Uint8Array> => {
      if (flags & 1) throw new ArchiveError(`“${parts.join('/')}” is locked with a password. This opener does not unlock zip passwords.`);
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
        const out = await unpack(data, 'deflate-raw', Math.min(MAX_ENTRY, size));
        if (out.length !== size) throw new ArchiveError(`“${parts.join('/')}” did not unpack to the size the .zip says. It may be damaged.`);
        return checked(out);
      }
      throw new ArchiveError(`“${parts.join('/')}” is packed a way this opener does not read (method ${method}). Only the usual "deflate" and "stored" are read.`);
    };
    entries.push({ parts, folder, size, modified, locked: (flags & 1) !== 0, read });
  }
  if (claimed > MAX_TOTAL) throw new ArchiveError('This archive says it unpacks to more than 500 MB, which is more than this opener will unpack.');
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

export function readTar(b: Uint8Array): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  let at = 0;
  let longName: string | null = null;
  let total = 0;
  while (at + 512 <= b.length) {
    const head = b.subarray(at, at + 512);
    if (head.every(x => x === 0)) break;
    if (!tarChecksumOk(head)) throw new ArchiveError('This .tar is damaged (a header does not add up).');
    const size = parseInt(text(head.subarray(124, 136)).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new ArchiveError('This .tar is damaged (a size cannot be read).');
    const type = String.fromCharCode(head[156] || 48);
    const dataAt = at + 512;
    const data = b.subarray(dataAt, dataAt + size);
    if (data.length < size) throw new ArchiveError('This .tar is cut short.');
    at = dataAt + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = text(data);
      continue;
    }
    if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(data));
      if (m) longName = m[1];
      continue;
    }
    if (type === 'g') continue;
    let raw = longName ?? text(head.subarray(0, 100));
    if (longName === null && text(head.subarray(257, 262)) === 'ustar') {
      const prefix = text(head.subarray(345, 500));
      if (prefix) raw = prefix + '/' + raw;
    }
    longName = null;
    const parts = safeParts(raw);
    if (parts.length === 0) continue;
    // Old tar programs wrote a folder as an ordinary entry (type 0 or none) whose name ends in "/": a folder too.
    if (type === '5' || ((type === '0' || type === '7') && /[\/\\]$/.test(raw))) entries.push({ parts, folder: true, size: 0, read: async () => new Uint8Array() });
    else if (type === '0' || type === '7') {
      total += size;
      if (total > MAX_TOTAL) throw new ArchiveError('This archive unpacks to more than 500 MB, which is more than this opener will unpack.');
      entries.push({ parts, folder: false, size, read: async () => data.slice() });
    }
    // Links, devices and the like are skipped: they are not files, and a link could point outside the folder.
    if (entries.length > MAX_ENTRIES) throw new ArchiveError(`This archive holds more than ${MAX_ENTRIES} items, which is more than this opener will list.`);
  }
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

/**
 * Unpacks a .gz whole, even one made of several members one after another (cat a.gz b.gz, pigz, bgzip), which a
 * single gzip unpacker stops after the first of. Each next member starts with 1F 8B 08; the first place a member
 * unpacks cleanly up to is where it ends.
 */
async function gunzipAll(b: Uint8Array): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let total = 0;
  let start = 0;
  while (start < b.length) {
    let piece: Uint8Array | null = null;
    let next = b.length;
    for (let p = b.indexOf(0x1f, start + 18); p >= 0 && p + 3 <= b.length; p = b.indexOf(0x1f, p + 1)) {
      if (b[p + 1] !== 0x8b || b[p + 2] !== 8) continue;
      try {
        piece = await unpack(b.subarray(start, p), 'gzip', MAX_TOTAL - total);
        next = p;
        break;
      } catch (error) {
        if (error instanceof ArchiveError && /zip bombs/.test(error.message)) throw error;
      }
    }
    piece ??= await unpack(b.subarray(start), 'gzip', MAX_TOTAL - total);
    pieces.push(piece);
    total += piece.length;
    start = next;
    // Zero bytes padding the end (some tape tools) are not another member.
    if (start < b.length && b.subarray(start).every(x => x === 0)) break;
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

/** Any of the three; `name` is the archive's own file name (used to name what a plain .gz holds). */
export async function readArchive(bytes: Uint8Array, name: string): Promise<ArchiveEntry[]> {
  if (isZip(bytes)) return readZip(bytes);
  if (isGzip(bytes)) {
    const inner = await gunzipAll(bytes);
    if (isTar(inner)) return readTar(inner);
    const plain = gzipName(bytes) ?? (cleanName(name.replace(/\.(gz|tgz)$/i, '')) || 'file');
    return [{ parts: [plain], folder: false, size: inner.length, read: async () => inner }];
  }
  if (isTar(bytes)) return readTar(bytes);
  // A zip with something in front of it (a self-extracting program) starts with other bytes but still ends in a zip.
  if (zipEnd(bytes) >= 0) return readZip(bytes);
  if (bytes[0] === 0x37 && bytes[1] === 0x7a) throw new ArchiveError('This is a .7z archive. This opener reads .zip, .gz and .tar only.');
  if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72) throw new ArchiveError('This is a .rar archive. This opener reads .zip, .gz and .tar only.');
  throw new ArchiveError('This is not a .zip, .gz or .tar file this opener can read. It may be damaged, or another kind of file with the wrong name.');
}
