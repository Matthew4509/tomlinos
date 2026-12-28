// Core faults of the consultant audit: a failed "turn encryption on" (or setting locked files aside) wiped every
// person's kept key and waiting lock in this browser, not only the one person's (CC37); locking waited for settings
// still being written before it told the server or noted the lock, so on a stalled connection a reload walked straight
// in (CC42); the Recycle Bin's automatic clearing noted an item as "seen" by this device's clock, so a device a month
// slow cleared an item binned a moment ago (CC65).
// IndexedDB is stood in for by a small fake that keeps what is put, at once.
// Run: node --test test/consult-core-data.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin } from '../src/shell/trash.ts';

const data = new Map<unknown, unknown>();
function request<T>(fn: () => T) {
  const req: { result?: T; onsuccess?: () => void } = {};
  queueMicrotask(() => {
    req.result = fn();
    req.onsuccess?.();
  });
  return req;
}
(globalThis as any).indexedDB = {
  open() {
    return request(() => ({
      close() {},
      createObjectStore() {},
      transaction() {
        const tx: { oncomplete?: () => void; onabort?: () => void; objectStore: () => unknown } = {
          objectStore: () => ({
            get: (k: unknown) => request(() => data.get(k)),
            put: (v: unknown, k: unknown) => request(() => data.set(k, v)),
            delete: (k: unknown) => request(() => data.delete(k)),
            getAllKeys: () => request(() => [...data.keys()]),
          }),
        };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    }));
  },
};
const { FilesVault } = await import('../src/auth/files.ts');

function vault(fail: boolean) {
  const store = { fileKey: null, keyDropped: false, state: 'off' };
  const api = {
    vault: async () => { if (fail) throw new Error('The server could not be reached.'); return { user: { id: 'me' }, vaultKeys: null }; },
    vaultAbandon: async () => ({ user: { id: 'me' } }),
  };
  return new FilesVault(api as never, store as never, () => ({ id: 'me' }) as never, () => {});
}

test('CC37: a failed turn-on forgets only this person\'s new key, not other people\'s keys or waiting locks', async () => {
  data.clear();
  data.set('other', 'their key');
  data.set('lock:other', Date.now());
  await assert.rejects(vault(true).turnOn('a password', ''), /could not be reached/);
  assert.equal(data.has('me'), false, 'the key kept for the failed turn-on is gone');
  assert.equal(data.get('other'), 'their key');
  assert.ok(data.has('lock:other'), 'another person\'s waiting lock stays');
});

test('CC37: setting the locked files aside forgets only this person\'s key', async () => {
  data.clear();
  data.set('me', 'my key');
  data.set('other', 'their key');
  data.set('lock:other', Date.now());
  await vault(false).abandon('a password');
  assert.equal(data.has('me'), false);
  assert.equal(data.get('other'), 'their key');
  assert.ok(data.has('lock:other'));
});

test('CC42: locking notes the lock in this browser first, and waits for settings being written only a short while', () => {
  const src = readFileSync(new URL('../src/auth/lock.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('  async show(lock: boolean'), src.indexOf('  private holdLock('));
  const mark = body.indexOf('await markLockPending(user.id, true, this.look())');
  const flush = body.indexOf('flushWaiting()');
  const tell = body.indexOf('this.lockServer()');
  assert.ok(mark > 0 && flush > mark && tell > flush, 'noted, then the settings, then the server');
  assert.match(body, /await Promise\.race\(\[this\.o\.shell\.session\.flushWaiting\(\)\.catch\(\(\) => undefined\), new Promise\(resolve => setTimeout\(resolve, FLUSH_WAIT_MS\)\)\]\)/);
  assert.match(src, /const FLUSH_WAIT_MS = 3000;/);
});

test('CC65: on a device whose clock is a month slow, an item binned a moment ago is not cleared as "over 30 days old"', async () => {
  const real = Date.now;
  const server = real();
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs, { serverNow: async () => server });
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/report.txt', 'this month');
  const cutoff = server - 30 * 86400000;
  Date.now = () => real() - 31 * 86400000;
  try {
    await bin.put(['/Documents/report.txt']);
    // The hourly tidy, twice, on this same slow device: by the server's clock the item was first seen just now.
    assert.equal(await bin.purgeBefore(cutoff), 0);
    assert.equal(await bin.purgeBefore(cutoff + 3600000), 0);
  } finally {
    Date.now = real;
  }
  assert.ok((await bin.list()).some(i => i.name === 'report.txt'));
});

test('CC65: when the server\'s time cannot be read, new items are not noted and none goes', async () => {
  const fs = new FileSystem(new MemoryStore());
  let now: number | null = null;
  const bin = new RecycleBin(fs, { serverNow: async () => now });
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'a');
  await bin.put(['/Documents/a.txt']);
  assert.equal(await bin.purgeBefore(Date.now() + 1000), 0);
  // Read later: noted then, and cleared once a cutoff after that time comes.
  now = Date.now();
  assert.equal(await bin.purgeBefore(Date.now() - 1000), 0);
  assert.equal(await bin.purgeBefore(now + 1000), 1);
});
