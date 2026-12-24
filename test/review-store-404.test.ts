// Code review T-platform-1: any 404 to a read (an HTML "not found" page while the host's files are being swapped in an
// update, or a proxy's) was taken as "this record is not there". A settings file whose record is "not there" starts
// again from the empty value written over it (src/shell/jsonfile.ts), so one stray 404 could replace real settings with
// defaults. The desktop asks with absent=empty, so the store's own "not there" is a marked 200 (server/api/store.php);
// only that answer means "not there" now, and an unmarked 404 is a read that failed, which changes nothing.
// Run: node --test test/review-store-404.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, RecordMissing } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { StoreError } from '../src/store/store.ts';

/** Runs fn with fetch answering every request with `answer`. */
async function withFetch<T>(answer: (url: string) => Promise<Response> | Response, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => answer(String(url))) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

const htmlNotFound = () => new Response('<!doctype html><title>404 Not Found</title><h1>Not Found</h1>', { status: 404, headers: { 'Content-Type': 'text/html; charset=iso-8859-1' } });
const bareNotFound = () => new Response(null, { status: 404 });
const storeAbsent = () => new Response(null, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Store-Absent': '1' } });

test('T-platform-1: an HTML 404 page (a host in the middle of an update, a proxy) is a failed read, not "not there"', async () => {
  const store = new ServerStore('/api/store.php');
  const got = await withFetch(htmlNotFound, () => store.get('k1').then(r => r, e => e));
  assert.ok(got instanceof StoreError, `the 404 page was taken as "not there": ${got}`);
  assert.equal(got.status, 404);
});

test('T-platform-1: a 404 with no body and no store marks is a failed read too', async () => {
  const store = new ServerStore('/api/store.php');
  const got = await withFetch(bareNotFound, () => store.get('k1').then(r => r, e => e));
  assert.ok(got instanceof StoreError, `the bare 404 was taken as "not there": ${got}`);
});

test('T-platform-1: the store\'s own marked "not there" is still "not there"', async () => {
  const store = new ServerStore('/api/store.php');
  assert.equal(await withFetch(storeAbsent, () => store.get('k1')), null);
});

test('T-platform-1: a settings file whose record meets a stray 404 is "cannot read now", never a missing record to start again', async () => {
  // The files as the server has them, served through the real ServerStore; the settings file's record answers a 404 page.
  const memory = new MemoryStore();
  const plain = new FileSystem(memory);
  await plain.ensureFolder('/System', { hidden: true });
  const entry = await plain.writeText('/System/settings.json', '{"kept":true}', { hidden: true });
  const answer = async (url: string) => {
    const key = decodeURIComponent(new URL(url, 'http://desk').searchParams.get('key') ?? '');
    if (key === entry.id) return htmlNotFound();
    const r = await memory.get(key);
    return r
      ? new Response(r.data as BodyInit, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Store-Version': r.version } })
      : storeAbsent();
  };
  const fs = new FileSystem(new ServerStore('/api/store.php'));
  const got = await withFetch(answer, () => fs.readText('/System/settings.json').then(r => r, e => e));
  assert.ok(!(got instanceof RecordMissing), 'the 404 page made the settings file look emptied, so defaults would be written over it');
  assert.ok(got instanceof StoreError, String(got));
  assert.equal(await plain.readText('/System/settings.json'), '{"kept":true}');
});
