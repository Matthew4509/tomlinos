// Walk W24 (December 2026) of the Archive Opener: the faults found in its reading and its Extract, each failing before
// its fix. The window's own steps are in test/browser-walk-round4.mjs.
// Run: node --test test/walk-w24-archive.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { nameProblem } from '../src/fs/names.ts';
import { ArchiveStopped, readArchive, type ArchiveEntry } from '../src/core/unzip.ts';
import { extractEntries, extractRun } from '../src/apps/archive/extract.ts';
import { extractFolderName } from '../src/apps/archive.ts';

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
}

/** A small zip writer, enough to make the odd entries the walk found. */
function zip(entries: ZipItem[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const raw = e.data ?? Buffer.alloc(0);
    const packed = e.deflate ? deflateRawSync(raw) : raw;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(e.deflate ? 8 : 0, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26);
    locals.push(h, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(e.madeBy ?? 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(e.deflate ? 8 : 0, 10);
    c.writeUInt16LE(e.dosTime ?? 0, 12); c.writeUInt16LE(e.dosDate ?? 0x5821, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE((e.extAttr ?? 0) >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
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
