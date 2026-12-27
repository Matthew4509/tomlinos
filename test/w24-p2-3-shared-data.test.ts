// W24-P2-3: entries of a .zip that point at the same packed data (a 6 KB zip wrote 100 MB) were each unpacked. Now
// the first comes out and every later entry that shares its packed bytes is listed but left out, with why. Ordinary
// zips, two files with the same contents among them, are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { ArchiveError, readArchive } from '../src/core/unzip.ts';

/** A zip whose central entries are `names`, each pointing at the local entry `at[i]` (an index into `files`). */
function zip(files: Array<{ name: string; data: Buffer }>, names: string[], at: number[]): Uint8Array {
  const locals: Buffer[] = [];
  const offsets: number[] = [];
  const info: Array<{ crc: number; packed: number; size: number }> = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const packed = deflateRawSync(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(f.data), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    locals.push(h, name, packed);
    offsets.push(offset);
    info.push({ crc: crc32(f.data), packed: packed.length, size: f.data.length });
    offset += 30 + name.length + packed.length;
  }
  const central: Buffer[] = [];
  names.forEach((n, i) => {
    const name = Buffer.from(n);
    const { crc, packed, size } = info[at[i]];
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0x5821, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offsets[at[i]], 42);
    central.push(c, name);
  });
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

test('W24-P2-3: entries that share one packed file are listed, the first comes out, the rest are left out with why', async () => {
  const names = Array.from({ length: 100 }, (_, i) => `f${i}`);
  const entries = await readArchive(zip([{ name: 'f0', data: Buffer.alloc(1 << 20) }], names, names.map(() => 0)), 'o.zip');
  assert.equal(entries.length, 100, 'every entry is still listed');
  assert.equal((await entries[0].read()).length, 1 << 20);
  for (const e of entries.slice(1)) {
    assert.match(e.leftOut ?? '', /shares/, `${e.parts.join('/')} is not marked: ${e.leftOut}`);
    await assert.rejects(e.read(), (err: unknown) => err instanceof ArchiveError && /f0/.test(err.message));
  }
});

test('W24-P2-3: two files with the same contents, each with its own packed data, both come out', async () => {
  const data = Buffer.from('same words in both\n'.repeat(50));
  const entries = await readArchive(zip([{ name: 'a.txt', data }, { name: 'b.txt', data }], ['a.txt', 'b.txt'], [0, 1]), 'same.zip');
  assert.equal(entries.length, 2);
  for (const e of entries) {
    assert.equal(e.leftOut, undefined);
    assert.equal(Buffer.from(await e.read()).toString(), data.toString());
  }
});

test('W24-P2-3: empty files, each with its own header, are not taken for shared data', async () => {
  const empty = Buffer.alloc(0);
  const entries = await readArchive(zip([{ name: 'a', data: empty }, { name: 'b', data: empty }, { name: 'c', data: empty }], ['a', 'b', 'c'], [0, 1, 2]), 'e.zip');
  for (const e of entries) {
    assert.equal(e.leftOut, undefined);
    assert.equal((await e.read()).length, 0);
  }
});
