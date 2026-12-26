// W24-P2-6 and W24-P2-7 (Archive walk): an archive damaged only at its end gives what is whole and names what is not.
// A .gz with other bytes after it unpacks when its own check adds up, with a word; a .tar cut short in its last file
// lists the whole files before it, and the cut one is named and never unpacked in part.
// Run: node --test test/w24-p2-6-p2-7-archive-end.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readArchive, ArchiveError } from '../src/core/unzip.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function tarEntry(name: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(512);
  const put = (s: string, at: number) => head.set(enc(s), at);
  put(name, 0);
  put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
  put(data.length.toString(8).padStart(11, '0') + '\0', 124);
  put((1_600_000_000).toString(8).padStart(11, '0') + '\0', 136);
  put('        ', 148);
  head[156] = 48;
  put('ustar\0', 257); put('00', 263);
  let sum = 0;
  for (const b of head) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const out = new Uint8Array(512 + Math.ceil(data.length / 512) * 512);
  out.set(head);
  out.set(data, 512);
  return out;
}

test('W24-P2-6: a .gz with junk after its end unpacks, with a word that the extra bytes were left out', async () => {
  const notes: string[] = [];
  const [only] = await readArchive(cat([gzipSync(enc('hello world')), enc('junkjunk!')]), 'notes.txt.gz', undefined, notes);
  assert.equal(dec(await only.read()), 'hello world');
  assert.deepEqual(notes, ['This .gz has 9 extra bytes after its end, which were left out. What it holds is whole: its own check adds up.']);
  // Zero padding at the end (tape tools) is no news: nothing said.
  const quiet: string[] = [];
  await readArchive(cat([gzipSync(enc('a')), new Uint8Array(512)]), 'a.gz', undefined, quiet);
  assert.deepEqual(quiet, []);
});

test('W24-P2-6: a .tar.gz with junk after it lists its files, with the same word', async () => {
  const tar = cat([tarEntry('a.txt', enc('alpha')), new Uint8Array(1024)]);
  const notes: string[] = [];
  const entries = await readArchive(cat([gzipSync(tar), enc('\n\nsignature')]), 'x.tgz', undefined, notes);
  assert.deepEqual(entries.map(e => e.parts.join('/')), ['a.txt']);
  assert.match(notes[0], /^This \.gz has 11 extra bytes after its end/);
});

test('W24-P2-6: a .gz whose own check fails is still refused, junk or not', async () => {
  const bad = gzipSync(enc('hello world'));
  bad[bad.length - 8] ^= 1;
  await assert.rejects(readArchive(cat([bad, enc('junk')]), 'x.gz'), (e: Error) => e instanceof ArchiveError && /damaged/.test(e.message));
  await assert.rejects(readArchive(bad, 'x.gz'), ArchiveError);
});

test('W24-P2-7: a .tar cut short in its last file lists the whole files and names the cut one, which does not unpack', async () => {
  const whole = cat([tarEntry('docs/a.txt', enc('alpha')), tarEntry('b.txt', enc('bravo'))]);
  const last = tarEntry('big.bin', new Uint8Array(4000).fill(7));
  const cut = cat([whole, last.subarray(0, 512 + 1500)]);
  const notes: string[] = [];
  const entries = await readArchive(cut, 'x.tar', undefined, notes);
  assert.deepEqual(entries.map(e => e.parts.join('/')), ['docs/a.txt', 'b.txt', 'big.bin']);
  assert.equal(dec(await entries[0].read()), 'alpha');
  assert.equal(dec(await entries[1].read()), 'bravo');
  const big = entries[2];
  assert.equal(big.damaged, true);
  assert.match(big.leftOut ?? '', /^“big\.bin” is cut short in this \.tar: only 1\.5 KB of its 3\.9 KB are there, so it was not unpacked\.$/);
  await assert.rejects(big.read(), (e: Error) => e instanceof ArchiveError && e.message === big.leftOut);
  assert.deepEqual(notes, ['This .tar is cut short: “big.bin” is not whole and cannot be unpacked. The files before it are whole.']);
});

test('W24-P2-7: a .tar cut inside a header after whole files says its end is missing; one cut in its only file still lists it', async () => {
  const whole = tarEntry('a.txt', enc('alpha'));
  const notes: string[] = [];
  const entries = await readArchive(cat([whole, tarEntry('b.txt', enc('bravo')).subarray(0, 300)]), 'x.tar', undefined, notes);
  assert.deepEqual(entries.map(e => e.parts.join('/')), ['a.txt']);
  assert.deepEqual(notes, ['This .tar is cut short: its end is missing. The files listed are whole.']);
  // The ordinary end (two zero blocks), or none at all after a whole file, is no news.
  const quiet: string[] = [];
  await readArchive(whole, 'x.tar', undefined, quiet);
  await readArchive(cat([whole, new Uint8Array(1024)]), 'x.tar', undefined, quiet);
  assert.deepEqual(quiet, []);
  const alone: string[] = [];
  const [one] = await readArchive(tarEntry('only.txt', enc('x'.repeat(900))).subarray(0, 700), 'x.tar', undefined, alone);
  assert.equal(one.damaged, true);
  assert.deepEqual(alone, ['This .tar is cut short: “only.txt” is not whole and cannot be unpacked.']);
});
