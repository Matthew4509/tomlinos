// Archive Opener's Extract run in node on a memory file system (src/apps/archive/extract.ts): names that come to the
// same one in a folder get " (2)" and are said, nothing is written over, a file and a folder of one name both come
// out, folders nested too deep and locked or damaged files are left out and named, and Stop keeps what was written.
// The window around it (folder picker, progress, Stop button) is walked in browser-audit-archive.mjs.
// Run: node --test test/archive-extract.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { ArchiveError, type ArchiveEntry } from '../src/core/unzip.ts';
import { BATCH_FILES, MAX_DEPTH, extractEntries, extractRun } from '../src/apps/archive/extract.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const file = (path: string, text: string, extra: Partial<ArchiveEntry> = {}): ArchiveEntry => ({ parts: path.split('/'), folder: false, size: text.length, read: async () => enc(text), ...extra });
const folder = (path: string): ArchiveEntry => ({ parts: path.split('/'), folder: true, size: 0, read: async () => new Uint8Array() });
const go = { stopped: () => false, aborted: () => false };

async function fresh() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  return fs;
}

test('two names that come to one in a folder both come out, the second as " (2)", and it is said', async () => {
  const fs = await fresh();
  const pick = [file('a.txt', 'small a'), file('A.TXT', 'big A'), file('x', 'a file x'), folder('x'), file('x/in.txt', 'inside')];
  const run = extractRun(pick);
  assert.equal(await extractEntries(fs, pick, '/Documents', 'pack', run, go), 'done');
  assert.equal(run.target, 'pack');
  const names = (await fs.list('/Documents/pack')).map(e => e.name).sort();
  assert.deepEqual(names, ['A (2).TXT', 'a.txt', 'x', 'x (2)']);
  assert.equal(dec(await fs.readFile('/Documents/pack/a.txt')), 'small a');
  assert.equal(dec(await fs.readFile('/Documents/pack/A (2).TXT')), 'big A');
  assert.equal(dec(await fs.readFile('/Documents/pack/x (2)/in.txt')), 'inside');
  assert.equal(run.done, 4);
  assert.deepEqual(run.renamed, ['“A.TXT” came out as “A (2).TXT”', 'the folder “x/” came out as “x (2)”']);
});

test('too deep, locked and damaged entries are left out and named; the rest come out', async () => {
  const fs = await fresh();
  // In one folder more than MAX_DEPTH (a file in exactly MAX_DEPTH folders comes out: W24-P2-1).
  const deep = Array.from({ length: MAX_DEPTH + 1 }, (_, i) => `d${i}`).join('/') + '/far.txt';
  const pick = [
    file(deep, 'too far down'),
    file('locked.txt', 'secret', { locked: true }),
    file('broken.txt', '', { read: async () => { throw new ArchiveError('“broken.txt” is damaged.'); } }),
    file('fine.txt', 'fine'),
  ];
  const run = extractRun(pick);
  await extractEntries(fs, pick, '/Documents', 'pack', run, go);
  assert.equal(run.deep, 1);
  assert.deepEqual(run.skipped, ['“locked.txt” is locked with a password', '“broken.txt” is damaged.']);
  assert.deepEqual((await fs.list('/Documents/pack')).map(e => e.name), ['fine.txt']);
  assert.equal(run.done, 1);
});

test('every file comes out over several batches, and Stop keeps what was written', async () => {
  const fs = await fresh();
  const pick = Array.from({ length: BATCH_FILES + 20 }, (_, i) => file(`f${i}.txt`, String(i)));
  const first = extractRun(pick);
  await extractEntries(fs, pick, '/Documents', 'pack', first, go);
  assert.equal(first.done, BATCH_FILES + 20, 'every file, over more than one batch');
  let reached = 0;
  const second = extractRun(pick);
  // Stop is pressed as the file after the first full batch is reached: that file is not saved (W24-P1-4), the batch is.
  const how = await extractEntries(fs, pick, '/Documents', 'pack (2)', second, { stopped: () => reached > BATCH_FILES, aborted: () => false, reaching: n => (reached = n) });
  assert.equal(how, 'stopped');
  assert.equal(second.done, BATCH_FILES, 'the full batch written before Stop was seen');
  assert.equal((await fs.list(second.root)).length, BATCH_FILES);
  assert.equal(await extractEntries(fs, pick, '/Documents', 'pack (3)', extractRun(pick), { stopped: () => false, aborted: () => true }), 'aborted');
  await assert.rejects(extractEntries(fs, pick, '/Documents', 'pack', extractRun(pick), go), /already a folder/, 'never into a folder already there');
});
