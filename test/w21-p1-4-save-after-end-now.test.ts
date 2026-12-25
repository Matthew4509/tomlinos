// W21-P1-4: a save that fails after its window was ended (End task, then End now in the Task Manager) says the changes
// were not saved and are gone, instead of "Could not save ... Try again" for a window that is not there any more.
// Run: node --test test/w21-p1-4-save-after-end-now.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { createDocWindow } from '../src/shell/docwindow.ts';

async function rig() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const first = await fs.writeText('/Documents/notes.txt', 'old words');
  const said: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(r => (release = r));
  const realWrite = fs.writeFile.bind(fs);
  fs.writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
    await held;
    if (args[0] === '/Documents/notes.txt') throw new Error('The desktop server is busy (503).');
    return realWrite(...args);
  }) as typeof fs.writeFile;
  const shell = {
    fs,
    toast: (t: string) => void said.push('toast: ' + t),
    report: async (title: string, error: unknown) => void said.push(`report: ${title}: ${String(error)}`),
    dialogs: { alert: async (title: string, text: string, more?: string) => void said.push(`alert: ${title}: ${text} ${more ?? ''}`), confirm: async () => true, ask: async () => null },
  };
  const ended = new AbortController();
  const doc = createDocWindow(shell as never, {
    snapshot: () => ({ bytes: new TextEncoder().encode('new words') }),
    saved: () => {},
    pickTarget: async () => null,
    signal: ended.signal,
  });
  doc.open('/Documents/notes.txt', first.id);
  return { fs, said, doc, ended, release };
}

test('W21-P1-4: a save that fails once its window was ended says the changes are gone, not "Try again"', async () => {
  const { fs, said, doc, ended, release } = await rig();
  const saving = doc.save();
  ended.abort(); // End now, while the save is still on its way
  release();
  assert.equal(await saving, false);
  const words = said.join('\n');
  assert.doesNotMatch(words, /Could not save/, words);
  assert.match(words, /not saved/i, words);
  assert.match(words, /closed/i, words);
  assert.equal(await fs.readText('/Documents/notes.txt'), 'old words');
});

test('W21-P1-4: with the window still open, a failed save is reported as before', async () => {
  const { said, doc, release } = await rig();
  release();
  assert.equal(await doc.save(), false);
  assert.match(said.join('\n'), /^report: Could not save/m);
});
