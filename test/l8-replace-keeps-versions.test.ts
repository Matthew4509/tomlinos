// L8 from gap 4 (version history): the worry was that a paste or move that replaces an existing file drops only the
// old file's record and leaves its earlier versions as records no folder names (a storage leak). Checked here: no
// paste, move, Restore or Save as replaces a file by dropping its entry. Paste and Restore keep both (" (2)"), a move
// onto a taken name is refused unless both are kept, and Save as over a file saves through writeFile, which keeps the
// old copy as a version or drops it with its versions. After each, every record in the store is named by an entry.
// Run: node --test test/l8-replace-keeps-versions.test.ts
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, VERSION_GAP, versionsOf, type Entry } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';

/** Records the files and folders name: the top folder, each folder, each file and each of its earlier versions. */
async function named(fs: FileSystem, path = '/'): Promise<number> {
  let n = path === '/' ? 1 : 0;
  for (const e of await fs.list(path, true) as Entry[]) {
    n += 1;
    if (e.kind === 'folder') n += await named(fs, path === '/' ? `/${e.name}` : `${path}/${e.name}`);
    else n += versionsOf(e).length;
  }
  return n;
}

async function withVersions() {
  let now = Date.UTC(2026, 11, 26, 9, 0);
  mock.method(Date, 'now', () => now);
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  for (const dir of ['/Documents', '/Desktop']) {
    await fs.writeText(`${dir}/a.txt`, `${dir} one`);
    now += VERSION_GAP + 1;
    await fs.writeText(`${dir}/a.txt`, `${dir} two`);
    now += VERSION_GAP + 1;
    await fs.writeText(`${dir}/a.txt`, `${dir} three`);
  }
  assert.equal(versionsOf((await fs.stat('/Documents/a.txt'))!).length, 2);
  return { store, fs };
}

test('L8: pasting a file onto a name with versions keeps both; no record is left that nothing names', async t => {
  t.after(() => mock.restoreAll());
  const { store, fs } = await withVersions();
  await fs.copy(['/Desktop/a.txt'], '/Documents');
  assert.deepEqual((await fs.list('/Documents')).map(e => e.name).sort(), ['a (2).txt', 'a.txt']);
  assert.equal(store.size, await named(fs));
});

test('L8: a move onto a taken name is refused (nothing moves) or keeps both; the old file keeps its versions', async t => {
  t.after(() => mock.restoreAll());
  const { store, fs } = await withVersions();
  await assert.rejects(fs.move(['/Desktop/a.txt'], '/Documents'), /Nothing was moved/);
  await fs.move(['/Desktop/a.txt'], '/Documents', { keepBoth: true });
  const list = await fs.list('/Documents');
  assert.equal(list.length, 2);
  for (const e of list) assert.equal(versionsOf(e).length, 2, `${e.name} keeps its versions`);
  assert.equal(store.size, await named(fs));
});

test('L8: Restore from the Recycle Bin onto a taken name keeps both, with their versions', async t => {
  t.after(() => mock.restoreAll());
  const { store, fs } = await withVersions();
  const bin = new RecycleBin(fs);
  await bin.put(['/Documents/a.txt']);
  await fs.writeText('/Documents/a.txt', 'new one in its place');
  const [item] = await bin.list();
  await bin.restore([item.slot]);
  const back = (await fs.list('/Documents')).find(e => e.name === 'a (2).txt');
  assert.ok(back && versionsOf(back).length === 2);
  assert.equal(store.size, await named(fs));
});

test('L8: Save as over a file with versions keeps its versions in the same save, or takes them with it; none left over', async t => {
  t.after(() => mock.restoreAll());
  const { store, fs } = await withVersions();
  await fs.writeText('/Documents/a.txt', 'saved over');
  assert.equal(store.size, await named(fs));
  await fs.remove(['/Documents/a.txt']);
  assert.equal(store.size, await named(fs), 'deleting for good takes its versions too');
});
