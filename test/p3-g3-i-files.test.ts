// Code review T-files-5: the Player reads a whole file before it plays (an encrypted file can only be read whole), and
// a big one showed only "Loading 120 MB..." with no way to see how far it had got or to stop it. The store's read now
// takes a watch: the server store tells each piece as it comes in (with the size from Content-Length) and stops when
// the watch's signal is aborted, with the abort itself (not "the server could not be reached"); the file system hands
// the watch through. The Player's bar and Cancel are built on it (not run here: they need a desktop page).
// Run: node --test test/p3-g3-i-files.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { StoreError, type ReadWatch, type StoreRecord } from '../src/store/store.ts';

async function withFetch<T>(fake: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

/** A store answer for a record sent in these pieces. */
function recordAnswer(pieces: Uint8Array[], headers: Record<string, string> = {}): Response {
  const total = pieces.reduce((n, p) => n + p.length, 0);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(p);
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Store-Version': 'v1', 'Content-Length': String(total), ...headers } });
}

test('T-files-5: a read with a watch tells each piece as it comes, with the whole size, and gives the same bytes', async () => {
  const pieces = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6, 7, 8, 9])];
  const heard: Array<[number, number | null]> = [];
  const store = new ServerStore('/api/store.php');
  const record = await withFetch((async () => recordAnswer(pieces)) as typeof fetch, () => store.get('k1', { progress: (got, total) => heard.push([got, total]) }));
  assert.deepEqual([...record!.data], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(record!.version, 'v1');
  assert.deepEqual(heard, [[0, 9], [3, 9], [5, 9], [9, 9]]);
});

test('T-files-5: a compressed answer does not give a whole size (its Content-Length is not the size read)', async () => {
  const heard: Array<number | null> = [];
  const store = new ServerStore('/api/store.php');
  await withFetch((async () => recordAnswer([new Uint8Array(4)], { 'Content-Encoding': 'gzip' })) as typeof fetch, () => store.get('k1', { progress: (_got, total) => heard.push(total) }));
  assert.ok(heard.length > 0 && heard.every(t => t === null), String(heard));
});

test('T-files-5: a read stopped by its signal fails with the abort, not with "could not be reached"', { timeout: 5000 }, async () => {
  const stop = new AbortController();
  const fake = ((_url: string, init?: RequestInit) => new Promise<Response>((_ok, fail) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener('abort', () => fail(new DOMException('The operation was aborted.', 'AbortError')), { once: true });
  })) as typeof fetch;
  const store = new ServerStore('/api/store.php');
  const error = await withFetch(fake, () => {
    const reading = store.get('k1', { signal: stop.signal }).then(() => null, e => e);
    stop.abort();
    return reading;
  });
  assert.ok(!(error instanceof StoreError), `told as a store error: ${error}`);
  assert.equal((error as Error).name, 'AbortError');
});

test('T-files-5: a read with no watch still says "could not be reached" when no answer comes', async () => {
  const store = new ServerStore('/api/store.php');
  const error = await withFetch((async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch, () => store.get('k1').then(() => null, e => e));
  assert.ok(error instanceof StoreError);
  assert.match(error.message, /could not be reached/);
});

test('T-files-5: the file system hands the watch to the store when a file is read', async () => {
  const seen: Array<ReadWatch | undefined> = [];
  class Watched extends MemoryStore {
    override get(key: string, watch?: ReadWatch): Promise<StoreRecord | null> {
      seen.push(watch);
      return super.get(key);
    }
  }
  const fs = new FileSystem(new Watched());
  await fs.writeText('/a.txt', 'hello');
  seen.length = 0;
  const watch: ReadWatch = { progress: () => undefined };
  assert.equal(new TextDecoder().decode(await fs.readFile('/a.txt', watch)), 'hello');
  assert.ok(seen.includes(watch), 'the file\'s record was read with the watch');
});
