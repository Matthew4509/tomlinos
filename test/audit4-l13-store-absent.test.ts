// File store, L13 (round 4 audit sighting): the browser console showed "404 (Not Found)" for
// GET /api/store.php?key=%2F at every desktop start in the test runs. The cause: each run is a new account, and the
// first start of a new account reads the top folder ("/") to see whether it is there yet; the store answered the
// honest "not there" as a 404, which the browser prints as an error, and the desktop then made the folder. A reload
// read it and gave no 404. The desktop now asks with absent=empty: a record that is not there is answered 200 with
// X-Store-Absent: 1 and no body, so nothing is printed; without that question the answer is the 404 as before.
// A 200 that is neither a record nor that answer (a proxy's page) is still never taken for one.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3461 and 3462: not used by any other test.
const PORT = 3461;
const STAND_IN = 3462;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('tomlinos-l13-store-');
const PASS = randomBytes(18).toString('base64url');
let php: ChildProcess | null = null;
let cookie = '';

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${BASE}/api/${path}`, {
    ...init,
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return res;
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1', DESKTOP_TOMLIN_LINK: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const set = await call('auth.php?op=setup', { method: 'POST', body: JSON.stringify({ name: 'owner', password: PASS }) });
  assert.equal(set.status, 200, await set.text());
});

after(() => {
  php?.kill();
});

test('L13 store: a new account\'s top folder asked for with absent=empty is answered 200, X-Store-Absent, no body', { skip: noPhp }, async () => {
  const res = await call('store.php?key=%2F&absent=empty');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Store-Absent'), '1');
  assert.equal(res.headers.get('X-Store-Version'), null, 'no version: it is not a record');
  assert.equal((await res.arrayBuffer()).byteLength, 0);
});

test('L13 store: without absent=empty a record that is not there is still a 404 (older pages and tools)', { skip: noPhp }, async () => {
  const res = await call(`store.php?key=${randomUUID()}`);
  await res.arrayBuffer();
  assert.equal(res.status, 404);
});

test('L13 store: a record that is there is answered as before, absent=empty or not', { skip: noPhp }, async () => {
  const key = randomUUID();
  // The commit body (src/store/server-store.ts encodeCommit): count, then per op: kind, key, expect, data.
  const { encodeCommit } = await import('../src/store/server-store.ts');
  const put = await call('store.php?op=commit', { method: 'POST', body: encodeCommit([{ op: 'put', key, expect: '', data: new TextEncoder().encode('hello') }]) as BodyInit, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(put.status, 200, await put.text());
  for (const q of ['', '&absent=empty']) {
    const res = await call(`store.php?key=${key}${q}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Store-Absent'), null);
    assert.ok(res.headers.get('X-Store-Version'));
    assert.equal(await res.text(), 'hello');
  }
});

test('L13 store: the desktop\'s own reads ask with absent=empty and read the answer as "not there"', { skip: noPhp }, async () => {
  const { ServerStore } = await import('../src/store/server-store.ts');
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) => {
    seen.push(String(url));
    return realFetch(`${BASE}/${String(url)}`, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: cookie } });
  }) as typeof fetch;
  try {
    const store = new ServerStore('api/store.php');
    assert.equal(await store.get(randomUUID()), null);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(seen[0], /[?&]absent=empty(&|$)/);
});

test('T-platform-4: a record asked for with the version the page holds is answered 304 with no body; a changed one in full', { skip: noPhp }, async () => {
  const { ServerStore } = await import('../src/store/server-store.ts');
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) =>
    realFetch(`${BASE}/${String(url)}`, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: cookie } })) as typeof fetch;
  try {
    const store = new ServerStore('api/store.php');
    const key = randomUUID();
    const v1 = (await store.commit([{ op: 'put', key, expect: '', data: new Uint8Array([1, 2, 3]) }]))[key];
    assert.equal(await store.getIfChanged(key, v1), 'same');
    const raw = await realFetch(`${BASE}/api/store.php?key=${encodeURIComponent(key)}&absent=empty`, { headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'If-None-Match': v1 } });
    assert.equal(raw.status, 304);
    assert.equal((await raw.arrayBuffer()).byteLength, 0, 'no bytes sent again');
    const v2 = (await store.commit([{ op: 'put', key, expect: v1, data: new Uint8Array([4, 5]) }]))[key];
    const changed = await store.getIfChanged(key, v1);
    assert.ok(changed !== 'same' && changed !== null);
    assert.equal(changed.version, v2);
    assert.deepEqual([...changed.data], [4, 5]);
    assert.equal(await store.getIfChanged(randomUUID(), v1), null, 'not there is still "not there"');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('T-system-apps-1: the store says what one record counts against the limit, from its own constants', { skip: noPhp }, async () => {
  const { readFileSync } = await import('node:fs');
  const lib = readFileSync('server/lib/store.php', 'utf8');
  const res = await call('store.php?op=charge', { method: 'GET' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { min: Number(/STORE_MIN_CHARGE = (\d+);/.exec(lib)?.[1]), stamp: Number(/STORE_VERSION_LEN = (\d+);/.exec(lib)?.[1]) });
  const { ServerStore } = await import('../src/store/server-store.ts');
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) =>
    realFetch(`${BASE}/${String(url)}`, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: cookie } })) as typeof fetch;
  try {
    assert.deepEqual(await new ServerStore('api/store.php').chargeRule(), { min: 16384, stamp: 32 });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('L13 store: a 200 that is neither a record nor the store\'s "not there" (a proxy page) is still refused', async () => {
  const { ServerStore } = await import('../src/store/server-store.ts');
  await portFree(STAND_IN);
  const answers: Array<Record<string, string>> = [
    { 'Content-Type': 'text/html' },
    { 'Content-Type': 'text/html', 'X-Store-Absent': '1' },
    { 'Content-Type': 'application/octet-stream' },
  ];
  let next = 0;
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, answers[next++]);
    res.end('<html>sign in to this network</html>');
  });
  await new Promise<void>(r => server.listen(STAND_IN, '127.0.0.1', r));
  try {
    const store = new ServerStore(`http://127.0.0.1:${STAND_IN}/api/store.php`);
    for (let i = 0; i < answers.length; i++) await assert.rejects(store.get('/'), /did not come from this desktop's server/, JSON.stringify(answers[i]));
  } finally {
    server.close();
  }
});
