// Saving over a file that was deleted, or moved somewhere else, after it was opened: the person is asked first
// ("Save it here again?"). Yes writes it there new; no saves nothing. The file system itself refuses such a save with
// FileGone instead of quietly making the file again.
// Run: node --test test/p2b-1-savegone.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileChanged, FileGone, FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { saveOver } from '../src/shell/savefile.ts';
import type { Shell } from '../src/shell/types.ts';

const enc = (t: string) => new TextEncoder().encode(t);

async function desk() {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const asked: string[] = [];
  let answer = false;
  const shell = {
    fs,
    dialogs: { confirm: async (q: { title: string; text: string }) => (asked.push(q.text), answer) },
    report: async () => {},
    toast: () => {},
  } as unknown as Shell;
  return { fs, shell, asked, answer: (a: boolean) => void (answer = a) };
}

test('the file system refuses to replace a copy that is no longer there', async () => {
  const d = await desk();
  const opened = await d.fs.writeText('/Documents/a.txt', 'first');
  await d.fs.remove(['/Documents/a.txt']);
  const err = await d.fs.writeText('/Documents/a.txt', 'mine', { replacing: opened.id }).then(() => null, e => e);
  assert.ok(err instanceof FileGone, String(err));
  assert.ok(err instanceof FileChanged, 'callers that read again on a change still do');
  assert.equal(await d.fs.stat('/Documents/a.txt'), null, 'nothing was made');
});

test('Save over a deleted file asks; no saves nothing', async () => {
  const d = await desk();
  const opened = await d.fs.writeText('/Documents/a.txt', 'first');
  await d.fs.remove(['/Documents/a.txt']);
  assert.equal(await saveOver(d.shell, '/Documents/a.txt', enc('mine'), opened.id), null);
  assert.deepEqual(d.asked, ['“a.txt” was deleted or moved somewhere else. Save it here again?']);
  assert.equal(await d.fs.stat('/Documents/a.txt'), null);
});

test('Save over a moved file asks; yes writes it here new', async () => {
  const d = await desk();
  d.answer(true);
  const opened = await d.fs.writeText('/Documents/a.txt', 'first');
  await d.fs.ensureFolder('/Documents/elsewhere');
  await d.fs.move(['/Documents/a.txt'], '/Documents/elsewhere');
  const saved = await saveOver(d.shell, '/Documents/a.txt', enc('mine'), opened.id);
  assert.ok(saved);
  assert.equal(d.asked.length, 1);
  assert.equal(await d.fs.readText('/Documents/a.txt'), 'mine');
  assert.equal(await d.fs.readText('/Documents/elsewhere/a.txt'), 'first', 'the moved copy is left as it was');
});

test('a new file (no copy opened) still saves without asking', async () => {
  const d = await desk();
  assert.ok(await saveOver(d.shell, '/Documents/new.txt', enc('x'), ''));
  assert.deepEqual(d.asked, []);
});
