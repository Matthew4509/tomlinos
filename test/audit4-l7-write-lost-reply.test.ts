// A save that reached the disk but whose answer was lost (the server took it, then a gateway answered 503): the next
// Save from the same window knows that copy as its own and replaces it without asking "changed somewhere else". A save
// from another device after it is still asked about. Every app that saves through saveOver (shell/savefile.ts) gets this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { saveOver } from '../src/shell/savefile.ts';
import type { Store, StoreOp } from '../src/store/store.ts';
import type { Shell } from '../src/shell/types.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

/** A store whose next commit is applied and then answered with an error, as a lost reply looks to the page. */
function losingStore(inner: MemoryStore): Store & { loseNext: () => void } {
  let lose = false;
  return {
    label: 'test',
    get: k => inner.get(k),
    async commit(ops: StoreOp[]) {
      const done = await inner.commit(ops);
      if (lose) {
        lose = false;
        throw new Error('The server did not answer (503).');
      }
      return done;
    },
    loseNext: () => { lose = true; },
  };
}

const shellWith = (fs: FileSystem, answers: boolean[] = []) => {
  const asked: string[] = [];
  const shell = { fs, dialogs: { confirm: async (o: { text: string }) => (asked.push(o.text), answers.shift() ?? false) } } as unknown as Shell;
  return { shell, asked };
};

test('WRI4-P1-1: Save again after a save whose answer was lost does not call that save "changed somewhere else"', async () => {
  const inner = new MemoryStore();
  const store = losingStore(inner);
  const fs = new FileSystem(store);
  const { shell, asked } = shellWith(fs);
  const opened = await saveOver(shell, '/Documents/letter.docx', bytes('one'), '');
  assert.ok(opened);
  store.loseNext();
  await assert.rejects(saveOver(shell, '/Documents/letter.docx', bytes('one two'), opened.id), /did not answer/);
  // The window still holds the id it opened; its next Save must replace its own lost-answer copy unasked.
  const again = await saveOver(shell, '/Documents/letter.docx', bytes('one two three'), opened.id);
  assert.deepEqual(asked, [], `asked: ${asked.join(' | ')}`);
  assert.ok(again);
  assert.equal(await new FileSystem(inner).readText('/Documents/letter.docx'), 'one two three');
});

test('WRI4-P1-1: two lost answers in a row, then a Save that is heard: still no question', async () => {
  const inner = new MemoryStore();
  const store = losingStore(inner);
  const fs = new FileSystem(store);
  const { shell, asked } = shellWith(fs);
  const opened = (await saveOver(shell, '/Documents/a.txt', bytes('1'), ''))!;
  store.loseNext();
  await assert.rejects(saveOver(shell, '/Documents/a.txt', bytes('2'), opened.id));
  store.loseNext();
  await assert.rejects(saveOver(shell, '/Documents/a.txt', bytes('3'), opened.id));
  assert.ok(await saveOver(shell, '/Documents/a.txt', bytes('4'), opened.id));
  assert.deepEqual(asked, []);
  assert.equal(await fs.readText('/Documents/a.txt'), '4');
});

test('WRI4-P1-1: after a lost answer, a save from another device in between is still asked about', async () => {
  const inner = new MemoryStore();
  const store = losingStore(inner);
  const fs = new FileSystem(store);
  const { shell, asked } = shellWith(fs, [false]);
  const opened = (await saveOver(shell, '/Documents/a.txt', bytes('mine 1'), ''))!;
  store.loseNext();
  await assert.rejects(saveOver(shell, '/Documents/a.txt', bytes('mine 2'), opened.id));
  await new FileSystem(inner).writeText('/Documents/a.txt', 'from the other device');
  assert.equal(await saveOver(shell, '/Documents/a.txt', bytes('mine 3'), opened.id), null);
  assert.equal(asked.length, 1, 'the other device\'s save was replaced unasked');
  assert.equal(await fs.readText('/Documents/a.txt'), 'from the other device');
});

test('WRI4-P1-1: a lost answer from one window does not let a window that opened another copy replace it unasked', async () => {
  const inner = new MemoryStore();
  const store = losingStore(inner);
  const fs = new FileSystem(store);
  const { shell, asked } = shellWith(fs, [false]);
  const first = (await saveOver(shell, '/Documents/a.txt', bytes('v1'), ''))!;
  const second = (await saveOver(shell, '/Documents/a.txt', bytes('v2'), first.id))!;
  store.loseNext();
  await assert.rejects(saveOver(shell, '/Documents/a.txt', bytes('v3'), second.id));
  // A window still on v1 saves: the copy there (v3) is not the one it opened, nor one it wrote.
  assert.equal(await saveOver(shell, '/Documents/a.txt', bytes('old window'), first.id), null);
  assert.equal(asked.length, 1);
  assert.equal(await fs.readText('/Documents/a.txt'), 'v3');
});
