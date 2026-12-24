// What a .tar holds besides files and folders (src/core/unzip.ts, readTar). Before, links, sparse files, devices and
// pipes were dropped without a word, so Extract all said "Extracted 3 files" as if that were everything. Now a hard
// link (the second and later names of one file, as GNU tar stores them) is a copy of the earlier file it names, and
// everything else stays out but is listed, with its reason, so Extract names it under "Left out". A link is never
// made or followed, so nothing outside the folder can be reached.
// Run: node --test test/tar-links.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveError, readTar } from '../src/core/unzip.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0) + 1024);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** A ustar header (with a link target when given) and its data. */
function entry(name: string, type: string, data = new Uint8Array(), link = ''): Uint8Array {
  const head = new Uint8Array(512);
  const put = (s: string, at: number) => head.set(enc(s), at);
  put(name, 0);
  put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
  put(data.length.toString(8).padStart(11, '0') + '\0', 124);
  put((1_600_000_000).toString(8).padStart(11, '0') + '\0', 136);
  put('        ', 148);
  head[156] = type.charCodeAt(0);
  put(link, 157);
  put('ustar\0', 257); put('00', 263);
  let sum = 0;
  for (const b of head) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const out = new Uint8Array(512 + Math.ceil(data.length / 512) * 512);
  out.set(head);
  out.set(data, 512);
  return out;
}

test('a hard link is a copy of the earlier file it names; links, sparse files, devices and pipes are listed as left out, with why', async () => {
  const longTarget = `deep/${'n'.repeat(120)}.txt`;
  const tar = cat([
    entry('docs/report.txt', '0', enc('the report')),
    entry('docs/report-copy.txt', '1', new Uint8Array(), 'docs/report.txt'),
    entry('lost.txt', '1', new Uint8Array(), 'not/here.txt'),
    entry('shortcut', '2', new Uint8Array(), '../../etc/passwd'),
    entry('disk.img', 'S', enc('sparse map')),
    entry('tty0', '3'),
    entry('queue', '6'),
    entry('././@LongLink', 'L', enc(longTarget + '\0')),
    entry(longTarget.slice(0, 99), '0', enc('long one')),
    entry('././@LongLink', 'K', enc(longTarget + '\0')),
    entry('long-copy.txt', '1', new Uint8Array(), longTarget.slice(0, 99)),
  ]);
  const entries = readTar(tar);
  assert.deepEqual(entries.map(e => [e.parts.join('/'), e.leftOut ?? '']), [
    ['docs/report.txt', ''],
    ['docs/report-copy.txt', ''],
    ['lost.txt', '“lost.txt” is a hard link to “not/here.txt”, which this archive does not hold before it.'],
    ['shortcut', '“shortcut” is a link to another place (“../../etc/passwd”). Links are not made, so nothing outside the folder can be reached.'],
    ['disk.img', '“disk.img” is a sparse file, which this opener does not unpack.'],
    ['tty0', '“tty0” is a device or a pipe, not a file.'],
    ['queue', '“queue” is a device or a pipe, not a file.'],
    [longTarget, ''],
    ['long-copy.txt', ''],
  ]);
  assert.equal(dec(await entries[1].read()), 'the report', 'the hard link holds the file it names');
  assert.equal(entries[1].size, 10);
  assert.equal(dec(await entries[8].read()), 'long one', 'a hard link named by a GNU long link name');
  for (const e of entries.filter(x => x.leftOut)) {
    assert.equal(e.folder, false);
    assert.equal(e.size, 0);
    await assert.rejects(e.read(), (err: Error) => err instanceof ArchiveError && err.message === e.leftOut);
  }
});

test('a hard link counts toward the 500 MB an archive may unpack to, as the copy it makes does', () => {
  const big = new Uint8Array(300 * 1024 * 1024);
  const tar = cat([entry('a.bin', '0', big), entry('b.bin', '1', new Uint8Array(), 'a.bin')]);
  assert.throws(() => readTar(tar), /more than 500 MB/);
});

test('GNU\'s folder entry ("D") is a folder, and a tape label ("V") is not an item', () => {
  const entries = readTar(cat([entry('box/', 'D', enc('Ya.txt\0\0')), entry('box/a.txt', '0', enc('a')), entry('BACKUP 2001', 'V')]));
  assert.deepEqual(entries.map(e => [e.parts.join('/'), e.folder, e.leftOut ?? '']), [['box', true, ''], ['box/a.txt', false, '']]);
});
