// Sizing a folder before a Delete (or a download) reads each folder once, not each file's parent folder once per file:
// with one lookup per file, a folder of a few thousand files took minutes before Delete showed anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { FileActions } from '../src/shell/actions.ts';
import { defaultSession } from '../src/shell/session.ts';

/** A memory store that counts every call made to it after `counting` is set. */
function countingStore(): { store: MemoryStore; calls: () => number; start: () => void } {
  const inner = new MemoryStore();
  let n = 0;
  let on = false;
  const store = new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (on) n++;
        return value.apply(target, args);
      };
    },
  });
  return { store, calls: () => n, start: () => { on = true; } };
}

test('sizing a folder of 600 files reads the store a few times, not once per file, and counts every byte', async () => {
  const { store, calls, start } = countingStore();
  const fs = new FileSystem(store);
  const actions = new FileActions({ fs, session: { data: defaultSession() } } as never);
  await fs.mkdir('/Documents/Many');
  await fs.mkdir('/Documents/Many/Inner');
  let bytes = 0;
  for (let i = 0; i < 600; i++) {
    const size = (i % 7) + 1;
    bytes += size;
    await fs.writeFile(`/Documents/Many/f${i}.txt`, new Uint8Array(size));
  }
  await fs.writeFile('/Documents/Many/Inner/deep.bin', new Uint8Array(1000));
  bytes += 1000;
  start();
  assert.equal(await actions.treeSize('/Documents/Many'), bytes);
  assert.ok(calls() < 60, `store calls while sizing: ${calls()}`);
});

test('a single file is still its own size, and a path that is not there is 0', async () => {
  const fs = new FileSystem(new MemoryStore());
  const actions = new FileActions({ fs, session: { data: defaultSession() } } as never);
  await fs.writeFile('/Documents/one.bin', new Uint8Array(42));
  assert.equal(await actions.treeSize('/Documents/one.bin'), 42);
  assert.equal(await actions.treeSize('/Documents/none.bin'), 0);
});
