// L7 (sibling found by the Player walk, W25): a file store reply cut short on the way (a whole answer, half the body)
// was taken as the file. With encryption on it then failed to open and was called "changed or moved on the server",
// which reads as tampering. The server now says how many bytes it sent (X-Store-Bytes, which a host that packs the
// answer leaves alone) and the page says a cut-short reply is one.
// Run: node --test test/l7-cut-short-reply.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CUT_SHORT, ServerStore } from '../src/store/server-store.ts';

async function withAnswer<T>(body: Uint8Array, headers: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(body as BodyInit, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Store-Version': 'v1', ...headers } })) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('L7: a reply with fewer bytes than the server sent is said to be cut short, not taken as the file', async () => {
  const store = new ServerStore('http://127.0.0.1:9/api/store.php');
  await assert.rejects(withAnswer(new Uint8Array(50), { 'X-Store-Bytes': '100' }, () => store.get('k')), (e: Error) => e.message === CUT_SHORT);
  assert.match(CUT_SHORT, /cut short/);
  assert.doesNotMatch(CUT_SHORT, /changed on the server|someone|key/);
});

test('L7: a whole reply, and one from a server that does not send the count, are read as before', async () => {
  const store = new ServerStore('http://127.0.0.1:9/api/store.php');
  const whole = await withAnswer(new Uint8Array(100), { 'X-Store-Bytes': '100' }, () => store.get('k'));
  assert.equal(whole?.data.length, 100);
  const older = await withAnswer(new Uint8Array(7), {}, () => store.get('k'));
  assert.equal(older?.data.length, 7);
});

test('L7: the server sends the count with every record', () => {
  const php = readFileSync(join(import.meta.dirname, '..', 'server', 'api', 'store.php'), 'utf8');
  assert.match(php, /header\('X-Store-Bytes: ' \. strlen\(\$record\[1\]\)\);/);
});
