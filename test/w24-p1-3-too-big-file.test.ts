// W24-P1-3: one file the server will not take in one save (its 413) stopped the whole extract. Now that file is left
// out and named with its size, and the rest come out. A full store (507) or any other failure still stops the extract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError } from '../src/store/store.ts';
import type { ArchiveEntry } from '../src/core/unzip.ts';
import { extractEntries, extractRun, type ExtractFs } from '../src/apps/archive/extract.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const file = (path: string, text: string): ArchiveEntry => ({ parts: path.split('/'), folder: false, size: text.length, read: async () => enc(text) });
const go = { stopped: () => false, aborted: () => false };

async function limitedFs(status: number, limit = 1000) {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const saves: number[] = [];
  const limited: ExtractFs = {
    mkdir: fs.mkdir.bind(fs),
    ensureFolder: fs.ensureFolder.bind(fs),
    writeFiles: async (folder, files) => {
      saves.push(files.length);
      const bytes = files.reduce((n, f) => n + f.data.length, 0);
      if (bytes > limit) throw new StoreError(status === 413 ? `That save is ${bytes} bytes; this server takes up to ${limit} at once.` : 'Your storage is full.', status);
      return fs.writeFiles(folder, files);
    },
  };
  return { fs, limited, saves };
}

test('W24-P1-3: a file the server will not take in one save is left out and named; the files around it come out', async () => {
  const { fs, limited } = await limitedFs(413);
  const pick = [file('first.txt', 'one'), file('big.bin', 'x'.repeat(5000)), file('after.txt', 'after')];
  const run = extractRun(pick);
  assert.equal(await extractEntries(limited, pick, '/Documents', 'pack', run, go), 'done');
  const names = (await fs.list('/Documents/pack')).map(e => e.name).sort();
  assert.deepEqual(names, ['after.txt', 'first.txt']);
  assert.equal(run.done, 2);
  const note = run.skipped.find(s => s.includes('big.bin'));
  assert.ok(note, 'big.bin is named as left out: ' + JSON.stringify(run.skipped));
  assert.match(note, /too big/);
  assert.match(note, /4\.9 KB|5,000 bytes|5\.0 KB/);
});

test('W24-P1-3: a batch too big as a whole, though each file fits, is saved one file at a time with nothing left out', async () => {
  const { fs, limited } = await limitedFs(413, 1500);
  const pick = [file('a.txt', 'a'.repeat(900)), file('b.txt', 'b'.repeat(900)), file('c.txt', 'c'.repeat(900))];
  const run = extractRun(pick);
  assert.equal(await extractEntries(limited, pick, '/Documents', 'pack', run, go), 'done');
  assert.deepEqual((await fs.list('/Documents/pack')).map(e => e.name).sort(), ['a.txt', 'b.txt', 'c.txt']);
  assert.equal(run.done, 3);
  assert.deepEqual(run.skipped, []);
});

test('W24-P1-3: a full store (507) still stops the extract, so it does not go on into a full store', async () => {
  const { limited, saves } = await limitedFs(507);
  const pick = [file('first.txt', 'one'), file('big.bin', 'x'.repeat(5000)), file('after.txt', 'after')];
  const run = extractRun(pick);
  await assert.rejects(extractEntries(limited, pick, '/Documents', 'pack', run, go), (e: unknown) => e instanceof StoreError && e.status === 507);
  assert.equal(saves.length, 1, 'no save was tried after the store said it was full');
  assert.equal(run.done, 0);
});
