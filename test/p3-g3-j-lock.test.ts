// A lock made while the server could not be reached is remembered in this browser, and a reload locks the session
// before anything shows. The reload used to lock with no look, so a disguised lock screen came back as the default one
// (TOMLIN OS and the person's name). The look is now kept with the note and given to the server with the lock.
// IndexedDB is stood in for by a small fake that keeps what is put, at once.
// Run: node --test test/p3-g3-j-lock.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
            put: (v: unknown, k: unknown) => request(() => data.set(k, structuredClone(v))),
            delete: (k: unknown) => request(() => data.delete(k)),
          }),
        };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    }));
  },
};

const vault = await import('../src/auth/vault.ts');

test('C51: a lock waiting for the server keeps its look, and gives it back for the reload', async () => {
  data.clear();
  const look = { look: 'custom' as const, words: { title: 'Quarterly report', pass: 'Reference', button: 'Open' } };
  await vault.markLockPending('u1', true, look);
  assert.deepEqual(await vault.pendingLock('u1'), { look });
  assert.equal(await vault.lockPending('u1'), true);
  await vault.markLockPending('u2', true, { look: 'plain' });
  assert.deepEqual(await vault.pendingLock('u2'), { look: { look: 'plain' } });
  await vault.markLockPending('u1', false);
  assert.equal(await vault.pendingLock('u1'), null);
  assert.equal(await vault.lockPending('u1'), false);
});

test('C51: a note kept by an older version (a time only) still counts, with the default look', async () => {
  data.clear();
  data.set('lock:u1', Date.now());
  assert.deepEqual(await vault.pendingLock('u1'), {});
  assert.equal(await vault.lockPending('u1'), true);
});

test('C51: a kept look that is not one is left out (the default look), never sent as it is', () => {
  assert.equal(vault.lockLookOf(null), undefined);
  assert.equal(vault.lockLookOf({ look: 'odd' }), undefined);
  assert.equal(vault.lockLookOf({ look: 'custom' }), undefined);
  assert.equal(vault.lockLookOf({ look: 'custom', words: { title: 'a', pass: 2, button: 'c' } }), undefined);
  assert.deepEqual(vault.lockLookOf({ look: 'plain', words: { title: 'x' } }), { look: 'plain' });
  assert.deepEqual(vault.lockLookOf({ look: 'custom', words: { title: 'a', pass: 'b', button: 'c', more: 1 } }), { look: 'custom', words: { title: 'a', pass: 'b', button: 'c' } });
});

test('C51: the reload locks with the kept look, and the lock screen keeps the look with its note', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /api\.lock\(pending\.look\)/);
  const lock = readFileSync(new URL('../src/auth/lock.ts', import.meta.url), 'utf8');
  assert.match(lock, /markLockPending\(user\.id, true, this\.look\(\)\)/);
});
