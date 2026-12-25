// W2-P2-5: the one-item "Moved ... to the Recycle Bin" message names the item that went, told apart by its path, not by
// its name: from a search, two items of one name in two folders are two items.
// Run: node --test test/w2-p2-5-binned-toast-path.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import { FileActions } from '../src/shell/actions.ts';

async function setUp(failing: string[]) {
  const fs = new FileSystem(new MemoryStore());
  for (const folder of ['A', 'B', 'C']) await fs.ensureFolder('/Documents/' + folder);
  for (const path of ['/Documents/C/y.txt', '/Documents/A/x.txt', '/Documents/B/x.txt']) await fs.writeText(path, 'words');
  const realMove = fs.move.bind(fs);
  fs.move = (async (paths: string[], to: string) => {
    if (paths.some(p => failing.includes(p))) throw new Error('The desktop server is busy (503).');
    return realMove(paths, to);
  }) as typeof fs.move;
  const toasts: string[] = [];
  const alerts: string[] = [];
  const shell = {
    fs,
    bin: new RecycleBin(fs),
    session: { data: { bin: { limitMb: 100 } } },
    toast: (text: string) => void toasts.push(text),
    dialogs: { alert: async (title: string, text: string) => void alerts.push(`${title}: ${text}`), confirm: async () => true },
    report: async (_title: string, error: unknown) => void alerts.push(String(error)),
  };
  return { actions: new FileActions(shell as never), toasts, alerts };
}

test('W2-P2-5: the one item moved is named, not another that failed and shares a name with it', async () => {
  const { actions, toasts } = await setUp(['/Documents/C/y.txt', '/Documents/A/x.txt']);
  const done = await actions.deleteToBin(['/Documents/C/y.txt', '/Documents/A/x.txt', '/Documents/B/x.txt']);
  assert.equal(done.binned, 1);
  assert.deepEqual(toasts, ['Moved “x.txt” to the Recycle Bin.']);
});
