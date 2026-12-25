// A save is taken as saved only when the answer names the new version of every record it wrote: a "200 OK" with JSON
// that holds no versions ("{}", "[]", a proxy's or host's own JSON page) did not come from the store, so the save is
// said not to be confirmed, and the page keeps the work as unsaved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServerStore } from '../src/store/server-store.ts';
import { StoreError } from '../src/store/store.ts';

function answering(body: string, type = 'application/json'): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(body, { status: 200, headers: { 'Content-Type': type } })) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
/** A store key as the desktop makes them (a version 4 UUID). */
const K = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const put = [{ op: 'put' as const, key: K, expect: '*' as const, data: new Uint8Array([1, 2, 3]) }];

for (const body of ['{}', '[]', '{"versions":{}}', '{"versions":[]}', '{"ok":true,"page":"welcome"}', '{"versions":{"other":"v1"}}']) {
  test(`a save answered 200 with ${body} is not taken as saved`, async () => {
    const restore = answering(body);
    try {
      await assert.rejects(new ServerStore('/api/store.php').commit(put), (e: unknown) => e instanceof StoreError && /may not have been saved/.test(e.message));
    } finally {
      restore();
    }
  });
}

test('a save answered with the new version of each record it wrote is saved', async () => {
  const restore = answering(JSON.stringify({ versions: { [K]: '0123456789abcdef0123456789abcdef' } }));
  try {
    assert.deepEqual(await new ServerStore('/api/store.php').commit(put), { [K]: '0123456789abcdef0123456789abcdef' });
  } finally {
    restore();
  }
});

test('a save that only deletes needs no versions back', async () => {
  const restore = answering('{"versions":{}}');
  try {
    assert.deepEqual(await new ServerStore('/api/store.php').commit([{ op: 'del', key: K, expect: '*' }]), {});
  } finally {
    restore();
  }
});
