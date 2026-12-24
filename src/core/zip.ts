// A small zip writer, so a folder can be downloaded as one file (stored, not packed) and a spreadsheet saved as .xlsx
// (packed with the browser's own "deflate"). Our own code.
// A folder is an entry whose name ends in "/" and has no data. Names are written as UTF-8 (flag bit 11).
export interface ZipEntry {
  /** Path inside the zip with "/" between parts; a trailing "/" makes it a folder. */
  name: string;
  data?: Uint8Array;
  modified: number;
}

const encoder = new TextEncoder();

/**
 * A plain .zip (not the 64-bit "ZIP64" kind, which this writer does not make) holds at most 65,534 items, names up to
 * 65,535 bytes and up to 4 GB in all. Past those it is refused in these words before anything is written; a RangeError,
 * as it always was, so callers that catch that still do.
 */
export class ZipLimitError extends RangeError {}

const MAX_ITEMS = 0xfffe;
const MAX_NAME = 0xffff;

/** Refuses a name a .zip cannot hold (its length is stored in 16 bits). */
export function checkZipName(name: string): void {
  if (encoder.encode(name).length <= MAX_NAME) return;
  const start = name.length > 60 ? name.slice(0, 60) + '…' : name;
  throw new ZipLimitError(`A name inside is too long for a .zip file (over 65,535 bytes): ${start}`);
}

function checkItems(entries: { name: string }[]): void {
  if (entries.length > MAX_ITEMS) throw new ZipLimitError(`There are too many items for one .zip file (a .zip holds up to 65,534).`);
  for (const e of entries) checkZipName(e.name);
}

const TOO_BIG = 'This is too big for one .zip file (a .zip holds up to 4 GB).';

let table: Uint32Array | null = null;

/**
 * The CRC-32 of data[start, end) (zip, PNG and DWG use the same one). `seed`: the CRC of what came before, so a long
 * run can be checked in pieces: crc32(b, crc32(a)) is the CRC of a then b.
 */
export function crc32(data: Uint8Array, seed = 0, start = 0, end = data.length): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = ~seed >>> 0;
  for (let i = start; i < end; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

function dosTime(ms: number): { time: number; date: number } {
  // A zip date holds 1980 to 2107 (seven bits of year): anything later is kept as the last moment it can hold, not
  // let wrap round to the 1980s.
  const d = new Date(Math.min(Math.max(ms, Date.UTC(1980, 0, 2)), new Date(2107, 11, 31, 23, 59, 58).getTime()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Builds the zip. Throws a ZipLimitError if it would need the 64-bit zip format (4 GB, 65,535 entries, a name over 64 KB). */
export function zipStore(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  return join(layout(stored(entries)));
}

/** As zipStore, as a Blob for a download: the parts are not first copied into one array (the browser can keep a Blob on disk). */
export function zipBlob(entries: ZipEntry[]): Blob {
  return new Blob(layout(stored(entries)) as BlobPart[], { type: 'application/octet-stream' });
}

function stored(entries: ZipEntry[]): Packed[] {
  checkItems(entries);
  return entries.map(e => {
    const data = e.data ?? new Uint8Array(0);
    return { name: e.name, modified: e.modified, data, size: data.length, crc: crc32(data), method: 0 };
  });
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** As zipStore, but each file is packed ("deflate", as an .xlsx made by Excel is), so text-heavy files come out small. */
export async function zipDeflate(entries: ZipEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  checkItems(entries);
  const packed: Packed[] = [];
  for (const e of entries) {
    const data = e.data ?? new Uint8Array(0);
    if (!data.length || e.name.endsWith('/')) {
      packed.push({ name: e.name, modified: e.modified, data, size: data.length, crc: crc32(data), method: 0 });
      continue;
    }
    packed.push({ name: e.name, modified: e.modified, data: await deflate(data), size: data.length, crc: crc32(data), method: 8 });
  }
  return join(layout(packed));
}

interface Packed {
  name: string;
  modified: number;
  /** The bytes as stored (packed when method is 8). */
  data: Uint8Array;
  /** The unpacked size and checksum. */
  size: number;
  crc: number;
  method: 0 | 8;
}

/** The zip's parts in order: each file's header, name and bytes, then the folder at the end. */
function layout(entries: Packed[]): Uint8Array[] {
  checkItems(entries);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    if (offset + data.length + name.length + 100 > 0xffffffff || entry.size > 0xfffffffe) throw new ZipLimitError(TOO_BIG);
    const { time, date } = dosTime(entry.modified);
    const crc = entry.crc;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, entry.method, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, entry.size, true);
    local.setUint16(26, name.length, true);
    const head = new Uint8Array(local.buffer);
    parts.push(head, name, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, entry.method, true);
    dir.setUint16(12, time, true);
    dir.setUint16(14, date, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, entry.size, true);
    dir.setUint16(28, name.length, true);
    if (entry.name.endsWith('/')) dir.setUint32(38, 0x10, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += head.length + name.length + data.length;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  if (offset + centralSize + 22 > 0xffffffff) throw new ZipLimitError(TOO_BIG);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return [...parts, ...central, new Uint8Array(end.buffer)];
}

function join(all: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(all.reduce((n, p) => n + p.length, 0)));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
