// Pasting thousands of copied items was made quick (C70); moving them, and extracting an archive of thousands of files
// into one folder, were as slow: every item went through the whole folder's names again. Measured here before the
// change: moving 4,000 items took 6.4 s (16.9 s when every name was taken and "Keep both" was chosen); naming the 20,000
// files of one archive folder took 56 s. After: 0.07 s, 0.11 s and 0.16 s.
// Run: node --test test/p3-g3-j-names.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { extractEntries, extractRun } from '../src/apps/archive/extract.ts';
import type { ArchiveEntry } from '../src/core/unzip.ts';

async function twoFolders(n: number) {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/A');
  await fs.ensureFolder('/B');
  const files = Array.from({ length: n }, (_, i) => ({ name: `photo ${i}.jpg`, data: new Uint8Array([i % 256]) }));
  await fs.writeFiles('/A', files);
  return { fs, paths: files.map(f => `/A/${f.name}`) };
}

test('C70: moving 4,000 items picked one by one is quick, and every one arrives', async () => {
  const { fs, paths } = await twoFolders(4000);
  const t = performance.now();
  const moved = await fs.move(paths, '/B');
  const ms = performance.now() - t;
  assert.ok(ms < 3000, `the move took ${Math.round(ms)} ms`);
  assert.equal(moved.length, 4000);
  assert.deepEqual(await fs.list('/A'), []);
  assert.equal((await fs.list('/B')).length, 4000);
  assert.equal((await fs.readFile('/B/photo 300.jpg'))[0], 300 % 256);
});

test('C70: moving 4,000 items onto names all taken, keeping both, is quick and gives the usual names', async () => {
  const { fs, paths } = await twoFolders(4000);
  await fs.writeFiles('/B', Array.from({ length: 4000 }, (_, i) => ({ name: `PHOTO ${i}.jpg`, data: new Uint8Array([0]) })));
  await assert.rejects(fs.move(paths.slice(0, 2), '/B'), /already has something called "PHOTO 0\.jpg"\. Nothing was moved\./);
  assert.equal((await fs.list('/A')).length, 4000, 'a refused move moved nothing');
  const t = performance.now();
  const moved = await fs.move(paths, '/B', { keepBoth: true });
  const ms = performance.now() - t;
  assert.ok(ms < 3000, `the move took ${Math.round(ms)} ms`);
  assert.equal(moved[0].name, 'photo 0 (2).jpg');
  assert.equal(moved[3999].name, 'photo 3999 (2).jpg');
  assert.equal((await fs.list('/B')).length, 8000);
  assert.deepEqual(await fs.list('/A'), []);
});

test('C70: the same item named twice, an item already there, and two folders left: as before', async () => {
  const fs = new FileSystem(new MemoryStore());
  for (const f of ['/A', '/C', '/B']) await fs.ensureFolder(f);
  await fs.writeText('/A/one.txt', '1');
  await fs.writeText('/C/two.txt', '2');
  await fs.writeText('/B/here.txt', 'h');
  const moved = await fs.move(['/A/one.txt', '/A/ONE.TXT', '/C/two.txt', '/B/here.txt'], '/B');
  assert.deepEqual(moved.map(e => e.name), ['one.txt', 'two.txt']);
  assert.deepEqual((await fs.list('/B')).map(e => e.name).sort(), ['here.txt', 'one.txt', 'two.txt']);
  assert.deepEqual(await fs.list('/A'), []);
  assert.deepEqual(await fs.list('/C'), []);
  await fs.ensureFolder('/B/inner');
  await assert.rejects(fs.move(['/B'], '/B/inner'), /cannot be moved into itself/);
});

test('C70: an archive folder of 20,000 files is named quickly, and names that come to the same one still get (2)', async () => {
  const pick: ArchiveEntry[] = Array.from({ length: 20_000 }, (_, i) => ({ parts: [i === 19_999 ? 'FILE 0.TXT' : `file ${i}.txt`], folder: false, size: 1, read: async () => new Uint8Array([1]) }));
  const written: string[] = [];
  const fs = {
    mkdir: async (p: string) => ({ name: p.split('/').pop()! }),
    ensureFolder: async () => undefined,
    writeFiles: async (_folder: string, files: Array<{ name: string }>) => void written.push(...files.map(f => f.name)),
  };
  const run = extractRun(pick);
  const t = performance.now();
  assert.equal(await extractEntries(fs, pick, '/Documents', 'pack', run, { stopped: () => false, aborted: () => false }), 'done');
  const ms = performance.now() - t;
  assert.ok(ms < 5000, `naming took ${Math.round(ms)} ms`);
  assert.equal(written.length, 20_000);
  assert.equal(written[19_999], 'FILE 0 (2).TXT');
  assert.deepEqual(run.renamed, ['“FILE 0.TXT” came out as “FILE 0 (2).TXT”']);
});
