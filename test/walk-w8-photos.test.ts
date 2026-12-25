// Walk W8 (December 2026) of Pictures: faults found, each failing before its fix. The window is built on the stand-in
// page (test/dom-stand-in.ts) over an in-memory store.
// Run: node --test test/walk-w8-photos.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus } from '../src/core/bus.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';

const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;
page.HTMLElement ??= StandInElement;
const proto = StandInElement.prototype as unknown as Record<string, unknown>;
proto.decode ??= async () => {};
// Every picture here says it is 60,000 by 2 pixels.
Object.defineProperty(StandInElement.prototype, 'naturalWidth', { configurable: true, get: () => 60000 });
Object.defineProperty(StandInElement.prototype, 'naturalHeight', { configurable: true, get: () => 2 });

const { followFolder, afterDelete, showPictures } = await import('../src/apps/photos.ts');

const settle = () => new Promise(resolve => setTimeout(resolve, 30));

async function pictures(files: string[]) {
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs);
  await fs.ensureFolder('/Pictures');
  for (const f of files) await fs.writeFile(`/Pictures/${f}`, new Uint8Array([1, 2, 3]));
  const changes = new Bus<string[]>();
  const alerts: string[] = [];
  const shell = {
    fs,
    changes,
    openApp: () => {},
    actions: {
      // As FileActions.deleteToBin does: an item no longer there gets a box, and is counted as kept.
      deleteToBin: async (paths: string[]) => {
        const missing = [];
        for (const p of paths) if (!(await fs.exists(p))) missing.push(p);
        if (missing.length) {
          alerts.push(`Some items could not be deleted: ${missing.join(', ')} is not there any more`);
          return { binned: 0, kept: missing.length, gone: 0 };
        }
        await bin.put(paths);
        changes.emit(['/Pictures']);
        return { binned: paths.length, kept: 0, gone: 0 };
      },
    },
  };
  const root = standInDocument.createElement('div');
  standInDocument.body.append(root);
  let del: (() => Promise<void>) | null = null;
  const app = { root, shell, signal: new AbortController().signal, setTitle() {} };
  await showPictures(app as never, `/Pictures/${files[0]}`, fn => (del = fn));
  await settle();
  const button = (label: string) => root.querySelectorAll('button').find(b => b.getAttribute('aria-label') === label || b.textContent === label) as unknown as { disabled: boolean };
  return { fs, bin, root, changes, alerts, del: () => del, button, status: () => root.querySelector('.statusbar')!.textContent };
}

test('W8-P2-1: Del on a picture deleted elsewhere meanwhile steps on, with no error box and a true count', async () => {
  const w = await pictures(['r1.png', 'r2.png', 'r3.png']);
  assert.match(w.root.querySelector('.photo-label')!.textContent, /r1\.png\s+\(1 of 3\)/);
  // Deleted in File Explorer; Pictures has not heard yet.
  await w.fs.remove(['/Pictures/r1.png']);
  await w.del()!();
  await settle();
  assert.deepEqual(w.alerts, []);
  assert.match(w.root.querySelector('.photo-label')!.textContent, /r2\.png\s+\(1 of 2\)/);
});

test('W8-P1-1: a folder whose pictures were all deleted takes up a picture that comes back to it', () => {
  const emptied = afterDelete(['solo.png'], 0);
  assert.deepEqual(emptied, { names: [], index: -1 });
  assert.deepEqual(followFolder(emptied.names, emptied.index, ['solo.png']), { names: ['solo.png'], index: 0 });
  assert.deepEqual(followFolder([], -1, []), { names: [], index: -1 }, 'still none: nothing shows');
});

test('W8-P1-1: in the window, a picture put back after the last one was deleted shows, with Edit and Delete back', async () => {
  const w = await pictures(['solo.png']);
  await w.del()!();
  assert.match(w.status(), /No pictures are left in this folder/);
  assert.equal(w.del(), null, 'File > Delete is off with no picture');
  // Undo on the toast, or the picture uploaded again from File Explorer: the folder changes.
  await w.fs.writeFile('/Pictures/solo.png', new Uint8Array([1, 2, 3]));
  w.changes.emit(['/Pictures']);
  await settle();
  assert.doesNotMatch(w.status(), /No pictures are left/, w.status());
  assert.match(w.root.querySelector('.photo-label')!.textContent, /solo\.png\s+\(1 of 1\)/);
  assert.equal(w.button('Edit').disabled, false, 'Edit is back');
  assert.equal(w.button('Full size').disabled, false, 'Full size is back');
  assert.ok(w.del(), 'File > Delete is back');
});

test('W8-P2-3: the status line writes a big size with thousands separators, as the refusal messages do', async () => {
  const w = await pictures(['wide.png']);
  assert.match(w.status(), /^60,000 × 2 pixels/, w.status());
});
