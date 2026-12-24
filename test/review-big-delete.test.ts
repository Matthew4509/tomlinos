// Code review T-platform-3: deleting a folder put the whole tree into ONE save, and the server takes at most 10,000
// operations in one (STORE_MAX_OPS, server/lib/store.php). A folder of more than 10,000 files (two uploads into it are
// enough) could be put in the Recycle Bin, but never emptied from it: every try said "do it in smaller parts". The
// folder is now taken out of its parent, with every folder record in it, in one save as before, and the files' own
// records, which nothing names any more, are then cleared in batches.
// Run: node --test test/review-big-delete.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import { collapseOps, StoreError, type Store, type StoreOp } from '../src/store/store.ts';

const SERVER_MAX_OPS = 10_000;

/** A store that refuses a save of more operations than the server takes, as the server does; counts the saves. */
function serverLike() {
  const inner = new MemoryStore();
  const commits: number[] = [];
  const store: Store = {
    label: 'test',
    get: k => inner.get(k),
    commit: async (ops: StoreOp[]) => {
      const n = collapseOps(ops).size;
      commits.push(n);
      if (n > SERVER_MAX_OPS) throw new StoreError('The save could not be read: it changes more than 10,000 files at once; do it in smaller parts, a few folders at a time', 400);
      return inner.commit(ops);
    },
  };
  return { inner, commits, fs: new FileSystem(store) };
}

async function fill(fs: FileSystem, folder: string, count: number): Promise<void> {
  await fs.ensureFolder(folder);
  for (let from = 0; from < count; from += 5000) {
    const n = Math.min(5000, count - from);
    await fs.writeFiles(folder, Array.from({ length: n }, (_, i) => ({ name: `photo ${from + i}.jpg`, data: new Uint8Array([1, 2, 3]) })));
  }
}

test('T-platform-3: a folder of 10,200 files can be deleted, and nothing of it is left on the server', async () => {
  const { inner, commits, fs } = serverLike();
  await fs.ensureFolder('/Pictures');
  const before = inner.size;
  await fill(fs, '/Pictures/Holiday', 10_100);
  await fill(fs, '/Pictures/Holiday/Day two', 100);
  commits.length = 0;
  assert.equal(await fs.remove(['/Pictures/Holiday']), 1);
  assert.ok(commits.every(n => n <= SERVER_MAX_OPS), `a save of ${Math.max(...commits)} operations was sent`);
  assert.equal(await fs.exists('/Pictures/Holiday'), false);
  assert.deepEqual(await fs.list('/Pictures'), []);
  assert.equal(inner.size, before, `${inner.size - before} records of the deleted folder were left behind`);
});

test('T-platform-3: a folder of ordinary size is still deleted in one save, all or nothing', async () => {
  const { inner, commits, fs } = serverLike();
  await fs.ensureFolder('/Documents');
  const before = inner.size;
  await fill(fs, '/Documents/Letters', 300);
  commits.length = 0;
  await fs.remove(['/Documents/Letters']);
  assert.equal(commits.length, 1);
  assert.equal(inner.size, before);
});

test('T-platform-3: a folder of 10,200 files put in the Recycle Bin can be emptied from it', async () => {
  const { inner, fs } = serverLike();
  const bin = new RecycleBin(fs);
  await fs.ensureFolder('/Pictures');
  await bin.list();
  const before = inner.size;
  await fill(fs, '/Pictures/Holiday', 10_200);
  const put = await bin.put(['/Pictures/Holiday']);
  assert.deepEqual(put.failures, []);
  const emptied = await bin.empty();
  assert.deepEqual(emptied.failures, [], 'the Recycle Bin could not be emptied');
  assert.deepEqual(await bin.list(), []);
  assert.ok(inner.size <= before + 2, `${inner.size - before} records were left behind`);
});
