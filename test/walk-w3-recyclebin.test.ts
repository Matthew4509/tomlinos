// Walk W3 (December 2026) of the Recycle Bin: the P1 and P2 faults found, each failing before its fix. The actions run
// over an in-memory store; the window itself on the stand-in page (test/dom-stand-in.ts).
// Run: node --test test/walk-w3-recyclebin.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus } from '../src/core/bus.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin, TRASH_DIR } from '../src/shell/trash.ts';
import { FileActions } from '../src/shell/actions.ts';
import { RowPicks } from '../src/shell/selectable.ts';

const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;
page.HTMLElement ??= StandInElement;
page.CSS ??= { escape: (s: string) => s };
const proto = StandInElement.prototype as unknown as Record<string, unknown>;
proto.closest ??= function (this: StandInElement, selector: string) {
  for (let at: StandInElement | null = this; at; at = at.parent) if (at.matches(selector)) return at;
  return null;
};
proto.scrollIntoView ??= () => {};

function rig() {
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs);
  const said: string[] = [];
  const shell: any = {
    fs,
    bin,
    toast: (text: string) => void said.push('toast: ' + text),
    dialogs: { alert: async (title: string, text: string, more?: string) => void said.push(`alert: ${title}: ${text} ${more ?? ''}`) },
    report: async (title: string, error: unknown) => void said.push(`report: ${title}: ${String(error)}`),
  };
  return { fs, bin, said, actions: new FileActions(shell) };
}

test('W3-P1-1: restoring two items whose names are now taken says which came back under a new name', async () => {
  const { fs, bin, said, actions } = rig();
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'old a');
  await fs.writeText('/Documents/b.txt', 'old b');
  const { slots } = await bin.put(['/Documents/a.txt', '/Documents/b.txt']);
  await fs.writeText('/Documents/a.txt', 'newer a');
  await fs.writeText('/Documents/b.txt', 'newer b');
  await actions.restoreFromBin(slots);
  assert.equal(await fs.readText('/Documents/a.txt'), 'newer a', 'the newer file is kept');
  assert.ok((await fs.list('/Documents')).some(e => e.name === 'a (2).txt'));
  const words = said.join('\n');
  assert.match(words, /a \(2\)\.txt/, 'what was said: ' + words);
  assert.match(words, /b \(2\)\.txt/, 'what was said: ' + words);
});

test('W3-P1-2: Restore pressed twice (double-click, or Enter twice) does not report a restored item as not restored', async () => {
  const { fs, bin, said, actions } = rig();
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'a');
  const { slots } = await bin.put(['/Documents/a.txt']);
  await Promise.all([actions.restoreFromBin(slots), actions.restoreFromBin(slots)]);
  assert.equal(await fs.readText('/Documents/a.txt'), 'a');
  assert.ok(!said.some(s => /could not be restored|not there any more|not in the Recycle Bin/.test(s)), 'what was said: ' + said.join(' | '));
  assert.equal(said.filter(s => s.startsWith('toast: Restored')).length, 1, 'one Restored message: ' + said.join(' | '));
});

test('W3-P1-3: Shift+click after the anchor row has gone (restored or deleted) picks the clicked row, not nothing', () => {
  let keys = ['s1', 's2', 's3', 's4'];
  const picks = new RowPicks(() => keys);
  picks.pick('s1', { ctrlKey: false, metaKey: false, shiftKey: false });
  keys = ['s2', 's3', 's4']; // s1 restored; the list is read again
  picks.keep();
  picks.pick('s3', { ctrlKey: false, metaKey: false, shiftKey: true });
  assert.deepEqual([...picks.selected], ['s3']);
  // The clicked row is the new anchor: a Shift+click from there makes a run.
  picks.pick('s4', { ctrlKey: false, metaKey: false, shiftKey: true });
  assert.deepEqual([...picks.selected], ['s3', 's4']);
});

test('W3-P1-4: when only the bin list (trash.json) cannot be saved after a restore, the person is not told it failed', async () => {
  const { fs, bin, said, actions } = rig();
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.writeText('/Documents/b.txt', 'b');
  const { slots } = await bin.put(['/Documents/a.txt', '/Documents/b.txt']);
  (bin as any).meta.change = async () => {
    throw new Error('The desktop server is busy (503).');
  };
  await actions.restoreFromBin([slots[0]]);
  assert.equal(await fs.readText('/Documents/a.txt'), 'a', 'the item is back');
  assert.ok(!said.some(s => /Could not restore/.test(s)), 'what was said: ' + said.join(' | '));
  assert.ok(said.some(s => /Restored “a\.txt”/.test(s)), 'what was said: ' + said.join(' | '));
  // Delete forever the same way: the item is gone, so it is not "could not delete".
  const { failures } = await bin.destroy([slots[1]]);
  assert.deepEqual(failures, []);
  assert.equal((await bin.list()).length, 0, 'the bin shows nothing left');
});

test('W3-P2-1: items restored to Documents because their folders are gone are named with the right words for several', async () => {
  const { fs, bin, said, actions } = rig();
  await fs.ensureFolder('/Documents/One');
  await fs.ensureFolder('/Pictures/Two');
  await fs.writeText('/Documents/One/a.txt', 'a');
  await fs.writeText('/Pictures/Two/b.txt', 'b');
  const { slots } = await bin.put(['/Documents/One/a.txt', '/Pictures/Two/b.txt']);
  await fs.remove(['/Documents/One', '/Pictures/Two']);
  await actions.restoreFromBin(slots);
  const words = said.join('\n');
  assert.match(words, /The original folders of “a\.txt”, “b\.txt” are gone, so they were put in Documents\./, words);
});

async function binWindow(listFails = false) {
  const { fs, bin, said, actions } = rig();
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/delta.txt', 'd');
  await bin.put(['/Documents/delta.txt']);
  let lists = 0;
  let fail = listFails;
  const realList = bin.list.bind(bin);
  bin.list = async () => {
    lists++;
    if (fail) throw new Error('The desktop server is busy (503).');
    return realList();
  };
  const changes = new Bus<string[]>();
  const shell: any = {
    fs, bin, actions, changes,
    menus: { show() {}, close() {} },
    dialogs: { alert: async () => {}, confirm: async () => false },
    report: async (title: string) => void said.push('report: ' + title),
    toast: () => {},
  };
  const root = standInDocument.createElement('div');
  standInDocument.body.append(root);
  const { recycleBinApp } = await import('../src/apps/recyclebin.ts');
  await recycleBinApp.launch!({ shell, root, signal: new AbortController().signal } as never);
  return { root, said, changes, lists: () => lists, heal: () => (fail = false) };
}

test('W3-P1-5: a bin that could not be read does not say "The Recycle Bin is empty." once its error is closed, and offers to try again', async () => {
  const w = await binWindow(true);
  assert.deepEqual(w.said, ['report: Could not read the Recycle Bin']);
  const text = w.root.textContent;
  assert.ok(!/The Recycle Bin is empty/.test(text), 'the window says: ' + text);
  assert.ok(!/\b0 items\b/.test(text), 'the window says: ' + text);
  assert.match(text, /could not be read/);
  const retry = w.root.querySelectorAll('button').find(b => b.textContent === 'Try again');
  assert.ok(retry, 'a Try again button');
  w.heal();
  retry!.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(w.root.textContent, /delta\.txt/);
  assert.match(w.root.textContent, /1 item/);
});

test('W3-P1-7: an open Recycle Bin window does not read the whole bin again for every one of many changes at once', async () => {
  const w = await binWindow();
  const before = w.lists();
  for (let i = 0; i < 30; i++) w.changes.emit([TRASH_DIR]);
  await new Promise(resolve => setTimeout(resolve, 50));
  const reads = w.lists() - before;
  assert.ok(reads >= 1 && reads <= 2, `${reads} reads of the bin for 30 changes`);
});
