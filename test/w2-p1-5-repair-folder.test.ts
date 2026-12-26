// W2-P1-5 (memo E1): a damaged folder record left File Explorer showing a long id and "the store needs repairing", with
// no way out. Explorer now offers "Repair this folder" (src/shell/foldview.ts), which mends the first damaged folder on
// the way (FileSystem.repairPath, over mendFolder): every item that can still be read is back, the damaged list is kept
// as a file beside it, and the words say what may be left out.
// Run: node --test test/w2-p1-5-repair-folder.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileSystem, FolderDamaged } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const utf8 = new TextEncoder();
const text = new TextDecoder();

async function cutDocuments() {
  const mem = new MemoryStore();
  const fs = new FileSystem(mem);
  for (const n of ['a', 'b', 'c']) await fs.writeText(`/Documents/${n}.txt`, `text of ${n}`);
  await fs.mkdir('/Documents/Letters');
  await fs.writeText('/Documents/Letters/one.txt', 'one');
  const entry = (await fs.stat('/Documents'))!;
  const record = (await mem.get(entry.id))!;
  const whole = text.decode(record.data);
  // Cut in half, as a cut-off save or a disk fault would leave it.
  await mem.commit([{ op: 'put', key: entry.id, expect: record.version, data: utf8.encode(whole.slice(0, Math.floor(whole.length / 2))) }]);
  fs.forgetAll();
  return { fs };
}

test('W2-P1-5: Repair on a folder cut in half puts back what can be read, keeps a damaged copy, and New folder works', async () => {
  const { fs } = await cutDocuments();
  await assert.rejects(fs.list('/Documents'), FolderDamaged);
  const mended = await fs.repairPath('/Documents');
  assert.ok(mended, 'something was mended');
  assert.equal(mended.path, '/Documents');
  assert.ok(mended.entries.length >= 1, 'the entries that can be read are back');
  const listed = await fs.list('/Documents');
  assert.equal(listed.length, mended.entries.length);
  const root = await fs.list('/');
  assert.ok(root.some(e => /^Documents\.damaged-/.test(e.name) || /damaged/i.test(e.name)), `a damaged copy is kept beside it: ${root.map(e => e.name)}`);
  assert.equal(mended.keptAs.startsWith('/'), true);
  await fs.mkdir('/Documents/New folder');
  assert.ok((await fs.list('/Documents')).some(e => e.name === 'New folder'));
});

test('W2-P1-5: from a folder below a damaged one, Repair mends the damaged one on the way', async () => {
  const { fs } = await cutDocuments();
  await assert.rejects(fs.list('/Documents/Letters'), FolderDamaged);
  const mended = await fs.repairPath('/Documents/Letters');
  assert.equal(mended?.path, '/Documents');
});

test('W2-P1-5: a folder that is not damaged needs no repair', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.mkdir('/Documents/x');
  assert.equal(await fs.repairPath('/Documents/x'), null);
});

test('W2-P1-5: the message no longer shows the record id; Explorer offers the button with words on what may be left out', () => {
  assert.doesNotMatch(new FolderDamaged('abc123').message, /abc123/);
  const view = readFileSync(join(import.meta.dirname, '..', 'src', 'shell', 'foldview.ts'), 'utf8');
  assert.match(view, /'Repair this folder'/);
  assert.match(view, /may be left out/);
  assert.match(view, /shell\.fs\.repairPath\(o\.path\(\)\)/);
});
