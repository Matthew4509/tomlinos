// W16-P1-2's siblings in Write, the Spreadsheet and every Save as: a new file whose save answer was lost on the way
// back said "could not save" though the file had landed, so trying again made a second copy ("Report (2).docx").
// writeNew now checks, after an unclear failure, whether the file it was writing is there with the id it gave it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError } from '../src/store/store.ts';
import { writeChosen, writeNew } from '../src/shell/docwindow.ts';

async function rig(mode: 'lost' | 'refused') {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const real = fs.writeFile.bind(fs);
  fs.writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
    if (mode === 'lost') {
      await real(...args);
      throw new StoreError('The desktop\'s server could not be reached, or its answer was lost on the way, so this may not have been saved.');
    }
    throw new StoreError('The desktop\'s server answered with an error (503).', 503);
  }) as typeof fs.writeFile;
  return { fs, shell: { fs } as never };
}

test('W16-P1-2 siblings: a new file whose answer was lost, but which landed, is taken as saved (no second copy on a retry)', async () => {
  const { fs, shell } = await rig('lost');
  const entry = await writeNew(shell, '/Documents/Report.docx', new TextEncoder().encode('words'));
  assert.equal(entry.name, 'Report.docx');
  assert.deepEqual((await fs.list('/Documents')).map(e => e.name), ['Report.docx']);
});

test('W16-P1-2 siblings: Save as to a new name goes the same way', async () => {
  const { shell } = await rig('lost');
  const entry = await writeChosen(shell, { path: '/Documents/Copy.sheet', replace: false }, new TextEncoder().encode('{}'));
  assert.equal(entry?.name, 'Copy.sheet');
});

test('W16-P1-2 siblings: a save that really failed still fails, in its own words', async () => {
  const { fs, shell } = await rig('refused');
  await assert.rejects(writeNew(shell, '/Documents/Report.docx', new Uint8Array([1])), /503/);
  assert.deepEqual(await fs.list('/Documents'), []);
});
