// A big delete takes the items away in one save and clears the files' own records after, in batches. A batch that
// failed, or a page closed part-way, used to leave those records on the server for good (only a console warning). Their
// keys now go on a hidden list in the System folder in the same save, and clearLeftovers (the shell's tidy-up) finishes.
// Run: node --test test/p3-g3-j-fs.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, LEFTOVERS_NAME } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { collapseOps, StoreError, type Store, type StoreOp } from '../src/store/store.ts';

const LIST = `/System/${LEFTOVERS_NAME}`;

/** A store over `inner` that refuses saves of more than 10,000 operations, as the server does, and every save once `down`. */
function serverLike(inner = new MemoryStore()) {
  const state = { down: false, saves: 0 };
  const store: Store = {
    label: 'test',
    get: k => inner.get(k),
    commit: async (ops: StoreOp[]) => {
      if (state.down) throw new StoreError('The server could not be reached.', 0);
      if (collapseOps(ops).size > 10_000) throw new StoreError('too many', 400);
      state.saves++;
      return inner.commit(ops);
    },
  };
  return { inner, state, fs: new FileSystem(store) };
}

async function fill(fs: FileSystem, folder: string, count: number): Promise<void> {
  await fs.ensureFolder(folder);
  for (let from = 0; from < count; from += 5000) {
    const n = Math.min(5000, count - from);
    await fs.writeFiles(folder, Array.from({ length: n }, (_, i) => ({ name: `photo ${from + i}.jpg`, data: new Uint8Array([1, 2, 3]) })));
  }
}

test('C50: records a big delete could not clear (the server down after the first save) are cleared by clearLeftovers', async () => {
  const { inner, state, fs } = serverLike();
  await fs.ensureFolder('/Pictures');
  await fs.ensureFolder('/System', { hidden: true });
  const before = inner.size;
  await fill(fs, '/Pictures/Holiday', 6000);
  const filled = inner.size;
  // The first save (the folder taken away, the list written) goes through; then the server stops answering.
  const realCommit = inner.commit.bind(inner);
  let first = true;
  inner.commit = async (ops: StoreOp[]) => {
    const done = await realCommit(ops);
    if (first) {
      first = false;
      state.down = true;
    }
    return done;
  };
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    assert.equal(await fs.remove(['/Pictures/Holiday']), 1);
  } finally {
    console.warn = warn;
  }
  inner.commit = realCommit;
  assert.equal(await fs.exists('/Pictures/Holiday'), false);
  assert.ok(inner.size > filled - 6000, 'the file records were all cleared although the server was down');
  // The page is closed and opened again: a new FileSystem on the same records.
  state.down = false;
  const again = new FileSystem({ label: 'test', get: k => inner.get(k), commit: ops => inner.commit(ops) });
  const list = await again.stat(LIST);
  assert.ok(list?.hidden, 'the list of records to clear is not there, or not hidden');
  await again.clearLeftovers();
  assert.equal(await again.stat(LIST), null, 'the list is still there after everything on it was cleared');
  assert.equal(inner.size, before, `${inner.size - before} records of the deleted folder were left behind`);
});

test('C50: a batch refused three times puts what is left on the list, and the next tidy-up clears it', async () => {
  const { inner, fs } = serverLike();
  await fs.ensureFolder('/Pictures');
  await fs.ensureFolder('/System', { hidden: true });
  const before = inner.size;
  await fill(fs, '/Pictures/Holiday', 5500);
  // Every save that only deletes file records is refused (the clearing batches); the list's own updates go through.
  const realCommit = inner.commit.bind(inner);
  let refused = 0;
  inner.commit = async (ops: StoreOp[]) => {
    if (ops.length > 100 && ops.every(o => o.op === 'del' && o.expect === '*')) {
      refused++;
      throw new StoreError('Try again later.', 503);
    }
    return realCommit(ops);
  };
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    await fs.remove(['/Pictures/Holiday']);
  } finally {
    console.warn = warn;
  }
  assert.equal(refused, 3);
  assert.ok(await fs.stat(LIST));
  inner.commit = realCommit;
  await fs.clearLeftovers();
  assert.equal(await fs.stat(LIST), null);
  assert.equal(inner.size, before);
});

test('C50: an ordinary delete writes no list; a list naming the root folder or junk clears nothing it should not', async () => {
  const { inner, fs } = serverLike();
  await fs.ensureFolder('/Documents');
  await fs.ensureFolder('/System', { hidden: true });
  await fill(fs, '/Documents/Letters', 300);
  await fs.remove(['/Documents/Letters']);
  assert.equal(await fs.stat(LIST), null);
  await fs.writeText('/Documents/keep.txt', 'kept');
  const before = inner.size;
  await fs.writeText(LIST, JSON.stringify({ v: 1, keys: ['/', 'not a key', 42] }), { hidden: true });
  await fs.clearLeftovers();
  assert.equal(await fs.stat(LIST), null, 'a list with nothing usable on it is not taken away');
  assert.equal(await fs.readText('/Documents/keep.txt'), 'kept');
  assert.deepEqual((await fs.list('/')).map(e => e.name).sort(), ['Desktop', 'Documents', 'Music', 'Pictures', 'Videos']);
  assert.equal(inner.size, before);
});
