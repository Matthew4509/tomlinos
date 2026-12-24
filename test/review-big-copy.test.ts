// Code review T-platform-3 (the copy half): copying a folder put every file's bytes and every record of the copy into
// ONE save, read whole into memory first. The server takes at most 10,000 operations (STORE_MAX_OPS) and, by default,
// 256 MB (max_commit_bytes, or a smaller post_max_size on the host) in one save, so a big folder could never be copied.
// The files' records are now written first, in batches, where nothing names them; the copy's folders, and its name in
// the folder pasted into, come in the last save. Nothing of the copy can be seen until it is all there, and when a
// batch fails what was written is cleared away again and the folder is as it was.
// Run: node --test test/review-big-copy.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, FsError } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { collapseOps, StoreError, type Store, type StoreOp } from '../src/store/store.ts';

const SERVER_MAX_OPS = 10_000;

/**
 * A store that refuses what the server refuses: more than 10,000 operations, or more bytes than `maxBytes`, in one save.
 * `before(n, ops)` runs before save n (from 1) and may throw; `after(n)` runs after it went through.
 */
function serverLike(maxBytes = 256 * 1024 * 1024) {
  const inner = new MemoryStore();
  const commits: Array<{ ops: number; bytes: number }> = [];
  const hooks: { before?: (n: number, ops: StoreOp[]) => void; after?: (n: number) => Promise<void> } = {};
  const store: Store = {
    label: 'test',
    get: k => inner.get(k),
    commit: async (ops: StoreOp[]) => {
      const final = [...collapseOps(ops).values()];
      const bytes = final.reduce((n, o) => n + (o.op === 'put' ? o.data.length : 0), 0);
      commits.push({ ops: final.length, bytes });
      hooks.before?.(commits.length, ops);
      if (final.length > SERVER_MAX_OPS) throw new StoreError('it changes more than 10,000 files at once; do it in smaller parts, a few folders at a time', 400);
      if (bytes > maxBytes) throw new StoreError(`That save is over ${maxBytes / 1048576} MB, the most this server takes at once.`, 413);
      const versions = await inner.commit(ops);
      await hooks.after?.(commits.length);
      return versions;
    },
  };
  return { inner, commits, hooks, fs: new FileSystem(store), look: new FileSystem(inner) };
}

async function fill(fs: FileSystem, folder: string, count: number, size = 3): Promise<void> {
  await fs.ensureFolder(folder);
  for (let from = 0; from < count; from += 2000) {
    const n = Math.min(2000, count - from);
    await fs.writeFiles(folder, Array.from({ length: n }, (_, i) => ({ name: `photo ${from + i}.jpg`, data: new Uint8Array(size).fill((from + i) % 251) })));
  }
}

test('T-platform-3 copy: a folder of 10,200 files is copied, and the copy shows only once it is all there', async () => {
  const { commits, hooks, fs, look } = serverLike();
  await fill(fs, '/Pictures/Holiday', 10_100);
  await fill(fs, '/Pictures/Holiday/Day two', 100);
  await fs.ensureFolder('/Backup');
  commits.length = 0;
  const seen: string[][] = [];
  hooks.after = async () => void seen.push((await look.list('/Backup')).map(e => e.name));
  const made = await fs.copy(['/Pictures/Holiday'], '/Backup');
  assert.deepEqual(made.map(e => e.name), ['Holiday']);
  assert.ok(commits.every(c => c.ops <= SERVER_MAX_OPS), `a save of ${Math.max(...commits.map(c => c.ops))} operations was sent`);
  assert.ok(commits.length > 1);
  assert.ok(seen.slice(0, -1).every(names => names.length === 0), 'the copy could be seen before all of it was written');
  assert.deepEqual(seen.at(-1), ['Holiday']);
  assert.equal((await fs.list('/Backup/Holiday')).length, 10_101);
  assert.equal((await fs.list('/Backup/Holiday/Day two')).length, 100);
  assert.deepEqual([...await fs.readFile('/Backup/Holiday/photo 9999.jpg')], [9999 % 251, 9999 % 251, 9999 % 251]);
  assert.equal((await fs.list('/Pictures/Holiday')).length, 10_101, 'the original is untouched');
});

test('T-platform-3 copy: a folder bigger than one save may carry is copied in parts that each fit', async () => {
  const MB = 1024 * 1024;
  const { commits, fs } = serverLike(48 * MB);
  await fs.ensureFolder('/Videos/Clips');
  for (let i = 0; i < 60; i++) await fs.writeFile(`/Videos/Clips/clip ${i}.bin`, new Uint8Array(MB).fill(i));
  commits.length = 0;
  await fs.copy(['/Videos/Clips'], '/Videos');
  assert.ok(commits.every(c => c.bytes <= 48 * MB), `a save of ${Math.max(...commits.map(c => c.bytes)) / MB} MB was sent`);
  const copied = await fs.list('/Videos/Clips (2)');
  assert.equal(copied.length, 60);
  assert.equal((await fs.readFile('/Videos/Clips (2)/clip 59.bin'))[0], 59);
});

test('T-platform-3 copy: a batch the server refuses stops the copy, says so, and leaves nothing behind', async () => {
  const { inner, commits, hooks, fs } = serverLike();
  await fill(fs, '/Pictures/Holiday', 10_200);
  await fs.ensureFolder('/Backup');
  const before = inner.size;
  // The copy's second batch of files is refused.
  const start = commits.length;
  hooks.before = n => {
    if (n === start + 2) throw new StoreError('There is not enough room left for that (your storage limit). Delete something first.', 413);
  };
  const error = await fs.copy(['/Pictures/Holiday'], '/Backup').then(() => null, e => e);
  hooks.before = undefined;
  assert.ok(error instanceof FsError, String(error));
  assert.match(error.message, /nothing was added to "Backup"/i);
  assert.match(error.message, /storage limit/);
  assert.deepEqual(await fs.list('/Backup'), []);
  assert.equal(inner.size, before, `${inner.size - before} records of the stopped copy were left behind`);
});

test('T-platform-3 copy: when the last save went through but its answer was lost, the copy is kept, not cleared away', async () => {
  const { hooks, fs } = serverLike();
  await fill(fs, '/Pictures/Holiday', 10_200);
  await fs.ensureFolder('/Backup');
  let saves = 0;
  hooks.after = async () => {
    saves++;
  };
  // The save that names the copy is the last: it goes through, then the answer is lost.
  let last = 0;
  hooks.before = (n, ops) => {
    if (ops.some(o => o.op === 'put' && o.expect !== '')) last = n;
  };
  const real = hooks.after;
  hooks.after = async n => {
    await real(n);
    if (n === last) throw new StoreError("The desktop's server could not be reached. Check the connection, then try again.");
  };
  const made = await fs.copy(['/Pictures/Holiday'], '/Backup').then(r => r, e => e);
  assert.ok(Array.isArray(made), `the copy that went through was reported as failed: ${made}`);
  assert.equal((await fs.list('/Backup/Holiday')).length, 10_200);
  assert.deepEqual([...await fs.readFile('/Backup/Holiday/photo 10199.jpg')], [10199 % 251, 10199 % 251, 10199 % 251], 'the copy\'s files were cleared away under it');
  assert.ok(saves > 1);
});

test('T-platform-3 copy: a folder of ordinary size is still copied in one save, all or nothing', async () => {
  const { commits, fs } = serverLike();
  await fill(fs, '/Documents/Letters', 300);
  commits.length = 0;
  await fs.copy(['/Documents/Letters'], '/Documents');
  assert.equal(commits.length, 1);
  assert.equal((await fs.list('/Documents/Letters (2)')).length, 300);
});

test('T-platform-3 copy: a last save the server refuses (the storage limit) adds nothing and leaves nothing behind', async () => {
  const { inner, hooks, fs } = serverLike();
  await fill(fs, '/Pictures/Holiday', 10_200);
  await fs.ensureFolder('/Backup');
  const before = inner.size;
  hooks.before = (_n, ops) => {
    if (ops.some(o => o.op === 'put' && o.expect !== '')) throw new StoreError('There is not enough room left for that (your storage limit).', 413);
  };
  const error = await fs.copy(['/Pictures/Holiday'], '/Backup').then(() => null, e => e);
  hooks.before = undefined;
  assert.ok(error instanceof FsError, String(error));
  assert.match(error.message, /nothing was added to "Backup"/i);
  assert.deepEqual(await fs.list('/Backup'), []);
  assert.equal(inner.size, before, `${inner.size - before} records of the stopped copy were left behind`);
});

test('T-platform-3 copy: few files in very many folders is copied in parts too (each folder is a record of the save)', async () => {
  const { commits, fs } = serverLike();
  // 5,000 folders of one file each: 10,001 records in one save, more than the server takes.
  // Made by copying the folders into their own folder again and again (each copy small enough for one save).
  await fs.ensureFolder('/Notes/day');
  await fs.writeFile('/Notes/day/note.txt', new Uint8Array([1]));
  for (let have = 1; have < 5000;) {
    const names = (await fs.list('/Notes')).map(e => e.name).slice(0, 5000 - have);
    await fs.copy(names.map(n => `/Notes/${n}`), '/Notes');
    have += names.length;
  }
  await fs.ensureFolder('/Backup');
  commits.length = 0;
  await fs.copy(['/Notes'], '/Backup');
  assert.ok(commits.every(c => c.ops <= SERVER_MAX_OPS), `a save of ${Math.max(...commits.map(c => c.ops))} operations was sent`);
  assert.equal((await fs.list('/Backup/Notes')).length, 5000);
  assert.deepEqual([...await fs.readFile('/Backup/Notes/day/note.txt')], [1]);
});

test('C49: pasting 4,000 items picked one by one is not slowed by the folder being read again for each', async () => {
  const { fs } = serverLike();
  await fill(fs, '/Pictures', 4000);
  await fs.ensureFolder('/Backup');
  const paths = (await fs.list('/Pictures')).map(e => `/Pictures/${e.name}`);
  const t = Date.now();
  await fs.copy(paths, '/Backup');
  const ms = Date.now() - t;
  // About a quarter of a second here; it took over 20 seconds when each item read the folder's whole list again.
  assert.ok(ms < 8000, `the paste took ${ms} ms`);
  assert.equal((await fs.list('/Backup')).length, 4000);
  // Pasted again into the same folder, each gets a free name.
  const again = await fs.copy(['/Pictures/photo 0.jpg', '/Pictures/photo 1.jpg', '/Pictures/photo 0.jpg'], '/Pictures');
  assert.deepEqual(again.map(e => e.name), ['photo 0 (2).jpg', 'photo 1 (2).jpg']);
});
