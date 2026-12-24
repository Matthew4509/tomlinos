// Code review T-platform-9: when no answer came back to a save (the connection dropped), the words said "Nothing was
// changed". For a save that can be untrue: the server may have taken it before the answer was lost (src/shell/savefile.ts
// keeps the copies "sent but never heard back about" for that very case). A save now says it may not have been saved;
// a read, which changes nothing, still says nothing was changed.
// Run: node --test test/review-store-unheard.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServerStore } from '../src/store/server-store.ts';
import { StoreError } from '../src/store/store.ts';

/** Runs fn with fetch failing as it does when no answer comes back at all (offline, or the connection dropped). */
async function withNoAnswer<T>(fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('T-platform-9: a save that got no answer never says "Nothing was changed", but that it may not have been saved', async () => {
  const store = new ServerStore('/api/store.php');
  const error = await withNoAnswer(() => store.commit([{ op: 'put', key: '/', expect: '', data: new Uint8Array([1]) }]).then(() => null, e => e));
  assert.ok(error instanceof StoreError, String(error));
  assert.doesNotMatch(error.message, /Nothing was changed/, 'the server may have taken the save before the answer was lost');
  assert.match(error.message, /may not have been saved/);
});

test('T-platform-9: a read or a key list that got no answer still says nothing was changed', async () => {
  const store = new ServerStore('/api/store.php');
  for (const call of [() => store.get('k1'), () => store.keys()]) {
    const error = await withNoAnswer(() => call().then(() => null, e => e));
    assert.ok(error instanceof StoreError, String(error));
    assert.match(error.message, /could not be reached/);
    assert.match(error.message, /Nothing was changed/);
  }
});
