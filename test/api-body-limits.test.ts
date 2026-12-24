// How big a request the server reads. api_body() read the first 64 KB and dropped the rest without a word, so a bigger
// request was cut, failed to read as JSON, and the person was told to reload the page, which cannot help. Every POST
// now goes through api_body_limited() with a limit for what it carries: one too big is a 413 that says so, and turning
// file encryption off, which carries a line for every file that only looks sealed, takes up to 6 MB.
// Against PHP's own test server. Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
// Run: node --test test/api-body-limits.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const root = join(import.meta.dirname, '..');
// 3841: not used by any other test.
const PORT = 3841;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-api-body-limits-');
const PASS = 'copper-meadow-82';
let php: ChildProcess;
let cookie = '';

async function call(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    cwd: root,
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1' },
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
  const set = await call('auth.php?op=setup', { name: 'robin', password: PASS });
  assert.equal(set.status, 200, JSON.stringify(set.json));
});

after(() => {
  php?.kill();
});

const TOO_BIG = 'That request is bigger than the server takes (64 KB). Nothing was changed.';

test('a request over 64 KB to a door of short fields is a 413 that says so, not "reload the page"', { skip: noPhp }, async () => {
  const pad = 'x'.repeat(70 * 1024);
  for (const [path, body] of [
    ['auth.php?op=revoke', { id: pad }],
    ['calendar.php?op=fetch', { url: `https://example.com/${pad}` }],
    ['chat.php?op=send', { conv: 'general', ct: pad }],
    ['models.php?op=remove', { id: pad }],
    ['apps.php?op=delete', { id: pad }],
    ['update.php?op=rollback', { password: pad }],
    ['ai.php?op=save', { key: pad }],
    ['openrouter.php?op=save', { key: pad }],
  ] as const) {
    const r = await call(path, body);
    assert.deepEqual([r.status, r.json], [413, { error: TOO_BIG }], path);
  }
  // Under the limit, the same doors answer as before.
  assert.equal((await call('auth.php?op=revoke', { id: 'x'.repeat(60 * 1024) })).status !== 413, true);
});

test('turning encryption off may carry a line for each of thousands of files: read whole, not cut at 64 KB', { skip: noPhp }, async () => {
  const plainLookalikes: Record<string, string> = {};
  for (let i = 0; i < 5000; i++) plainLookalikes[randomUUID()] = 'a'.repeat(64);
  assert.ok(JSON.stringify(plainLookalikes).length > 400 * 1024);
  // Encryption is off here, so going to "off" is refused, but only once the request was read whole.
  const r = await call('auth.php?op=vault', { state: 'off', plainLookalikes });
  assert.equal(r.status, 409, JSON.stringify(r.json));
  assert.match(r.json.error, /Encryption is "off" here/);
  const huge = await call('auth.php?op=vault', { state: 'off', plainLookalikes: { pad: 'x'.repeat(6 * 1048576) } });
  assert.equal(huge.status, 413);
  assert.doesNotMatch(huge.json.error, /Reload the page/);
});

test('no request script reads a body with the old 64 KB reader any more', () => {
  for (const name of readdirSync(join(root, 'server/api'))) {
    assert.doesNotMatch(readFileSync(join(root, 'server/api', name), 'utf8'), /\bapi_body\(\)/, name);
  }
  assert.doesNotMatch(readFileSync(join(root, 'server/lib/http.php'), 'utf8'), /function api_body\(/);
});
