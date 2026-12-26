// W2-P2-1: a second Delete press on items already going to the Recycle Bin does nothing, and an item found already gone
// is not an error for a delete; any other failure is still named.
// Run: node --test test/w2-p2-1-second-delete.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import { FileActions } from '../src/shell/actions.ts';

async function setUp() {
  const fs = new FileSystem(new MemoryStore());
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.writeText('/Documents/b.txt', 'b');
  const toasts: string[] = [];
  const alerts: string[] = [];
  const bin = new RecycleBin(fs);
  const shell = {
    fs,
    bin,
    session: { data: { bin: { limitMb: 100 } } },
    toast: (text: string) => void toasts.push(text),
    dialogs: { alert: async (title: string, text: string) => void alerts.push(`${title}: ${text}`), confirm: async () => true },
    report: async (title: string, error: unknown) => void alerts.push(`${title}: ${String(error)}`),
  };
  return { fs, bin, actions: new FileActions(shell as never), toasts, alerts };
}

test('W2-P2-1: two Delete presses 50 ms apart put one item in the bin and show no box', async () => {
  const { fs, bin, actions, alerts } = await setUp();
  const first = actions.deleteToBin(['/Documents/a.txt']);
  await new Promise(resolve => setTimeout(resolve, 50));
  const second = actions.deleteToBin(['/Documents/a.txt']);
  const [one, two] = await Promise.all([first, second]);
  assert.deepEqual(alerts, []);
  assert.equal(one.binned, 1);
  assert.deepEqual(two, { binned: 0, gone: 0, kept: 0 });
  assert.equal((await bin.list()).length, 1);
  assert.ok(!(await fs.exists('/Documents/a.txt')));
});

test('W2-P2-1: two presses at once, the same moment, also bin it once with no box', async () => {
  const { bin, actions, alerts } = await setUp();
  await Promise.all([actions.deleteToBin(['/Documents/a.txt']), actions.deleteToBin(['/Documents/a.txt'])]);
  assert.deepEqual(alerts, []);
  assert.equal((await bin.list()).length, 1);
});

test('W2-P2-1: a press after the first has finished, on an item already gone, shows no box and counts nothing kept', async () => {
  const { actions, alerts } = await setUp();
  await actions.deleteToBin(['/Documents/a.txt']);
  const again = await actions.deleteToBin(['/Documents/a.txt', '/Documents/b.txt']);
  assert.deepEqual(alerts, []);
  assert.equal(again.binned, 1, 'the other item still goes');
  assert.equal(again.kept, 0);
});

test('W2-P2-1: a move that fails while the item is still there is still named', async () => {
  const { fs, actions, alerts } = await setUp();
  fs.move = (async () => {
    throw new Error('The desktop server is busy (503).');
  }) as typeof fs.move;
  const done = await actions.deleteToBin(['/Documents/a.txt']);
  assert.equal(done.kept, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /could not be deleted.*busy/s);
});
