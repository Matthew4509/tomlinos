// Upload naming and the zip writer. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, zipStore } from '../src/core/zip.ts';
import { planUpload } from '../src/shell/transfer.ts';
import { checkZip } from './zip-check.ts';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

// Checked by test/zip-check.ts, a reader written from the zip format alone (it once needed Python, which a PC may not have).
test('a zip we write is a valid zip with the right files, folders and bytes', () => {
  const enc = new TextEncoder();
  const zip = checkZip(zipStore([
    { name: 'Trip/', modified: Date.now() },
    { name: 'Trip/é notes.txt', data: enc.encode('hello ünïcode'), modified: Date.now() },
    { name: 'Trip/empty.bin', data: new Uint8Array(0), modified: Date.now() },
  ]));
  assert.deepEqual([...zip.names].sort(), ['Trip/', 'Trip/empty.bin', 'Trip/é notes.txt']);
  assert.equal(new TextDecoder().decode(zip.read('Trip/é notes.txt')), 'hello ünïcode');
  assert.equal(zip.read('Trip/empty.bin').length, 0);
});

test('the zip checker finds a broken zip (so the test above can fail)', () => {
  const good = zipStore([{ name: 'a.txt', data: new TextEncoder().encode('hello'), modified: Date.now() }]);
  const flipped = good.slice();
  flipped[Buffer.from(good).indexOf('hello')] ^= 1; // the h of hello, stored as it is
  assert.throws(() => checkZip(flipped), /CRC-32/);
  assert.throws(() => checkZip(good.subarray(0, good.length - 1)), /end-of-archive/);
});

test('upload plan: taken names get a number, bad characters are cleaned, folders are created parents first', () => {
  const plan = planUpload(['photo.jpg', 'Trip'], [
    { kind: 'file', parts: ['photo.jpg'] },
    { kind: 'file', parts: ['PHOTO.jpg'] },
    { kind: 'dir', parts: ['Trip'] },
    { kind: 'file', parts: ['Trip', 'day1', 'a:b.txt'] },
    { kind: 'file', parts: ['Trip', 'day1', 'a_b.txt'] },
  ]);
  assert.deepEqual(plan.files.map(f => f.parts), [
    ['photo (2).jpg'],
    ['PHOTO (3).jpg'],
    ['Trip (2)', 'day1', 'a_b.txt'],
    ['Trip (2)', 'day1', 'a_b (2).txt'],
  ]);
  assert.deepEqual(plan.dirs, [['Trip (2)'], ['Trip (2)', 'day1']]);
});

test('upload plan: a name that cleans to nothing still gets a usable name', () => {
  const plan = planUpload([], [{ kind: 'file', parts: ['..', '...'] }]);
  assert.deepEqual(plan.files[0].parts, ['Untitled', 'Untitled']);
});

test('upload plan: ten thousand files into a folder that holds their names already are planned at once', () => {
  const names = Array.from({ length: 10000 }, (_, i) => `photo ${i}.jpg`);
  const started = performance.now();
  const plan = planUpload(names, names.map(name => ({ kind: 'file' as const, parts: [name] })));
  const took = performance.now() - started;
  assert.equal(plan.files.length, 10000);
  assert.equal(plan.files[0].parts[0], 'photo 0 (2).jpg');
  assert.equal(new Set(plan.files.map(f => f.parts[0])).size, 10000);
  // The name set of the folder is made once, not again for every file (which took many seconds).
  assert.ok(took < 2000, `took ${Math.round(took)} ms`);
});

test('T-core-10: the download zip (a Blob of the parts) holds the same bytes as the zip written into one array', async () => {
  const { zipBlob } = await import('../src/core/zip.ts');
  const enc = new TextEncoder();
  const entries = [
    { name: 'Trip/', modified: Date.UTC(2024, 0, 2) },
    { name: 'Trip/notes.txt', data: enc.encode('hello'), modified: Date.UTC(2024, 0, 2) },
  ];
  const blob = zipBlob(entries);
  assert.equal(blob.type, 'application/octet-stream');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), zipStore(entries));
});
