// Archive Opener and the zip writer: a crafted .gz reads in one pass and can be stopped; a name, item count or size a
// plain .zip cannot hold is refused in plain words; a .tar keeps its dates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, deflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { zipStore, zipDeflate, ZipLimitError } from '../src/core/zip.ts';
import { readZip, readArchive, readTar, inflateRaw, ArchiveError, ArchiveStopped } from '../src/core/unzip.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** A ustar header + data for one file. */
function tarEntry(name: string, data: Uint8Array, mtimeSec = 1_600_000_000, type = 48): Uint8Array {
  const head = new Uint8Array(512);
  const put = (s: string, at: number) => head.set(enc(s), at);
  put(name, 0);
  put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
  put(data.length.toString(8).padStart(11, '0') + '\0', 124);
  put(mtimeSec.toString(8).padStart(11, '0') + '\0', 136);
  put('        ', 148);
  head[156] = type;
  put('ustar\0', 257); put('00', 263);
  let sum = 0;
  for (const b of head) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const out = new Uint8Array(512 + Math.ceil(data.length / 512) * 512);
  out.set(head);
  out.set(data, 512);
  return out;
}
const magic = (n: number) => { const b = new Uint8Array(n * 3); for (let i = 0; i < n; i++) b.set([0x1f, 0x8b, 0x08], i * 3); return b; };

// ---- MED4-P0-1, SHL4-P2-3 ------------------------------------------------------------------------------------------

const deep = Array.from({ length: 300 }, (_, i) => String(i).padStart(3, '0') + 'x'.repeat(227)).join('/') + '/end.txt';

test('MED4-P0-1: a zip entry name over 65,535 bytes is refused in plain words (never written with a wrapped length)', async () => {
  assert.ok(enc(deep).length > 65535);
  const words = /^A name inside is too long for a \.zip file \(over 65,535 bytes\): 000x+…$/;
  assert.throws(() => zipStore([{ name: deep, data: enc('hello'), modified: Date.now() }]), (e: Error) => e instanceof ZipLimitError && e instanceof RangeError && words.test(e.message));
  await assert.rejects(zipDeflate([{ name: deep, data: enc('hello'), modified: Date.now() }]), (e: Error) => e instanceof ZipLimitError && words.test(e.message));
  // A folder entry ("name/") too, and a name of exactly 65,535 bytes still fits and reads back whole.
  assert.throws(() => zipStore([{ name: deep.slice(0, 65535) + '/', modified: 0 }]), ZipLimitError);
  const longest = ('p'.repeat(199) + '/').repeat(327) + 'n'.repeat(131) + '.txt';
  assert.equal(enc(longest).length, 65535);
  const [back] = readZip(zipStore([{ name: longest, data: enc('x'), modified: Date.now() }]));
  assert.equal(back.parts.join('/'), longest);
});

test('SHL4-P2-3: a download zip whose path is longer than a zip name can hold is refused, not written with a wrong name length', () => {
  const tooDeep = Array.from({ length: 300 }, () => 'd'.repeat(240)).join('/') + '/f.txt';
  assert.throws(() => zipStore([{ name: tooDeep, data: new Uint8Array([1]), modified: Date.now() }]), ZipLimitError);
});

test('zip writer: more items than a plain .zip holds are refused in plain words; 65,534 still fit', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, modified: 0 }));
  assert.throws(() => zipStore(many(65535)), (e: Error) => e instanceof ZipLimitError && /too many items for one \.zip file/.test(e.message));
  const zip = zipStore(many(65534));
  assert.equal(new DataView(zip.buffer).getUint16(zip.length - 22 + 10, true), 65534);
});

test('transfer.ts refuses a too-long name before reading the rest, and shows the zip words (not "something unexpected")', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/shell/transfer.ts', import.meta.url), 'utf8');
  assert.match(src, /checkZipName\(/);
  assert.match(src, /error instanceof ZipLimitError\) await this\.shell\.dialogs\.alert\('Could not download', error\.message\)/);
});

// ---- MED4-P0-2 -----------------------------------------------------------------------------------------------------

test('MED4-P0-2: a crafted .gz full of gzip-header bytes opens quickly (no retry from the start at each look-alike member)', async () => {
  const time = async (n: number) => {
    const inner = magic(n);
    const gz = new Uint8Array(gzipSync(inner, { level: 0 }));
    const t0 = performance.now();
    const [e] = await readArchive(gz, 'x.gz');
    assert.deepEqual(await e.read(), inner);
    return performance.now() - t0;
  };
  await time(2000);
  const ms = await time(8000);
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
  // A few MB of the same: still quick.
  assert.ok((await time(1_000_000)) < 3000);
});

test('MED4-P0-2: several members are read one after another, each where the last ended; the look-alike bytes inside do not split them', async () => {
  const a = magic(5000), b = enc('second part'), c = new Uint8Array(randomBytes(70000));
  const gz = cat([gzipSync(a, { level: 0 }), gzipSync(b), gzipSync(c, { level: 1 }), new Uint8Array(512)]);
  const t0 = performance.now();
  const [e] = await readArchive(gz, 'parts.bin.gz');
  assert.ok(performance.now() - t0 < 1000);
  assert.deepEqual(await e.read(), cat([a, b, c]));
  // Thousands of tiny members (bgzip-like) stay linear.
  const many = cat(Array.from({ length: 20000 }, (_, i) => gzipSync(enc(`line ${i}\n`))));
  const t1 = performance.now();
  const [m] = await readArchive(many, 'lines.gz');
  assert.ok(performance.now() - t1 < 3000, `20,000 members took ${Math.round(performance.now() - t1)} ms`);
  assert.equal(dec(await m.read()).split('\n')[19999], 'line 19999');
});

// (Junk after a whole member is given with a word since W24-P2-6: see w24-p2-6-p2-7-archive-end.test.ts.)
test('MED4-P0-2: a damaged multi-member .gz (bad checksum, cut short) is refused in plain words', async () => {
  const one = gzipSync(enc('part one')), two = gzipSync(enc('part two'));
  const badSum = cat([one, two]);
  badSum[one.length - 8] ^= 1;
  for (const bytes of [badSum, cat([one, two.subarray(0, two.length - 3)])]) {
    await assert.rejects(readArchive(bytes, 'x.gz'), (e: Error) => e instanceof ArchiveError && /damaged/.test(e.message));
  }
});

test('MED4-P0-2: the size cap still holds on the one-pass reader (a bomb in the second member)', async () => {
  const bomb = gzipSync(new Uint8Array(510 * 1024 * 1024), { level: 9 });
  await assert.rejects(readArchive(cat([gzipSync(enc('a')), bomb]), 'x.gz'), (e: Error) => e instanceof ArchiveError && /zip bombs/.test(e.message));
});

test('MED4-P0-2: tar.gz and .tgz made of several members read the same way', async () => {
  const tar = cat([tarEntry('a.txt', enc('alpha')), tarEntry('b.txt', enc('bravo')), new Uint8Array(1024)]);
  const gz = cat([gzipSync(tar.subarray(0, 700)), gzipSync(tar.subarray(700))]);
  for (const name of ['x.tar.gz', 'x.tgz']) {
    const entries = await readArchive(gz, name);
    assert.deepEqual(entries.map(e => e.parts.join('/')), ['a.txt', 'b.txt']);
    assert.equal(dec(await entries[1].read()), 'bravo');
  }
});

test('MED4-P0-2: Stop really stops a slow read (the signal is checked between chunks)', async () => {
  const big = cat([gzipSync(new Uint8Array(300 * 1024 * 1024), { level: 9 }), gzipSync(enc('end'))]);
  const stop = new AbortController();
  const t0 = performance.now();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(readArchive(big, 'big.gz', stop.signal), ArchiveStopped);
  assert.ok(performance.now() - t0 < 1500, `stopped after ${Math.round(performance.now() - t0)} ms`);
  // Already stopped: nothing is unpacked at all.
  await assert.rejects(readArchive(gzipSync(enc('x')), 'x.gz', AbortSignal.abort()), ArchiveStopped);
});

test('the one-pass unpacker matches zlib on stored, fixed and dynamic blocks, and says where the stream ends', async () => {
  const samples = [
    new Uint8Array(0), enc('a'), new Uint8Array(randomBytes(200000)), enc('abcabcabc'.repeat(50000)),
    enc(Array.from({ length: 30000 }, (_, i) => `word${i % 977} `).join('')), new Uint8Array(100000),
  ];
  for (const data of samples) {
    for (const level of [0, 1, 6, 9]) {
      const packed = deflateRawSync(data, { level });
      const tail = enc('TAIL');
      const { out, end } = await inflateRaw(cat([packed, tail]), 0, 1 << 30);
      assert.deepEqual(out, data, `level ${level}, ${data.length} bytes`);
      assert.equal(end, packed.length);
    }
  }
  await assert.rejects(inflateRaw(new Uint8Array([0xff, 0xff, 0xff]), 0, 1000), ArchiveError);
});

// ---- MED4-P1-1 -----------------------------------------------------------------------------------------------------

test('MED4-P1-1: a .tar keeps each file\'s date (mtime), and a long-header mtime wins', () => {
  const pax = enc('30 mtime=1700000000.5\n');
  const tar = cat([
    tarEntry('a.txt', enc('hi'), 1_600_000_000),
    tarEntry('docs/', new Uint8Array(0), 1_500_000_000, 53),
    tarEntry('pax', pax, 0, 120), tarEntry('b.txt', enc('b'), 1_600_000_000),
    new Uint8Array(1024),
  ]);
  const [a, docs, b] = readTar(tar);
  assert.equal(a.modified, 1_600_000_000_000);
  assert.equal(docs.modified, 1_500_000_000_000);
  assert.equal(b.modified, 1_700_000_000_500);
});
