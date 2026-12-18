// A Sign out that could not reach the server is remembered in this browser until it gets through:
// - forgetting the kept keys never drops that note (one transaction, not "clear, then put it back");
// - a write counts as kept only once its transaction is committed, not when the request succeeded;
// - while it waits, the sign-out is tried again when the browser comes back online.
// IndexedDB is stood in for by a small fake that commits a transaction only after its requests, and can be told to
// abort the next commits (a tab closed, a full disk).
// Run: node --test test/p2b-1-vault.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

const data = new Map<unknown, unknown>();
let allowCommits = Infinity; // read-write transactions allowed to commit from now; the rest are aborted at commit

class FakeRequest<T = unknown> {
  result!: T;
  error: unknown = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
}

class FakeTx {
  oncomplete: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onerror: (() => void) | null = null;
  error: unknown = null;
  private staged = new Map(data);
  private pending = 0;
  private mode: string;
  constructor(mode: string) { this.mode = mode; }
  objectStore() {
    const tx = this;
    const op = <T>(fn: () => T): FakeRequest<T> => {
      const req = new FakeRequest<T>();
      tx.pending++;
      queueMicrotask(() => {
        req.result = fn();
        req.onsuccess?.();
        if (--tx.pending === 0) setTimeout(() => tx.finish(), 0);
      });
      return req;
    };
    return {
      get: (k: unknown) => op(() => tx.staged.get(k)),
      getAllKeys: () => op(() => [...tx.staged.keys()]),
      put: (v: unknown, k: unknown) => op(() => { tx.staged.set(k, v); return k; }),
      delete: (k: unknown) => op(() => { tx.staged.delete(k); }),
      clear: () => op(() => { tx.staged.clear(); }),
    };
  }
  private finish() {
    if (this.pending) return;
    if (this.mode === 'readwrite' && allowCommits-- <= 0) {
      this.error = new Error('aborted');
      this.onerror?.();
      this.onabort?.();
      return;
    }
    if (this.mode === 'readwrite') {
      data.clear();
      for (const [k, v] of this.staged) data.set(k, v);
    }
    this.oncomplete?.();
  }
}

(globalThis as any).indexedDB = {
  open() {
    const req = new FakeRequest<any>();
    queueMicrotask(() => {
      req.result = { transaction: (_s: string, mode: string) => new FakeTx(mode), close() {}, createObjectStore() {} };
      req.onsuccess?.();
    });
    return req;
  },
};

const vault = await import('../src/auth/vault.ts');

test('forgetting the keys keeps a waiting sign-out even if a later write would fail', async () => {
  data.clear();
  data.set('signout', 1);
  data.set('u1', 'key');
  data.set('lock:u1', 2);
  // Only one write gets through: forgetting must not need a second one to put the note back.
  allowCommits = 1;
  await vault.forgetKeys();
  allowCommits = Infinity;
  assert.equal(data.get('signout'), 1, 'the note is still there');
  assert.ok(!data.has('u1') && !data.has('lock:u1'), 'everything else is forgotten');
});

test('a note whose transaction is aborted at commit is not reported as kept', async () => {
  data.clear();
  allowCommits = 0;
  const kept = await vault.markSignOutPending(true);
  allowCommits = Infinity;
  assert.equal(kept, false);
  assert.ok(!data.has('signout'));
  assert.equal(await vault.markSignOutPending(true), true);
  assert.ok(data.has('signout'));
});

test('a waiting sign-out is tried again when the browser comes back online, then forgotten', async () => {
  data.clear();
  data.set('signout', 1);
  let tries = 0;
  const target = new EventTarget();
  const stop = vault.retrySignOutWhenOnline(async () => {
    tries++;
    if (tries === 1) throw new Error('still out of reach');
  }, target);
  target.dispatchEvent(new Event('online'));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(tries, 1);
  assert.ok(data.has('signout'), 'kept while it does not get through');
  target.dispatchEvent(new Event('online'));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(tries, 2);
  assert.ok(!data.has('signout'), 'forgotten once it got through');
  target.dispatchEvent(new Event('online'));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(tries, 2, 'not tried again once done');
  stop();
});

test('once stopped (someone signed in again here), coming online does not sign out', async () => {
  data.clear();
  data.set('signout', 1);
  let tries = 0;
  const target = new EventTarget();
  const stop = vault.retrySignOutWhenOnline(async () => { tries++; }, target);
  stop();
  target.dispatchEvent(new Event('online'));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(tries, 0);
});
