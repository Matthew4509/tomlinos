// Walk W24 (December 2026) of the Archive Opener: the faults found in its reading and its Extract, each failing before
// its fix. The window's own steps are in test/browser-walk-round4.mjs.
// Run: node --test test/walk-w24-archive.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { nameProblem } from '../src/fs/names.ts';
import { ArchiveError, ArchiveStopped, readArchive, type ArchiveEntry } from '../src/core/unzip.ts';
import { MAX_DEPTH, extractEntries, extractRun } from '../src/apps/archive/extract.ts';
import { counted, extractFolderName } from '../src/apps/archive.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const file = (path: string, text: string, extra: Partial<ArchiveEntry> = {}): ArchiveEntry => ({ parts: path.split('/'), folder: false, size: text.length, read: async () => enc(text), ...extra });

async function fresh() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  return fs;
}

interface ZipItem {
  name: string;
  data?: Buffer;
  deflate?: boolean;
  /** The "made by" field: (3 << 8) is unix. */
  madeBy?: number;
  extAttr?: number;
  dosDate?: number;
  dosTime?: number;
  /** The name's own bytes, when not the UTF-8 of `name` (the "names are UTF-8" flag is then left off). */
  nameBytes?: Buffer;
  /** The central entry's extra fields. */
  extra?: Buffer;
  /** The unpacked size the zip claims, when it lies. */
  claims?: number;
}

/** A small zip writer, enough to make the odd entries the walk found. `count` is the end record's, when it lies. */
function zip(entries: ZipItem[], o: { count?: number; zip64Locator?: boolean } = {}): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = e.nameBytes ?? Buffer.from(e.name);
    const flags = e.nameBytes ? 0 : 0x800;
    const extra = e.extra ?? Buffer.alloc(0);
    const raw = e.data ?? Buffer.alloc(0);
    const packed = e.deflate ? deflateRawSync(raw) : raw;
    const claims = e.claims ?? raw.length;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(flags, 6); h.writeUInt16LE(e.deflate ? 8 : 0, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(claims, 22); h.writeUInt16LE(name.length, 26);
    locals.push(h, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(e.madeBy ?? 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(e.deflate ? 8 : 0, 10);
    c.writeUInt16LE(e.dosTime ?? 0, 12); c.writeUInt16LE(e.dosDate ?? 0x5821, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(claims, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30); c.writeUInt32LE((e.extAttr ?? 0) >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name, extra);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(o.count ?? entries.length, 8); end.writeUInt16LE(o.count ?? entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  // The ZIP64 end locator, which a real ZIP64 zip puts just before the end record (its record is not needed here).
  const locator = Buffer.alloc(o.zip64Locator ? 20 : 0);
  if (o.zip64Locator) locator.writeUInt32LE(0x07064b50, 0);
  return new Uint8Array(Buffer.concat([...locals, cd, locator, end]));
}

/** A ustar header with a right checksum. */
function tarHead(name: string, size: number, type = '0'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write('14000000000\0', 136); h.write(type, 156);
  h.write('ustar\0', 257); h.write('00', 263); h.fill(32, 148, 156);
  let sum = 0;
  for (const x of h) sum += x;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
/** One pax record, its length counting itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let n = Buffer.byteLength(body) + 1;
  while (String(n).length + Buffer.byteLength(body) !== n) n++;
  return n + body;
}

test('W24-P1-2: an archive whose name ends in a dot or a space before ".zip" gets an extract folder the file system takes', async () => {
  const fs = new FileSystem(new MemoryStore());
  for (const [archive, folder] of [['a..zip', 'a'], ['Report final .zip', 'Report final'], ['photos. .tar.gz', 'photos'], [' lead.zip', 'lead'], ['...zip', 'Extracted']]) {
    const name = extractFolderName(archive, []);
    assert.equal(nameProblem(name), null, `“${archive}” gives the folder name “${name}”: ${nameProblem(name)}`);
    assert.equal(name, folder);
    assert.equal((await fs.mkdir(`/Documents/${name}`)).name, folder);
  }
  // The usual names are as before.
  assert.equal(extractFolderName('photos.v1.zip', ['photos.v1']), 'photos.v1 (2)');
});

test('W24-P1-4: Stop pressed while a big file is being unpacked stops its unpacking, and that file is not saved', async () => {
  const fs = await fresh();
  let stopped = false;
  const pick = [file('first.txt', 'one'), file('big.bin', 'x', { read: async () => { stopped = true; return enc('big bytes'); } }), file('after.txt', 'after')];
  const run = extractRun(pick);
  const how = await extractEntries(fs, pick, '/Documents', 'pack', run, { stopped: () => stopped, aborted: () => false });
  assert.equal(how, 'stopped');
  const names = (await fs.list('/Documents/pack')).map(e => e.name);
  assert.deepEqual(names, ['first.txt'], 'Stop came while big.bin was being unpacked; only the file before it is kept');
  assert.equal(run.done, 1);
  assert.deepEqual(run.skipped, [], 'a stopped file is not called damaged');
  // The unpacking itself listens to Stop: a zip entry's read is given the extract's signal and ends part-way.
  const [big] = await readArchive(zip([{ name: 'big.bin', data: Buffer.alloc(8 << 20), deflate: true }]), 'big.zip');
  const halt = new AbortController();
  halt.abort();
  await assert.rejects(big.read(halt.signal), ArchiveStopped);
  let given: AbortSignal | undefined;
  const halt2 = new AbortController();
  const watched = [file('w.txt', 'w', { read: async (signal?: AbortSignal) => { given = signal; halt2.abort(); throw new ArchiveStopped(); } })];
  const run2 = extractRun(watched);
  assert.equal(await extractEntries(fs, watched, '/Documents', 'pack2', run2, { stopped: () => halt2.signal.aborted, aborted: () => false, signal: halt2.signal }), 'stopped');
  assert.equal(given, halt2.signal);
  assert.deepEqual(run2.skipped, []);
});

test('W24-P2-1: a file in exactly 64 folders comes out; only one deeper is left out, as "more than 64 folders deep" says', async () => {
  const fs = await fresh();
  const at = (n: number) => Array(n).fill('d').join('/');
  const pick = [file(`${at(MAX_DEPTH)}/in.txt`, 'x'), file(`${at(MAX_DEPTH + 1)}/out.txt`, 'y'), { ...file(at(MAX_DEPTH + 1), ''), folder: true }];
  const run = extractRun(pick);
  assert.equal(await extractEntries(fs, pick, '/Documents', 'deep', run, { stopped: () => false, aborted: () => false }), 'done');
  assert.equal(run.done, 1);
  assert.equal(run.deep, 2, 'the file in 65 folders and the 65th folder itself are left out');
  assert.deepEqual((await fs.list(`/Documents/deep/${at(MAX_DEPTH)}`)).map(e => e.name), ['in.txt']);
});

test('W24-P2-2: a unix symbolic link inside a zip is listed as left out, with why, not extracted as a small file of its target', async () => {
  const unix = (3 << 8) | 20;
  const entries = await readArchive(zip([
    { name: 'link', data: Buffer.from('../../../somewhere'), madeBy: unix, extAttr: (0o120777 << 16) >>> 0 },
    { name: 'pipe', madeBy: unix, extAttr: (0o010644 << 16) >>> 0 },
    { name: 'plain.txt', data: Buffer.from('p'), madeBy: unix, extAttr: (0o100644 << 16) >>> 0 },
  ]), 'l.zip');
  assert.match(entries[0].leftOut ?? '', /^“link” is a link to another place\. Links are not made/);
  assert.equal(entries[0].size, 0);
  assert.match(entries[1].leftOut ?? '', /“pipe” is a device or a pipe, not a file/);
  assert.equal(entries[2].leftOut, undefined);
  const fs = await fresh();
  const run = extractRun(entries);
  await extractEntries(fs, entries, '/Documents', 'links', run, { stopped: () => false, aborted: () => false });
  assert.deepEqual((await fs.list('/Documents/links')).map(e => e.name), ['plain.txt']);
  assert.equal(run.skipped.length, 2, 'the link and the pipe are named under "Left out"');
  // The same mode bits from a zip made on Windows (made-by 0) mean nothing: that file comes out as itself.
  const [dos] = await readArchive(zip([{ name: 'a.txt', data: Buffer.from('a'), extAttr: (0o120777 << 16) >>> 0 }]), 'w.zip');
  assert.equal(dos.leftOut, undefined);
});

test('W24-P2-4: a pax comment holding " path=" is the comment; the tar entry keeps its own name (or its real pax path)', async () => {
  const tarOf = (pax: string) => new Uint8Array(Buffer.concat([tarHead('PaxHeader', Buffer.byteLength(pax), 'x'), pad(Buffer.from(pax)), tarHead('real.txt', 1), pad(Buffer.from('R')), Buffer.alloc(1024)]));
  const [one] = await readArchive(tarOf(paxRecord('comment', 'see 1 path=other.txt')), 't.tar');
  assert.equal(one.parts.join('/'), 'real.txt');
  // The walk's own record, whose length is one out (33 for 32 bytes), read a line at a time: still the comment.
  const [careless] = await readArchive(tarOf('33 comment=see 1 path=other.txt\n'), 't.tar');
  assert.equal(careless.parts.join('/'), 'real.txt');
  // A real path record, after the comment, still names it; and a length counted in bytes, not letters.
  const [two] = await readArchive(tarOf(paxRecord('comment', 'x 9 path=no.txt') + paxRecord('path', 'docs/Köln.txt') + paxRecord('mtime', '1700000000.5')), 't.tar');
  assert.equal(two.parts.join('/'), 'docs/Köln.txt');
  assert.equal(two.modified, 1700000000500);
});

test('W24-P2-5: a zip date that is no date (31 February, hour 31, minute 61) is none, not rolled on into March', async () => {
  const day = (y: number, m: number, d: number) => ((y - 1980) << 9) | (m << 5) | d;
  const dated = async (dosDate: number, dosTime = 0) => (await readArchive(zip([{ name: 'a', data: Buffer.from('1'), dosDate, dosTime }]), 'd.zip'))[0].modified;
  assert.equal(await dated(day(2024, 2, 31)), undefined);
  assert.equal(await dated(day(2023, 2, 29)), undefined, '2023 has no 29 February');
  assert.equal(await dated(day(2024, 4, 31)), undefined);
  assert.equal(await dated(day(2024, 3, 1), 31 << 11), undefined, 'hour 31');
  assert.equal(await dated(day(2024, 3, 1), 61 << 5), undefined, 'minute 61');
  assert.equal(await dated(day(2024, 3, 1), 30), undefined, 'second 60');
  // Real dates are as before, a leap day too.
  assert.equal(await dated(day(2024, 2, 29), (23 << 11) | (59 << 5) | 29), new Date(2024, 1, 29, 23, 59, 58).getTime());
  assert.equal(await dated(day(2024, 12, 31)), new Date(2024, 11, 31).getTime());
});

test('W24-P2-8: an entry with the DOS folder flag (or a unix folder mode) and no "/" is a folder, not an empty file', async () => {
  const fs = await fresh();
  const entries = await readArchive(zip([
    { name: 'docs', extAttr: 0x10 },
    { name: 'docs/a.txt', data: Buffer.from('a') },
    { name: 'src', madeBy: (3 << 8) | 20, extAttr: (0o040755 << 16) >>> 0 },
    { name: 'src/b.txt', data: Buffer.from('b') },
  ]), 'f.zip');
  assert.deepEqual(entries.map(e => e.folder), [true, false, true, false]);
  const run = extractRun(entries);
  await extractEntries(fs, entries, '/Documents', 'flags', run, { stopped: () => false, aborted: () => false });
  assert.deepEqual((await fs.list('/Documents/flags')).map(e => `${e.kind} ${e.name}`).sort(), ['folder docs', 'folder src']);
  assert.deepEqual(run.renamed, [], 'nothing came out as "docs (2)"');
  // A file that holds bytes is a file, whatever flag it carries.
  const [odd] = await readArchive(zip([{ name: 'odd', data: Buffer.from('data'), extAttr: 0x10 }]), 'o.zip');
  assert.equal(odd.folder, false);
});

test('W24-P2-11: a name in an old code page with its real name in the Info-ZIP Unicode Path field comes out under the real name', async () => {
  const unicodePath = (main: Buffer, real: string, crcOf = main) => {
    const name = Buffer.from(real);
    const x = Buffer.alloc(9 + name.length);
    x.writeUInt16LE(0x7075, 0); x.writeUInt16LE(5 + name.length, 2); x[4] = 1; x.writeUInt32LE(crc32(crcOf), 5); name.copy(x, 9);
    return x;
  };
  const main = Buffer.from('??.txt');
  const [got] = await readArchive(zip([{ name: '', nameBytes: main, data: Buffer.from('x'), extra: unicodePath(main, '日本.txt') }]), 'u.zip');
  assert.equal(got.parts.join('/'), '日本.txt');
  assert.equal(new TextDecoder().decode(await got.read()), 'x');
  // A field whose sum is not that of the main name (the entry was renamed after) is not used.
  const [stale] = await readArchive(zip([{ name: '', nameBytes: main, data: Buffer.from('x'), extra: unicodePath(main, 'old.txt', Buffer.from('other')) }]), 'u.zip');
  assert.equal(stale.parts.join('/'), '__.txt');
});

test('W24-P2-12: a zip entry listed as empty that holds data is called damaged, not a "zip bomb"', async () => {
  const [empty] = await readArchive(zip([{ name: 'z.txt', data: Buffer.from('hello world'), deflate: true, claims: 0 }]), 'z.zip');
  await assert.rejects(empty.read(), (e: Error) => {
    assert.equal(e.message, '“z.txt” is listed in this .zip as empty, but it holds data. It may be damaged, so it was not opened.');
    return e instanceof ArchiveError;
  });
  // One that unpacks to more than a size it does list says that size, and still names the bomb.
  const [liar] = await readArchive(zip([{ name: 'big.bin', data: Buffer.alloc(1 << 20), deflate: true, claims: 1000 }]), 'b.zip');
  await assert.rejects(liar.read(), /“big\.bin” unpacks to more than the 1000 bytes this \.zip lists for it\. .*"zip bombs"/);
});

test('W24-P2-13: an end record count of 65,535 with no ZIP64 locator is called too many items, not "ZIP64"', async () => {
  const one = [{ name: 'a', data: Buffer.from('1') }];
  await assert.rejects(readArchive(zip(one, { count: 0xffff }), 'c.zip'), (e: Error) => {
    assert.equal(e.message, 'This archive holds more than 20,000 items, which is more than this opener will list.');
    return true;
  });
  await assert.rejects(readArchive(zip(one, { count: 0xffff, zip64Locator: true }), 'c.zip'), /"ZIP64" format/);
});

test('W24-P2-14: counts in the Archive Opener are grouped in thousands, as elsewhere on the desktop', () => {
  assert.equal(counted(20000, 'file'), '20,000 files');
  assert.equal(counted(1, 'file'), '1 file');
  assert.equal(counted(999, 'item'), '999 items');
  assert.equal(counted(1234567, 'file'), '1,234,567 files');
});
